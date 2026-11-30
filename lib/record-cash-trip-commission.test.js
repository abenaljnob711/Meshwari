'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { recordCashTripCommission } = require('./record-cash-trip-commission');

function completedCashTrip(overrides = {}) {
  return {
    id: 71,
    driver_id: 9,
    status: 'completed',
    payment_method: 'cash',
    fare_amount: '100.00',
    commission_rate_snapshot: '10',
    currency_code: 'YER',
    ...overrides
  };
}

test('records commission in the trip currency wallet', async () => {
  const calls = [];
  const client = { query: async (sql, values) => {
    calls.push({ sql, values });
    if (sql.includes('SELECT balance,withdrawable_balance')) return { rowCount: 1, rows: [{ balance: '100.00', withdrawable_balance: '50.00', commission_debt_balance: '0.00' }] };
    if (sql.includes('INSERT INTO mesh_trip_financial_ledger')) return { rowCount: 1, rows: [{ id: 1 }] };
    if (sql.includes('UPDATE mesh_driver_wallet_accounts')) return { rowCount: 1, rows: [{ balance: '100.00', withdrawable_balance: '40.00', commission_debt_balance: '10.00' }] };
    return { rowCount: 1, rows: [] };
  }};
  const plan = await recordCashTripCommission(client, completedCashTrip());
  assert.equal(plan.commissionAmount, '10.00');
  assert.ok(calls.some(x => x.sql.includes('mesh_driver_wallet_accounts') && x.values[1] === 9 && x.values[2] === 'YER'));
  assert.ok(calls.some(x => x.sql.includes('mesh_driver_wallet_transactions') && x.values[3] === 'YER'));
});

test('does not debit wallet twice when the ledger reference already exists', async () => {
  const calls = [];
  const client = { query: async sql => {
    calls.push(sql);
    if (sql.includes('SELECT balance,withdrawable_balance')) return { rowCount: 1, rows: [{ balance: '100.00', withdrawable_balance: '50.00', commission_debt_balance: '0.00' }] };
    if (sql.includes('INSERT INTO mesh_trip_financial_ledger')) return { rowCount: 0, rows: [] };
    return { rowCount: 1, rows: [{ balance: 0 }] };
  }};
  await recordCashTripCommission(client, completedCashTrip());
  assert.equal(calls.filter(x => x.includes('UPDATE mesh_driver_wallet_accounts')).length, 0);
  assert.equal(calls.filter(x => x.includes('INSERT INTO mesh_driver_wallet_transactions')).length, 0);
});

test('fails closed if the currency wallet cannot be updated', async () => {
  const client = { query: async sql => {
    if (sql.includes('SELECT balance,withdrawable_balance')) return { rowCount: 1, rows: [{ balance: '100.00', withdrawable_balance: '50.00', commission_debt_balance: '0.00' }] };
    if (sql.includes('INSERT INTO mesh_trip_financial_ledger')) return { rowCount: 1, rows: [{ id: 1 }] };
    if (sql.includes('UPDATE mesh_driver_wallet_accounts')) return { rowCount: 0, rows: [] };
    return { rowCount: 1, rows: [] };
  }};
  await assert.rejects(() => recordCashTripCommission(client, completedCashTrip()), /wallet not found/);
});

test('rejects trips without an explicit currency snapshot', async () => {
  await assert.rejects(
    () => recordCashTripCommission({ query: async () => ({ rowCount: 1, rows: [] }) }, completedCashTrip({ currency_code: null })),
    /currency and commission snapshot/
  );
});
