'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const PgRateLimitStore = require('../lib/pg-rate-limit-store');

function makePool(handler) {
  const calls = [];
  return {
    calls,
    async query(sql, values) {
      calls.push({sql, values});
      return handler(sql, values);
    }
  };
}

test('increments are persisted using one atomic upsert and a namespaced key', async () => {
  const pool = makePool(async () => ({
    rowCount: 1,
    rows: [{hits: '3', reset_at: '2026-11-29T10:00:00.000Z'}]
  }));
  const store = new PgRateLimitStore(pool, 'auth-attempt');
  store.init({windowMs: 900000});
  const result = await store.increment('ip:127.0.0.1');
  assert.equal(result.totalHits, 3);
  assert.equal(result.resetTime.toISOString(), '2026-11-29T10:00:00.000Z');
  assert.match(pool.calls[0].sql, /ON CONFLICT \(key\) DO UPDATE/);
  assert.match(pool.calls[0].sql, /reset_at <= NOW\(\)/);
  assert.deepEqual(pool.calls[0].values, [`auth-attempt:${crypto.createHash('sha256').update('ip:127.0.0.1').digest('hex')}`, 900000]);
});

test('decrement and reset target only the namespaced key', async () => {
  const pool = makePool(async () => ({rowCount: 1, rows: []}));
  const store = new PgRateLimitStore(pool, 'registration');
  store.init({windowMs: 3600000});
  await store.decrement('client-key');
  await store.resetKey('client-key');
  assert.match(pool.calls[0].sql, /GREATEST\(0, hits - 1\)/);
  assert.match(pool.calls[1].sql, /DELETE FROM public\.mesh_rate_limit_counters/);
  assert.deepEqual(pool.calls.map(x => x.values), [
    [`registration:${crypto.createHash('sha256').update('client-key').digest('hex')}`],
    [`registration:${crypto.createHash('sha256').update('client-key').digest('hex')}`]
  ]);
});

test('get returns undefined for absent or expired counters', async () => {
  const pool = makePool(async () => ({rowCount: 0, rows: []}));
  const store = new PgRateLimitStore(pool, 'admin-login');
  store.init({windowMs: 900000});
  assert.equal(await store.get('client-key'), undefined);
  assert.match(pool.calls[0].sql, /reset_at > NOW\(\)/);
});

test('rejects an invalid rate-limit window', () => {
  const store = new PgRateLimitStore(makePool(async () => ({})), 'bad');
  assert.throws(() => store.init({windowMs: 0}), /positive integer/);
});
