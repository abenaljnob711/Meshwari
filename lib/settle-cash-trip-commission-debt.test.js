'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { settleCashTripCommissionDebt } = require('./settle-cash-trip-commission-debt');

const trip = {
  id: 71, driver_id: 9, status: 'completed', payment_method: 'cash',
  fare_amount: '100.00', commission_rate_snapshot: '10.00', currency_code: 'YER'
};

test('settles cash commission only after explicit receipt confirmation path', async () => {
  const calls = [];
  const client = { query: async (sql, values) => {
    calls.push({sql,values});
    if (sql.includes('SELECT amount,currency_code,metadata')) return {
      rowCount: 1, rows: [{amount:'10.00',currency_code:'YER',metadata:{withdrawableReserved:'10.00'}}]
    };
    if (sql.includes('INSERT INTO mesh_trip_financial_ledger')) return {rowCount:1,rows:[{id:2}]};
    if (sql.includes('UPDATE mesh_driver_wallet_accounts')) return {rowCount:1,rows:[{balance:'100.00'}]};
    return {rowCount:1,rows:[]};
  }};
  const result = await settleCashTripCommissionDebt(client,trip);
  assert.equal(result.alreadySettled,false);
  assert.equal(result.commissionAmount,'10.00');
  assert.ok(calls.some(x=>x.sql.includes('commission_payment')));
});

test('does not credit the wallet twice for duplicate commission receipt', async () => {
  const calls = [];
  const client = { query: async sql => {
    calls.push(sql);
    if (sql.includes('SELECT amount,currency_code,metadata')) return {
      rowCount: 1, rows: [{amount:'10.00',currency_code:'YER',metadata:{withdrawableReserved:'10.00'}}]
    };
    if (sql.includes('INSERT INTO mesh_trip_financial_ledger')) return {rowCount:0,rows:[]};
    return {rowCount:1,rows:[]};
  }};
  const result = await settleCashTripCommissionDebt(client,trip);
  assert.equal(result.alreadySettled,true);
  assert.equal(calls.filter(x=>x.includes('UPDATE mesh_driver_wallet_accounts')).length,0);
});

test('rejects missing or mismatched commission debt', async () => {
  const missing = {query:async()=>({rowCount:0,rows:[]})};
  await assert.rejects(()=>settleCashTripCommissionDebt(missing,trip),/debt is missing/);
  const mismatch = {query:async()=>({rowCount:1,rows:[{amount:'9.00',currency_code:'YER',metadata:{}}]})};
  await assert.rejects(()=>settleCashTripCommissionDebt(mismatch,trip),/does not match/);
});
