'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');
const { recordCashTripCommission } = require('../lib/record-cash-trip-commission');
const { recordTripPayment } = require('../lib/record-trip-payment');
const { settleCashTripCommissionDebt } = require('../lib/settle-cash-trip-commission-debt');
const { reviewWalletFundingRequest } = require('../lib/review-wallet-funding-request');

test('PostgreSQL migration, atomic settlement, rollback and concurrent idempotency', {
  skip: !process.env.TEST_DATABASE_URL && 'TEST_DATABASE_URL is not configured',
  timeout: 120000
}, async () => {
  const schema = 'mesh_finance_ci';
  const admin = new Client({ connectionString: process.env.TEST_DATABASE_URL });
  await admin.connect();
  await admin.query("SET statement_timeout = '15s'");
  await admin.query("SET lock_timeout = '10s'");
  const connect = async () => {
    const client = new Client({ connectionString: process.env.TEST_DATABASE_URL });
    await client.connect();
    await client.query("SET statement_timeout = '15s'");
    await client.query("SET lock_timeout = '10s'");
    await client.query('SET search_path TO ' + schema);
    return client;
  };
  let a, b, result;
  try {
    await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    await admin.query('CREATE SCHEMA ' + schema);
    await admin.query('SET search_path TO ' + schema);
    // Supabase provides these API roles; create them in this disposable PostgreSQL
    // service so the production migration's privilege revocation is tested faithfully.
    await admin.query('CREATE ROLE anon NOLOGIN');
    await admin.query('CREATE ROLE authenticated NOLOGIN');
    await admin.query(`
      CREATE TABLE mesh_accounts (
        id BIGINT PRIMARY KEY,
        lifecycle_state TEXT NOT NULL DEFAULT 'open',
        status TEXT NOT NULL DEFAULT 'active'
      );
      CREATE TABLE mesh_driver_profiles (
        account_id BIGINT PRIMARY KEY REFERENCES mesh_accounts(id)
      );
      CREATE TABLE mesh_passenger_profiles (
        account_id BIGINT PRIMARY KEY REFERENCES mesh_accounts(id)
      );
      CREATE TABLE mesh_trips (
        id BIGSERIAL PRIMARY KEY,
        driver_id BIGINT,
        passenger_id BIGINT,
        fare_amount NUMERIC(12,2) NOT NULL,
        status VARCHAR(20) NOT NULL
      );
      CREATE TABLE mesh_identity_documents (id BIGSERIAL PRIMARY KEY);
      CREATE TABLE mesh_r2_deletion_queue (id BIGSERIAL PRIMARY KEY);
      CREATE TABLE mesh_pretrip_chat_messages (id BIGSERIAL PRIMARY KEY, sender_id BIGINT);
      CREATE TABLE mesh_pretrip_chats (id BIGSERIAL PRIMARY KEY, converted_trip_id BIGINT);
      CREATE TABLE mesh_trip_messages (id BIGSERIAL PRIMARY KEY, sender_id BIGINT);
      CREATE TABLE transactions_log (id BIGSERIAL PRIMARY KEY, passenger_id BIGINT);
      CREATE TABLE mesh_settings (setting_key TEXT PRIMARY KEY, setting_value TEXT);
    `);
    await admin.query("INSERT INTO mesh_accounts(id) VALUES (9),(10),(11)");
    await admin.query("INSERT INTO mesh_driver_profiles(account_id) VALUES (9),(10),(11)");
    await admin.query("INSERT INTO mesh_passenger_profiles(account_id) VALUES (9)");
    await admin.query("INSERT INTO mesh_settings(setting_key,setting_value) VALUES ('default_currency','YER')");

    // Apply the complete repository migration chain in timestamp order to a clean schema.
    const migrationDirectory = path.join(__dirname, '../supabase/migrations');
    const migrationFiles = fs.readdirSync(migrationDirectory)
      .filter(name => /^\d+.*\.sql$/.test(name))
      .sort();
    assert.equal(migrationFiles.length, 12, 'The integration test must cover every checked-in migration');
    for (const filename of migrationFiles) {
      const sql = fs.readFileSync(path.join(migrationDirectory, filename), 'utf8')
        .replaceAll('public.', schema + '.')
        .replaceAll("'public'", "'" + schema + "'");
      await admin.query(sql);
    }

    // Verify the full migration chain actually enabled RLS on sensitive tables.
    const protectedTables = [
      'mesh_identity_documents',
      'mesh_r2_deletion_queue',
      'mesh_driver_wallet_accounts',
      'mesh_passenger_wallet_accounts',
      'mesh_trip_financial_ledger',
      'mesh_wallet_funding_requests'
    ];
    const rls = await admin.query(
      `SELECT c.relname,c.relrowsecurity
       FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
       WHERE n.nspname=$1 AND c.relname=ANY($2::text[])`,
      [schema, protectedTables]
    );
    assert.equal(rls.rowCount, protectedTables.length, 'Every protected table must exist after migrations');
    for (const table of rls.rows) {
      assert.equal(table.relrowsecurity, true, `RLS must be enabled on ${table.relname}`);
    }

    const publicAccess = await admin.query(
      `SELECT table_name,
              has_table_privilege('anon', format('%I.%I',$1::text,t.table_name), 'SELECT') AS anon_select,
              has_table_privilege('authenticated', format('%I.%I',$1,table_name), 'SELECT') AS authenticated_select
       FROM unnest($2::text[]) AS t(table_name)`,
      [schema, protectedTables]
    );
    for (const table of publicAccess.rows) {
      assert.equal(table.anon_select, false, `anon must not read ${table.table_name}`);
      assert.equal(table.authenticated_select, false, `authenticated must not read ${table.table_name}`);
    }

    // Verify required lookup indexes are present after the migration chain.
    const expectedIndexes = [
      'mesh_pretrip_chat_messages_sender_id_idx',
      'mesh_pretrip_chats_converted_trip_id_idx',
      'mesh_trip_messages_sender_id_idx',
      'mesh_trips_passenger_id_idx',
      'transactions_log_passenger_id_idx',
      'mesh_trip_financial_ledger_trip_idx'
    ];
    const indexes = await admin.query(
      `SELECT indexname FROM pg_indexes WHERE schemaname=$1 AND indexname=ANY($2::text[])`,
      [schema, expectedIndexes]
    );
    assert.equal(indexes.rowCount, expectedIndexes.length, 'All required indexes must be created');
    await admin.query(`
      CREATE TABLE mesh_audit_logs (
        id BIGSERIAL PRIMARY KEY, actor_id BIGINT, action VARCHAR(100) NOT NULL,
        target_id BIGINT, details JSONB NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await admin.query(`
      INSERT INTO mesh_trips(id,driver_id,fare_amount,status)
      VALUES (71,9,100.00,'completed'),(72,9,100.00,'completed'),(73,9,100.00,'completed'),(74,9,100.00,'completed'),(75,9,100.00,'completed'),(76,10,100.00,'completed'),(77,11,100.00,'completed'),(78,11,100.00,'completed')
    `);

    const trip = id => ({
      id, driver_id: 9, status: 'completed', payment_method: 'cash',
      fare_amount: '100.00', commission_rate_snapshot: '10.00', currency_code: 'YER'
    });

    await admin.query(
      `UPDATE ${schema}.mesh_driver_wallet_accounts
       SET balance=100.00,withdrawable_balance=50.00
       WHERE driver_id=9 AND currency_code='YER'`
    );
    result = await admin.query(
      `SELECT count(*)::int AS n FROM ${schema}.mesh_driver_wallet_accounts WHERE currency_code='YER'`
    );
    assert.equal(result.rows[0].n,3,'Both seed migrations must provision every open driver wallet');
    result = await admin.query(
      `SELECT count(*)::int AS n FROM ${schema}.mesh_passenger_wallet_accounts WHERE passenger_id=9 AND currency_code='YER'`
    );
    assert.equal(result.rows[0].n,1,'The seed migrations must provision the passenger wallet');
    // Database-level checks must reject invalid wallet balances, including the pre-existing withdrawable >= 0 rule.
    await admin.query('BEGIN');
    await admin.query('SAVEPOINT wallet_constraint_test');
    await assert.rejects(
      admin.query(`UPDATE ${schema}.mesh_driver_wallet_accounts SET withdrawable_balance=balance+1 WHERE driver_id=9 AND currency_code='YER'`),
      /mesh_driver_wallet_accounts_withdrawable_after_debt/
    );
    await admin.query('ROLLBACK TO SAVEPOINT wallet_constraint_test');
    await admin.query('RELEASE SAVEPOINT wallet_constraint_test');
    await admin.query('SAVEPOINT negative_withdrawable_constraint_test');
    await assert.rejects(
      admin.query(`UPDATE ${schema}.mesh_driver_wallet_accounts SET withdrawable_balance=-1 WHERE driver_id=9 AND currency_code='YER'`),
      /mesh_driver_wallet_accounts_withdrawable_balance_check/
    );
    await admin.query('ROLLBACK TO SAVEPOINT negative_withdrawable_constraint_test');
    await admin.query('RELEASE SAVEPOINT negative_withdrawable_constraint_test');
    await admin.query('SAVEPOINT passenger_balance_constraint_test');
    await assert.rejects(
      admin.query(`UPDATE ${schema}.mesh_passenger_wallet_accounts SET balance=-1 WHERE passenger_id=9 AND currency_code='YER'`),
      /mesh_passenger_wallet_accounts_balance_nonnegative/
    );
    await admin.query('ROLLBACK TO SAVEPOINT passenger_balance_constraint_test');
    await admin.query('RELEASE SAVEPOINT passenger_balance_constraint_test');
    await admin.query('COMMIT');

    await admin.query(
      `INSERT INTO ${schema}.mesh_wallet_funding_requests
       (id,account_id,account_role,request_type,amount,currency_code,reference_key)
       VALUES (501,9,'passenger','cash_topup',20,'YER','wallet-request:501'),
              (502,9,'passenger','cash_topup',15,'YER','wallet-request:502'),
              (503,9,'driver','driver_withdrawal',999,'YER','wallet-request:503'),
              (504,9,'driver','driver_withdrawal',10,'YER','wallet-request:504')`
    );
    a = await connect();
    // A driver with less than the commission owes the difference without a negative wallet.
    await admin.query(`
      UPDATE ${schema}.mesh_driver_wallet_accounts
      SET balance=5.00,withdrawable_balance=5.00
      WHERE driver_id=10 AND currency_code='YER'
    `);
    await a.query('BEGIN');
    await recordCashTripCommission(a,{...trip(76),driver_id:10});
    await a.query('COMMIT');
    result = await admin.query(
      `SELECT balance,withdrawable_balance,commission_debt_balance
       FROM ${schema}.mesh_driver_wallet_accounts WHERE driver_id=10 AND currency_code='YER'`
    );
    assert.equal(result.rows[0].balance,'5.00');
    assert.equal(result.rows[0].withdrawable_balance,'0.00');
    assert.equal(result.rows[0].commission_debt_balance,'10.00');

    // A zero-balance driver gets a wallet and records the commission liability safely.
    await a.query('BEGIN');
    await recordCashTripCommission(a,{...trip(77),driver_id:11});
    await a.query('COMMIT');
    result = await admin.query(
      `SELECT balance,withdrawable_balance,commission_debt_balance
       FROM ${schema}.mesh_driver_wallet_accounts WHERE driver_id=11 AND currency_code='YER'`
    );
    assert.equal(result.rows[0].balance,'0.00');
    assert.equal(result.rows[0].withdrawable_balance,'0.00');
    assert.equal(result.rows[0].commission_debt_balance,'10.00');
    // Refuse to settle a debt whose ledger currency does not match the trip.
    await a.query('BEGIN');
    await a.query(
      `UPDATE ${schema}.mesh_trip_financial_ledger
       SET currency_code='USD' WHERE trip_id=77 AND entry_type='cash_commission_debt'`
    );
    await assert.rejects(
      settleCashTripCommissionDebt(a,{...trip(77),driver_id:11}),
      /does not match the trip commission snapshot/
    );
    await a.query('ROLLBACK');

    // A later electronic payout must be released when the previously uncovered
    // cash commission is physically received; otherwise funds stay locked forever.
    await a.query('BEGIN');
    await recordTripPayment(a,{...trip(78),driver_id:11,payment_method:'electronic'});
    await a.query('COMMIT');
    result = await admin.query(
      `SELECT balance,withdrawable_balance,commission_debt_balance
       FROM ${schema}.mesh_driver_wallet_accounts WHERE driver_id=11 AND currency_code='YER'`
    );
    assert.equal(result.rows[0].balance,'90.00');
    assert.equal(result.rows[0].withdrawable_balance,'80.00');
    assert.equal(result.rows[0].commission_debt_balance,'10.00');

    await a.query('BEGIN');
    await settleCashTripCommissionDebt(a,{...trip(77),driver_id:11});
    await a.query('COMMIT');
    result = await admin.query(
      `SELECT balance,withdrawable_balance,commission_debt_balance
       FROM ${schema}.mesh_driver_wallet_accounts WHERE driver_id=11 AND currency_code='YER'`
    );
    assert.equal(result.rows[0].balance,'90.00');
    assert.equal(result.rows[0].withdrawable_balance,'90.00');
    assert.equal(result.rows[0].commission_debt_balance,'0.00');




    await a.query('BEGIN');
    await recordCashTripCommission(a, trip(71));
    await a.query('COMMIT');

    result = await admin.query(
      `SELECT balance FROM ${schema}.mesh_driver_wallet_accounts WHERE driver_id=9 AND currency_code='YER'`
    );
    assert.equal(result.rows[0].balance, '100.00');
    result = await admin.query(
      `SELECT withdrawable_balance FROM ${schema}.mesh_driver_wallet_accounts WHERE driver_id=9 AND currency_code='YER'`
    );
    assert.equal(result.rows[0].withdrawable_balance, '40.00');
    result = await admin.query(`SELECT count(*)::int AS n FROM ${schema}.mesh_trip_financial_ledger WHERE trip_id=71`);
    assert.equal(result.rows[0].n, 1);
    await admin.query('BEGIN');
    await admin.query('SAVEPOINT ledger_immutability_test');
    await assert.rejects(
      admin.query(`UPDATE ${schema}.mesh_trip_financial_ledger SET amount=amount+1 WHERE trip_id=71`),
      /Financial history is immutable/
    );
    await admin.query('ROLLBACK TO SAVEPOINT ledger_immutability_test');
    await admin.query('RELEASE SAVEPOINT ledger_immutability_test');
    await admin.query('COMMIT');


    // Cash collection confirms the fare but does not settle the commission debt.
    await a.query('BEGIN');
    await recordTripPayment(a, trip(71));
    await a.query('COMMIT');
    result = await admin.query(
      `SELECT balance FROM ${schema}.mesh_driver_wallet_accounts WHERE driver_id=9 AND currency_code='YER'`
    );
    assert.equal(result.rows[0].balance, '100.00');
    result = await admin.query(
      `SELECT withdrawable_balance FROM ${schema}.mesh_driver_wallet_accounts WHERE driver_id=9 AND currency_code='YER'`
    );
    assert.equal(result.rows[0].withdrawable_balance, '40.00');
    result = await admin.query(`SELECT count(*)::int AS n FROM ${schema}.mesh_trip_financial_ledger WHERE trip_id=71`);
    assert.equal(result.rows[0].n, 2);
    await a.query('BEGIN');
    const repeatedCashFare = await recordTripPayment(a, trip(71));
    await a.query('COMMIT');
    assert.equal(repeatedCashFare.alreadySettled, true);
    result = await admin.query(
      `SELECT balance FROM ${schema}.mesh_driver_wallet_accounts WHERE driver_id=9 AND currency_code='YER'`
    );
    assert.equal(result.rows[0].balance, '100.00');

    // Only explicit confirmation of commission receipt clears the debt.
    await a.query('BEGIN');
    const commissionReceipt = await settleCashTripCommissionDebt(a, trip(71));
    await a.query('COMMIT');
    assert.equal(commissionReceipt.alreadySettled, false);
    result = await admin.query(
      `SELECT balance,withdrawable_balance FROM ${schema}.mesh_driver_wallet_accounts WHERE driver_id=9 AND currency_code='YER'`
    );
    assert.equal(result.rows[0].balance, '100.00');
    assert.equal(result.rows[0].withdrawable_balance, '50.00');
    await a.query('BEGIN');
    const duplicateCommissionReceipt = await settleCashTripCommissionDebt(a, trip(71));
    await a.query('COMMIT');
    assert.equal(duplicateCommissionReceipt.alreadySettled, true);
    result = await admin.query(`SELECT count(*)::int AS n FROM ${schema}.mesh_trip_financial_ledger WHERE trip_id=71`);
    assert.equal(result.rows[0].n, 3);

    // Electronic collection records fare, commission and driver payout atomically.
    const electronicTrip = { ...trip(74), payment_method:'electronic' };
    await a.query('BEGIN');
    await recordTripPayment(a, electronicTrip);
    await a.query('COMMIT');
    result = await admin.query(`SELECT count(*)::int AS n FROM ${schema}.mesh_trip_financial_ledger WHERE trip_id=74`);
    assert.equal(result.rows[0].n, 3);
    result = await admin.query(
      `SELECT balance,withdrawable_balance FROM ${schema}.mesh_driver_wallet_accounts WHERE driver_id=9 AND currency_code='YER'`
    );
    assert.equal(result.rows[0].balance, '190.00');
    assert.equal(result.rows[0].withdrawable_balance, '140.00');

    // Replaying electronic settlement must not credit the driver or duplicate the payout.
    await a.query('BEGIN');
    const repeatedElectronicSettlement = await recordTripPayment(a, electronicTrip);
    await a.query('COMMIT');
    assert.equal(repeatedElectronicSettlement.alreadySettled, true);
    result = await admin.query(
      `SELECT balance,withdrawable_balance FROM ${schema}.mesh_driver_wallet_accounts WHERE driver_id=9 AND currency_code='YER'`
    );
    assert.equal(result.rows[0].balance, '190.00');
    assert.equal(result.rows[0].withdrawable_balance, '140.00');
    result = await admin.query(`SELECT count(*)::int AS n FROM ${schema}.mesh_trip_financial_ledger WHERE trip_id=74`);
    assert.equal(result.rows[0].n, 3);
    result = await admin.query(
      `SELECT count(*)::int AS n FROM ${schema}.mesh_driver_wallet_transactions WHERE reference_key='trip:74:driver-payout'`
    );
    assert.equal(result.rows[0].n, 1);
    const settledElectronicReplay = await recordTripPayment(a, {
      ...electronicTrip,
      settlement_recorded_at: new Date()
    });

    assert.equal(settledElectronicReplay.alreadySettled, true);

    // Two admins racing to record the same electronic settlement must pay the
    // driver once. The unique fare ledger reference serializes the competing insert.
    b = await connect();
    const concurrentElectronicTrip = { ...trip(75), payment_method:'electronic' };
    await a.query('BEGIN');
    await recordTripPayment(a, concurrentElectronicTrip);
    await b.query('BEGIN');
    const secondElectronicSettlement = recordTripPayment(b, concurrentElectronicTrip);
    await a.query('COMMIT');
    const concurrentReplay = await secondElectronicSettlement;
    await b.query('COMMIT');
    assert.equal(concurrentReplay.alreadySettled, true);
    result = await admin.query(
      `SELECT balance,withdrawable_balance FROM ${schema}.mesh_driver_wallet_accounts WHERE driver_id=9 AND currency_code='YER'`
    );
    assert.equal(result.rows[0].balance, '280.00');
    assert.equal(result.rows[0].withdrawable_balance, '230.00');
    result = await admin.query(`SELECT count(*)::int AS n FROM ${schema}.mesh_trip_financial_ledger WHERE trip_id=75`);
    assert.equal(result.rows[0].n, 3);
    result = await admin.query(
      `SELECT count(*)::int AS n FROM ${schema}.mesh_driver_wallet_transactions WHERE reference_key='trip:75:driver-payout'`
    );
    assert.equal(result.rows[0].n, 1);

    // A failed outer transaction must undo ledger, wallet and transaction writes together.
    await a.query('BEGIN');
    await recordCashTripCommission(a, trip(72));
    await a.query('ROLLBACK');
    result = await admin.query(`SELECT count(*)::int AS n FROM ${schema}.mesh_trip_financial_ledger WHERE trip_id=72`);
    assert.equal(result.rows[0].n, 0);
    result = await admin.query(
      `SELECT balance FROM ${schema}.mesh_driver_wallet_accounts WHERE driver_id=9 AND currency_code='YER'`
    );
    assert.equal(result.rows[0].balance, '280.00');

    // Two transactions racing to settle one trip must create one debit only.
    await a.query('BEGIN');
    await recordCashTripCommission(a, trip(73));
    await b.query('BEGIN');
    const competingSettlement = recordCashTripCommission(b, trip(73));
    await a.query('COMMIT');
    await competingSettlement;
    await b.query('COMMIT');

    result = await admin.query(`SELECT count(*)::int AS n FROM ${schema}.mesh_trip_financial_ledger WHERE trip_id=73`);
    assert.equal(result.rows[0].n, 1);
    result = await admin.query(
      `SELECT balance FROM ${schema}.mesh_driver_wallet_accounts WHERE driver_id=9 AND currency_code='YER'`
    );
    assert.equal(result.rows[0].balance, '280.00');
    result = await admin.query(
      `SELECT withdrawable_balance FROM ${schema}.mesh_driver_wallet_accounts WHERE driver_id=9 AND currency_code='YER'`
    );
    assert.equal(result.rows[0].withdrawable_balance, '220.00');
    const rejectedWithdrawal = await admin.query(
      `UPDATE ${schema}.mesh_driver_wallet_accounts
       SET balance=balance-300,withdrawable_balance=withdrawable_balance-300
       WHERE driver_id=9 AND currency_code='YER'
         AND balance >= 300 AND withdrawable_balance >= 300
       RETURNING balance`
    );
    assert.equal(rejectedWithdrawal.rowCount, 0);

    // Passenger cash top-up: concurrent admin approvals credit the wallet once.
    await a.query('BEGIN');
    const firstTopup = await reviewWalletFundingRequest(a,{
      id:501,decision:'approve',actorId:1,collectionConfirmed:true
    });
    assert.equal(firstTopup.status,200);
    await b.query('BEGIN');
    const duplicateTopupPromise = reviewWalletFundingRequest(b,{
      id:501,decision:'approve',actorId:2,collectionConfirmed:true
    });
    await a.query('COMMIT');
    const duplicateTopup = await duplicateTopupPromise;
    assert.equal(duplicateTopup.status,409);
    await b.query('ROLLBACK');
    result = await admin.query(`SELECT balance FROM ${schema}.mesh_passenger_wallet_accounts WHERE passenger_id=9 AND currency_code='YER'`);
    assert.equal(result.rows[0].balance,'20.00');
    result = await admin.query(`SELECT count(*)::int AS n FROM ${schema}.mesh_passenger_wallet_transactions WHERE reference_key='wallet-request:501'`);
    assert.equal(result.rows[0].n,1);

    // Failed transaction insert rolls back both the top-up and request approval.
    await admin.query(`
      CREATE FUNCTION ${schema}.reject_wallet_transaction() RETURNS trigger LANGUAGE plpgsql AS $func$
      BEGIN
        IF NEW.reference_key='wallet-request:502' THEN RAISE EXCEPTION 'injected ledger failure'; END IF;
        RETURN NEW;
      END $func$;
      CREATE TRIGGER reject_wallet_transaction BEFORE INSERT ON ${schema}.mesh_passenger_wallet_transactions
      FOR EACH ROW EXECUTE FUNCTION ${schema}.reject_wallet_transaction();
    `);
    await a.query('BEGIN');
    await assert.rejects(
      reviewWalletFundingRequest(a,{id:502,decision:'approve',actorId:1,collectionConfirmed:true}),
      /injected ledger failure/
    );
    await a.query('ROLLBACK');
    await admin.query(`DROP TRIGGER reject_wallet_transaction ON ${schema}.mesh_passenger_wallet_transactions`);
    result = await admin.query(`SELECT balance FROM ${schema}.mesh_passenger_wallet_accounts WHERE passenger_id=9 AND currency_code='YER'`);
    assert.equal(result.rows[0].balance,'20.00');
    result = await admin.query(`SELECT status FROM ${schema}.mesh_wallet_funding_requests WHERE id=502`);
    assert.equal(result.rows[0].status,'pending');

    // A withdrawal requires explicit payout confirmation and sufficient withdrawable funds.
    await a.query('BEGIN');
    await assert.rejects(
      reviewWalletFundingRequest(a,{id:503,decision:'approve',actorId:1,payoutConfirmed:true}),
      /الرصيد القابل للسحب غير كافٍ/
    );
    await a.query('ROLLBACK');
    await a.query('BEGIN');
    const withdrawal = await reviewWalletFundingRequest(a,{
      id:504,decision:'approve',actorId:1,payoutConfirmed:true
    });
    assert.equal(withdrawal.status,200);
    await a.query('COMMIT');
    result = await admin.query(`SELECT balance,withdrawable_balance FROM ${schema}.mesh_driver_wallet_accounts WHERE driver_id=9 AND currency_code='YER'`);
    assert.equal(result.rows[0].balance,'270.00');
    assert.equal(result.rows[0].withdrawable_balance,'210.00');
    result = await admin.query(`SELECT count(*)::int AS n FROM ${schema}.mesh_driver_wallet_transactions WHERE reference_key='wallet-request:504'`);
    assert.equal(result.rows[0].n,1);

    result = await admin.query(`SELECT count(*)::int AS n FROM ${schema}.mesh_driver_wallet_transactions WHERE driver_id=9`);
    assert.equal(result.rows[0].n, 6);
  } finally {
    // Always release open transactions first; a failed migration otherwise leaves
    // the admin connection aborted and can hang cleanup until the CI timeout.
    for (const client of [a, b, admin]) {
      if (client) {
        try { await client.query('ROLLBACK'); } catch (_) { /* no active transaction */ }
      }
    }
    try { await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE'); } catch (_) { /* preserve the original test failure */ }
    await Promise.all([a, b, admin].filter(Boolean).map(client => client.end().catch(() => {})));
  }
});
