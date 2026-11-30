'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');
const { recordCashTripCommission } = require('../lib/record-cash-trip-commission');
const { recordTripPayment } = require('../lib/record-trip-payment');
const { settleCashTripCommissionDebt } = require('../lib/settle-cash-trip-commission-debt');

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
  let a, b;
  try {
    await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    await admin.query('CREATE SCHEMA ' + schema);
    await admin.query('SET search_path TO ' + schema);
    // Supabase provides these API roles; create them in this disposable PostgreSQL
    // service so the production migration's privilege revocation is tested faithfully.
    await admin.query('CREATE ROLE anon NOLOGIN');
    await admin.query('CREATE ROLE authenticated NOLOGIN');
    await admin.query(`
      CREATE TABLE mesh_accounts (id BIGINT PRIMARY KEY);
      CREATE TABLE mesh_driver_profiles (
        account_id BIGINT PRIMARY KEY REFERENCES mesh_accounts(id)
      );
      CREATE TABLE mesh_passenger_profiles (
        account_id BIGINT PRIMARY KEY REFERENCES mesh_accounts(id)
      );
      CREATE TABLE mesh_trips (
        id BIGSERIAL PRIMARY KEY,
        driver_id BIGINT,
        fare_amount NUMERIC(12,2) NOT NULL,
        status VARCHAR(20) NOT NULL
      );
    `);
    const migration = fs.readFileSync(
      path.join(__dirname, '../supabase/migrations/20261129214453_create_trip_financial_ledgers.sql'),
      'utf8'
    );
    await admin.query(migration);
    await admin.query('INSERT INTO mesh_accounts(id) VALUES (9)');
    await admin.query('INSERT INTO mesh_driver_profiles(account_id) VALUES (9)');
    await admin.query('INSERT INTO mesh_passenger_profiles(account_id) VALUES (9)');
    await admin.query(`
      INSERT INTO mesh_trips(id,driver_id,fare_amount,status)
      VALUES (71,9,100.00,'completed'),(72,9,100.00,'completed'),(73,9,100.00,'completed'),(74,9,100.00,'completed'),(75,9,100.00,'completed')
    `);

    const trip = id => ({
      id, driver_id: 9, status: 'completed', payment_method: 'cash',
      fare_amount: '100.00', commission_rate_snapshot: '10.00', currency_code: 'YER'
    });

    await admin.query(
      `INSERT INTO ${schema}.mesh_driver_wallet_accounts(driver_id,currency_code,balance,withdrawable_balance)
       VALUES(9,'YER',100.00,50.00)`
    );
    a = await connect();
    await a.query('BEGIN');
    await recordCashTripCommission(a, trip(71));
    await a.query('COMMIT');

    let result = await admin.query(
      `SELECT balance FROM ${schema}.mesh_driver_wallet_accounts WHERE driver_id=9 AND currency_code='YER'`
    );
    assert.equal(result.rows[0].balance, '90.00');
    result = await admin.query(
      `SELECT withdrawable_balance FROM ${schema}.mesh_driver_wallet_accounts WHERE driver_id=9 AND currency_code='YER'`
    );
    assert.equal(result.rows[0].withdrawable_balance, '40.00');
    result = await admin.query(`SELECT count(*)::int AS n FROM ${schema}.mesh_trip_financial_ledger WHERE trip_id=71`);
    assert.equal(result.rows[0].n, 1);

    // Cash collection settles the previously recorded commission debt exactly once.
    await a.query('BEGIN');
    await recordTripPayment(a, trip(71));
    await a.query('COMMIT');
    result = await admin.query(
      `SELECT balance FROM ${schema}.mesh_driver_wallet_accounts WHERE driver_id=9 AND currency_code='YER'`
    );
    assert.equal(result.rows[0].balance, '90.00');
    result = await admin.query(
      `SELECT withdrawable_balance FROM ${schema}.mesh_driver_wallet_accounts WHERE driver_id=9 AND currency_code='YER'`
    );
    assert.equal(result.rows[0].withdrawable_balance, '40.00');
    result = await admin.query(`SELECT count(*)::int AS n FROM ${schema}.mesh_trip_financial_ledger WHERE trip_id=71`);
    assert.equal(result.rows[0].n, 2);
    await a.query('BEGIN');
    await recordTripPayment(a, trip(71));
    await a.query('COMMIT');
    result = await admin.query(
      `SELECT balance FROM ${schema}.mesh_driver_wallet_accounts WHERE driver_id=9 AND currency_code='YER'`
    );
    assert.equal(result.rows[0].balance, '90.00');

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
    const concurrentElectronicTrip = { ...trip(75), payment_method:'electronic' };
    await a.query('BEGIN');
    const firstElectronicSettlement = recordTripPayment(a, concurrentElectronicTrip);
    await b.query('BEGIN');
    const secondElectronicSettlement = recordTripPayment(b, concurrentElectronicTrip);
    await a.query('COMMIT');
    await firstElectronicSettlement;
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
    assert.equal(result.rows[0].balance, '190.00');

    // Two transactions racing to settle one trip must create one debit only.
    b = await connect();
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
    assert.equal(result.rows[0].balance, '180.00');
    result = await admin.query(
      `SELECT withdrawable_balance FROM ${schema}.mesh_driver_wallet_accounts WHERE driver_id=9 AND currency_code='YER'`
    );
    assert.equal(result.rows[0].withdrawable_balance, '130.00');
    const rejectedWithdrawal = await admin.query(
      `UPDATE ${schema}.mesh_driver_wallet_accounts
       SET balance=balance-200,withdrawable_balance=withdrawable_balance-200
       WHERE driver_id=9 AND currency_code='YER'
         AND balance >= 200 AND withdrawable_balance >= 200
       RETURNING balance`
    );
    assert.equal(rejectedWithdrawal.rowCount, 0);
    result = await admin.query(`SELECT count(*)::int AS n FROM ${schema}.mesh_driver_wallet_transactions WHERE driver_id=9`);
    assert.equal(result.rows[0].n, 4);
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
