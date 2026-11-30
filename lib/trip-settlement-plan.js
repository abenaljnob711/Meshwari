'use strict';

// Monetary values in the current PostgreSQL schema use NUMERIC(12,2).
// Use integer minor units so fare splitting never depends on floating-point math.
const MAX_MINOR_UNITS = 999999999999n;

function toMinorUnits(value) {
  const raw = String(value ?? '').trim();
  if (!/^\\d+(?:\\.\\d{1,2})?$/.test(raw)) throw new TypeError('Invalid monetary amount');
  const [whole, fraction = ''] = raw.split('.');
  const amount = BigInt(whole) * 100n + BigInt((fraction + '00').slice(0, 2));
  if (amount > MAX_MINOR_UNITS) throw new RangeError('Monetary amount exceeds NUMERIC(12,2) capacity');
  return amount;
}

function fromMinorUnits(value) {
  const amount = BigInt(value);
  const absolute = amount < 0n ? -amount : amount;
  if (absolute > MAX_MINOR_UNITS) throw new RangeError('Monetary amount exceeds NUMERIC(12,2) capacity');
  const sign = amount < 0n ? '-' : '';
  return sign + (absolute / 100n).toString() + '.' + (absolute % 100n).toString().padStart(2, '0');
}

function buildTripSettlementPlan({ tripId, paymentMethod, fareAmount, commissionRate, currencyCode = 'YER' }) {
  if (!Number.isSafeInteger(Number(tripId)) || Number(tripId) <= 0) throw new TypeError('Valid trip ID is required');
  if (!['cash', 'electronic'].includes(paymentMethod)) throw new TypeError('Unsupported payment method');
  if (!/^[A-Z]{3}$/.test(String(currencyCode))) throw new TypeError('A three-letter currency code is required');

  const fare = toMinorUnits(fareAmount);
  const rate = Number(commissionRate);
  if (fare <= 0n || !Number.isFinite(rate) || rate < 0 || rate > 100) throw new RangeError('Invalid fare or commission rate');

  // Round half up to the nearest 0.01 currency unit using integer arithmetic.
  const basisPoints = BigInt(Math.round(rate * 100));
  const commission = (fare * basisPoints + 5000n) / 10000n;
  const driverNet = fare - commission;
  const ledgerEntries = commission === 0n ? [] : [{
    entryType: paymentMethod === 'cash' ? 'cash_commission_debt' : 'electronic_commission',
    amount: fromMinorUnits(commission),
    referenceKey: 'trip:' + Number(tripId) + ':commission',
    currencyCode
  }];

  return Object.freeze({
    tripId: Number(tripId),
    paymentMethod,
    currencyCode,
    fareAmount: fromMinorUnits(fare),
    commissionAmount: fromMinorUnits(commission),
    driverNetAmount: fromMinorUnits(driverNet),
    ledgerEntries: Object.freeze(ledgerEntries.map(Object.freeze))
  });
}

module.exports = { buildTripSettlementPlan, toMinorUnits, fromMinorUnits, MAX_MINOR_UNITS };
