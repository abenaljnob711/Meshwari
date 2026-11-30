'use strict';
const { buildTripSettlementPlan } = require('./trip-settlement-plan');

async function insertLedger(client, trip, entryType, amount, suffix, metadata = {}) {
  const result = await client.query(
    `INSERT INTO mesh_trip_financial_ledger
     (trip_id,entry_type,amount,currency_code,reference_key,metadata,created_by)
     VALUES($1,$2,$3,$4,$5,$6::jsonb,'system')
     ON CONFLICT(reference_key) DO NOTHING RETURNING id`,
    [trip.id,entryType,amount,trip.currency_code,`trip:${trip.id}:${suffix}`,JSON.stringify(metadata)]
  );
  return result.rowCount === 1;
}

async function recordTripPayment(client, trip) {
  if (!trip || trip.status !== 'completed') throw new TypeError('Completed trip is required');
  if (!['cash','electronic'].includes(trip.payment_method)) throw new TypeError('Trip payment method is invalid');
  if (!trip.driver_id || !trip.currency_code || trip.commission_rate_snapshot == null) {
    throw new TypeError('Trip driver, currency and commission snapshot are required');
  }
  if (trip.settlement_recorded_at) return { alreadySettled:true };
  const plan = buildTripSettlementPlan({
    tripId:Number(trip.id),paymentMethod:trip.payment_method,
    fareAmount:trip.fare_amount,commissionRate:trip.commission_rate_snapshot,
    currencyCode:trip.currency_code
  });

  if (trip.payment_method === 'cash') {
    const debt = await client.query(
      `SELECT amount,metadata FROM mesh_trip_financial_ledger
       WHERE trip_id=$1 AND entry_type='cash_commission_debt'
       AND reference_key=$2 FOR UPDATE`,
      [trip.id,`trip:${trip.id}:commission`]
    );
    if (!debt.rowCount && plan.commissionAmount !== '0.00') {
      throw new Error('Cash commission debt is missing; payment cannot be marked settled');
    }
    if (debt.rowCount) {
      const amount=debt.rows[0].amount;
      if (String(amount) !== plan.commissionAmount) {
        throw new Error('Cash commission debt does not match the trip commission snapshot');
      }
      const inserted=await insertLedger(client,trip,'adjustment',amount,'commission-paid',{
        reason:'cash_commission_collected',sourceReference:`trip:${trip.id}:commission`
      });
      if(inserted) {
        const wallet=await client.query(
          `UPDATE mesh_driver_wallet_accounts
           SET balance=balance+$1,
               withdrawable_balance=LEAST(balance+$1,withdrawable_balance+
                 COALESCE(($4::jsonb->>'withdrawableReserved')::numeric,0)),
               updated_at=NOW()
           WHERE driver_id=$2 AND currency_code=$3 RETURNING balance`,
          [amount,trip.driver_id,trip.currency_code,debt.rows[0].metadata||{}]
        );
        if(!wallet.rowCount) throw new Error('Driver wallet missing while collecting cash commission');
        await client.query(
          `INSERT INTO mesh_driver_wallet_transactions
           (driver_id,amount,balance_after,transaction_type,currency_code,description,reference_key,created_by)
           VALUES($1,$2,$3,'commission_payment',$4,$5,$6,'system')`,
          [trip.driver_id,amount,wallet.rows[0].balance,trip.currency_code,
           'تسديد عمولة مشواري عن الرحلة رقم '+trip.id,`trip:${trip.id}:commission-paid`]
        );
      }
    }
  } else {
    const inserted=await insertLedger(client,trip,'fare_collected',plan.fareAmount,'fare-collected',{
      paymentMethod:'electronic',adminConfirmedCollection:true
    });
    if(inserted) {
      if(plan.commissionAmount!=='0.00') {
        await insertLedger(client,trip,'electronic_commission',plan.commissionAmount,'commission',{
          commissionRate:trip.commission_rate_snapshot
        });
      }
      if(plan.driverNetAmount!=='0.00') {
        await insertLedger(client,trip,'driver_payout',plan.driverNetAmount,'driver-payout');
        const wallet=await client.query(
          `INSERT INTO mesh_driver_wallet_accounts(driver_id,currency_code,balance,withdrawable_balance)
           VALUES($1,$2,$3,$3)
           ON CONFLICT(driver_id,currency_code) DO UPDATE
           SET balance=mesh_driver_wallet_accounts.balance+EXCLUDED.balance,
               withdrawable_balance=mesh_driver_wallet_accounts.withdrawable_balance+EXCLUDED.withdrawable_balance,
               updated_at=NOW()
           RETURNING balance`,
          [trip.driver_id,trip.currency_code,plan.driverNetAmount]
        );
        await client.query(
          `INSERT INTO mesh_driver_wallet_transactions
           (driver_id,amount,balance_after,transaction_type,currency_code,description,reference_key,created_by)
           VALUES($1,$2,$3,'electronic_trip_payout',$4,$5,$6,'system')`,
          [trip.driver_id,plan.driverNetAmount,wallet.rows[0].balance,trip.currency_code,
           'صافي مستحق الرحلة الإلكترونية رقم '+trip.id,`trip:${trip.id}:driver-payout`]
        );
      }
    }
  }
  return {alreadySettled:false,paymentMethod:trip.payment_method,
    commissionAmount:plan.commissionAmount,driverNetAmount:plan.driverNetAmount};
}
module.exports={recordTripPayment};
