'use strict';

const { buildTripSettlementPlan, toMinorUnits, fromMinorUnits } = require('./trip-settlement-plan');

async function settleCashTripCommissionDebt(client, trip) {
  if (!trip || trip.status !== 'completed' || trip.payment_method !== 'cash') {
    throw new TypeError('A completed cash trip is required');
  }
  if (!trip.driver_id || !trip.currency_code || trip.commission_rate_snapshot == null) {
    throw new TypeError('Trip driver, currency and commission snapshot are required');
  }

  const plan = buildTripSettlementPlan({
    tripId: Number(trip.id),
    paymentMethod: 'cash',
    fareAmount: trip.fare_amount,
    commissionRate: trip.commission_rate_snapshot,
    currencyCode: trip.currency_code
  });
  if (plan.commissionAmount === '0.00') return { alreadySettled: true, commissionAmount: '0.00' };

  const debt = await client.query(
    `SELECT amount,metadata FROM mesh_trip_financial_ledger
     WHERE trip_id=$1 AND entry_type='cash_commission_debt'
       AND reference_key=$2 FOR UPDATE`,
    [trip.id, `trip:${trip.id}:commission`]
  );
  if (!debt.rowCount) throw new Error('Cash commission debt is missing');
  if (String(debt.rows[0].amount) !== plan.commissionAmount) {
    throw new Error('Cash commission debt does not match the trip commission snapshot');
  }

  const inserted = await client.query(
    `INSERT INTO mesh_trip_financial_ledger
     (trip_id,entry_type,amount,currency_code,reference_key,metadata,created_by)
     VALUES($1,'adjustment',$2,$3,$4,$5::jsonb,'system')
     ON CONFLICT(reference_key) DO NOTHING RETURNING id`,
    [trip.id,plan.commissionAmount,trip.currency_code,`trip:${trip.id}:commission-paid`,
     JSON.stringify({reason:'driver_commission_cash_received',sourceReference:`trip:${trip.id}:commission`})]
  );
  if (!inserted.rowCount) return { alreadySettled: true, commissionAmount: plan.commissionAmount };

  const reserved = debt.rows[0].metadata?.withdrawableReserved ?? '0.00';
  // Release any later payouts that were held back while this debt was outstanding.
  const newlyUnlockedMinor = toMinorUnits(plan.commissionAmount) - toMinorUnits(reserved);
  if (newlyUnlockedMinor < 0n) throw new Error('Reserved commission amount exceeds the debt');
  const newlyUnlocked = fromMinorUnits(newlyUnlockedMinor);
  const wallet = await client.query(
    `UPDATE mesh_driver_wallet_accounts
     SET commission_debt_balance=commission_debt_balance-$1,
         withdrawable_balance=LEAST(
           GREATEST(balance-(commission_debt_balance-$1),0),
           withdrawable_balance+$5::numeric
         ),
         updated_at=NOW()
     WHERE driver_id=$2 AND currency_code=$3
       AND commission_debt_balance >= $1
     RETURNING balance,withdrawable_balance,commission_debt_balance`,
    [plan.commissionAmount,trip.driver_id,trip.currency_code,reserved,newlyUnlocked]
  );
  if (!wallet.rowCount) throw new Error('Driver wallet missing or commission debt balance is insufficient');

  await client.query(
    `INSERT INTO mesh_driver_wallet_transactions
     (driver_id,amount,balance_after,transaction_type,currency_code,description,reference_key,created_by)
     VALUES($1,$2,$3,'commission_payment',$4,$5,$6,'system')`,
    [trip.driver_id,plan.commissionAmount,wallet.rows[0].balance,trip.currency_code,
     'تسديد عمولة مشواري عن الرحلة رقم '+trip.id,`trip:${trip.id}:commission-paid`]
  );

  return { alreadySettled: false, commissionAmount: plan.commissionAmount };
}

module.exports = { settleCashTripCommissionDebt };
