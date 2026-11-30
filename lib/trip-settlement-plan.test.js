'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildTripSettlementPlan, toMinorUnits, fromMinorUnits } = require('./trip-settlement-plan');

test('splits a cash fare without floating point drift', () => {
  const plan = buildTripSettlementPlan({ tripId: 41, paymentMethod: 'cash', fareAmount: '1250.00', commissionRate: 10 });
  assert.equal(plan.commissionAmount, '125.00');
  assert.equal(plan.driverNetAmount, '1125.00');
  assert.equal(plan.ledgerEntries[0].referenceKey, 'trip:41:commission');
  assert.equal(plan.ledgerEntries[0].entryType, 'cash_commission_debt');
});

test('splits electronic fares and keeps currency explicit', () => {
  const plan = buildTripSettlementPlan({ tripId: 42, paymentMethod: 'electronic', fareAmount: '99.99', commissionRate: 7.5, currencyCode: 'USD' });
  assert.equal(plan.commissionAmount, '7.50');
  assert.equal(plan.driverNetAmount, '92.49');
  assert.equal(plan.ledgerEntries[0].entryType, 'electronic_commission');
  assert.equal(plan.currencyCode, 'USD');
});

test('supports zero commission without creating a ledger entry', () => {
  const plan = buildTripSettlementPlan({ tripId: 43, paymentMethod: 'cash', fareAmount: '100', commissionRate: 0 });
  assert.equal(plan.commissionAmount, '0.00');
  assert.equal(plan.ledgerEntries.length, 0);
});

test('rejects invalid inputs and unsupported currencies', () => {
  assert.throws(() => buildTripSettlementPlan({ tripId: 1, paymentMethod: 'cash', fareAmount: '-1', commissionRate: 10 }));
  assert.throws(() => buildTripSettlementPlan({ tripId: 1, paymentMethod: 'cash', fareAmount: '1', commissionRate: 101 }));
  assert.throws(() => buildTripSettlementPlan({ tripId: 1, paymentMethod: 'card', fareAmount: '1', commissionRate: 10 }));
  assert.throws(() => buildTripSettlementPlan({ tripId: 1, paymentMethod: 'cash', fareAmount: '1', commissionRate: 10, currencyCode: 'YER/USD' }));
});

test('converts decimal amounts to exact minor units', () => {
  assert.equal(toMinorUnits('10.05').toString(), '1005');
  assert.equal(fromMinorUnits(1005n), '10.05');
});

test('rounds commission half up and rejects excess decimal precision', () => {
  const plan = buildTripSettlementPlan({ tripId: 44, paymentMethod: 'cash', fareAmount: '0.10', commissionRate: 5 });
  assert.equal(plan.commissionAmount, '0.01');
  assert.throws(() => toMinorUnits('1.001'));
});

test('rejects values outside the NUMERIC(12,2) storage range', () => {
  assert.equal(toMinorUnits('9999999999.99'), 999999999999n);
  assert.throws(() => toMinorUnits('10000000000.00'), /NUMERIC\\(12,2\\)/);
  assert.throws(() => fromMinorUnits(1000000000000n), /NUMERIC\\(12,2\\)/);
  assert.throws(() => buildTripSettlementPlan({
    tripId: 45, paymentMethod: 'cash', fareAmount: '10000000000.00', commissionRate: 10
  }), /NUMERIC\\(12,2\\)/);
});
