'use strict';

async function reviewWalletFundingRequest(client, {
  id, decision, reviewerNote = null, actorId = null,
  collectionConfirmed = false, payoutConfirmed = false
}) {
  const numericActorId = actorId != null && /^\d+$/.test(String(actorId)) ? Number(actorId) : null;
  const locked = await client.query(
    'SELECT * FROM mesh_wallet_funding_requests WHERE id=$1 FOR UPDATE', [id]
  );
  if (!locked.rowCount) return { status:404, error:'الطلب غير موجود' };
  const request = locked.rows[0];
  if (request.status !== 'pending') return { status:409, error:'تمت معالجة هذا الطلب مسبقاً' };

  if (decision === 'approve') {
    if (request.request_type === 'cash_topup' && request.account_role === 'passenger') {
      if (collectionConfirmed !== true) throw new Error('أكد استلام مبلغ الشحن نقداً قبل الاعتماد');
      const wallet = await client.query(
        `UPDATE mesh_passenger_wallet_accounts SET balance=balance+$1,updated_at=NOW()
         WHERE passenger_id=$2 AND currency_code=$3 RETURNING balance`,
        [request.amount,request.account_id,request.currency_code]
      );
      if (!wallet.rowCount) throw new Error('محفظة الراكب بالعملة المطلوبة غير موجودة');
      await client.query(
        `INSERT INTO mesh_passenger_wallet_transactions
         (passenger_id,amount,balance_after,transaction_type,currency_code,description,reference_key,created_by)
         VALUES($1,$2,$3,'top_up',$4,$5,$6,$7)`,
        [request.account_id,request.amount,wallet.rows[0].balance,request.currency_code,
         'شحن نقدي معتمد - طلب '+request.id,request.reference_key,String(numericActorId || 'system')]
      );
    } else if (request.request_type === 'driver_withdrawal' && request.account_role === 'driver') {
      if (payoutConfirmed !== true) throw new Error('أكد صرف المبلغ للسائق قبل اعتماد السحب');
      const wallet = await client.query(
        `UPDATE mesh_driver_wallet_accounts
         SET balance=balance-$1,withdrawable_balance=withdrawable_balance-$1,updated_at=NOW()
         WHERE driver_id=$2 AND currency_code=$3
           AND withdrawable_balance >= $1 AND balance >= $1
         RETURNING balance`,
        [request.amount,request.account_id,request.currency_code]
      );
      if (!wallet.rowCount) throw new Error('الرصيد القابل للسحب غير كافٍ');
      await client.query(
        `INSERT INTO mesh_driver_wallet_transactions
         (driver_id,amount,balance_after,transaction_type,currency_code,description,reference_key,created_by)
         VALUES($1,$2,$3,'withdrawal',$4,$5,$6,$7)`,
        [request.account_id,'-'+request.amount,wallet.rows[0].balance,request.currency_code,
         'صرف سحب معتمد - طلب '+request.id,request.reference_key,String(numericActorId || 'system')]
      );
    } else {
      throw new Error('نوع طلب مالي غير متوافق مع نوع الحساب');
    }
  } else if (decision !== 'reject') {
    throw new TypeError('Wallet funding decision is invalid');
  }

  const updated = await client.query(
    `UPDATE mesh_wallet_funding_requests
     SET status=$1,reviewer_note=$2,reviewed_by=$3,reviewed_at=NOW()
     WHERE id=$4 RETURNING id,status,request_type,amount,currency_code,reviewed_at`,
    [decision === 'approve' ? 'approved' : 'rejected',reviewerNote || null,numericActorId,id]
  );
  await client.query(
    `INSERT INTO mesh_audit_logs(actor_id,action,target_id,details)
     VALUES($1,'wallet_funding_request_reviewed',$2,$3::jsonb)`,
    [numericActorId,request.account_id,JSON.stringify({
      requestId:id,decision,requestType:request.request_type,
      amount:request.amount,currency:request.currency_code
    })]
  );
  return { status:200, request:updated.rows[0] };
}

module.exports = { reviewWalletFundingRequest };
