'use strict';

const { buildTripSettlementPlan, toMinorUnits, fromMinorUnits } = require('./trip-settlement-plan');

async function recordCashTripCommission(client, trip) {
  if (!trip || trip.payment_method !== 'cash') throw new TypeError('Cash trip data is required');
  if (trip.status !== 'completed') throw new TypeError('Cash commission can only be recorded for a completed trip');
  if (!trip.driver_id) throw new TypeError('A completed cash trip must have an assigned driver');
  if (!trip.currency_code || trip.commission_rate_snapshot == null) {
    throw new TypeError('Trip currency and commission snapshot are required');
  }

  const plan = buildTripSettlementPlan({
    tripId: Number(trip.id),
    paymentMethod: 'cash',
    fareAmount: trip.fare_amount,
    commissionRate: trip.commission_rate_snapshot,
    currencyCode: trip.currency_code
  });

  for (const entry of plan.ledgerEntries) {
    await client.query(
      `INSERT INTO mesh_driver_wallet_accounts (driver_id,currency_code,balance)
       VALUES($1,$2,0) ON CONFLICT(driver_id,currency_code) DO NOTHING`,
      [trip.driver_id,entry.currencyCode]
    );
    const before = await client.query(
      `SELECT balance,withdrawable_balance,commission_debt_balance
       FROM mesh_driver_wallet_accounts
       WHERE driver_id=$1 AND currency_code=$2 FOR UPDATE`,
      [trip.driver_id,entry.currencyCode]
    );
    if (!before.rowCount) throw new Error('Driver currency wallet not found while locking cash commission debt');

    const balance = toMinorUnits(before.rows[0].balance);
    const withdrawable = toMinorUnits(before.rows[0].withdrawable_balance);
    const existingDebt = toMinorUnits(before.rows[0].commission_debt_balance);
    const commission = toMinorUnits(entry.amount);
    const nextDebt = existingDebt + commission;
    const nextAvailable = balance > nextDebt ? balance - nextDebt : 0n;
    const afterCommissionHold = withdrawable > commission ? withdrawable - commission : 0n;
    const nextWithdrawable = afterCommissionHold < nextAvailable ? afterCommissionHold : nextAvailable;
    const reservedWithdrawable = fromMinorUnits(withdrawable - nextWithdrawable);

    const ledger = await client.query(
      `INSERT INTO mesh_trip_financial_ledger
       (trip_id,entry_type,amount,currency_code,reference_key,metadata,created_by)
       VALUES($1,$2,$3,$4,$5,$6::jsonb,'system')
       ON CONFLICT(reference_key) DO NOTHING RETURNING id`,
      [trip.id,entry.entryType,entry.amount,entry.currencyCode,entry.referenceKey,
       JSON.stringify({ paymentMethod:'cash', commissionRate:trip.commission_rate_snapshot,
         withdrawableReserved:reservedWithdrawable })]
    );
    if (!ledger.rowCount) continue;

    const wallet = await client.query(
      `UPDATE mesh_driver_wallet_accounts
       SET commission_debt_balance=commission_debt_balance+$1,
           withdrawable_balance=$4,
           updated_at=NOW()
       WHERE driver_id=$2 AND currency_code=$3
       RETURNING balance,withdrawable_balance,commission_debt_balance`,
      [entry.amount,trip.driver_id,entry.currencyCode,fromMinorUnits(nextWithdrawable)]
    );
    if (!wallet.rowCount) throw new Error('Driver currency wallet not found while recording cash commission debt');

    await client.query(
      `INSERT INTO mesh_driver_wallet_transactions
       (driver_id,amount,balance_after,transaction_type,currency_code,description,reference_key,created_by)
       VALUES($1,$2,$3,'trip_commission_debt',$4,$5,$6,'system')`,
      [trip.driver_id,'-'+entry.amount,wallet.rows[0].balance,entry.currencyCode,
       'عمولة مستحقة لمشواري عن الرحلة رقم '+trip.id,entry.referenceKey]
    );
  }
  return plan;
}

module.exports = { recordCashTripCommission };
