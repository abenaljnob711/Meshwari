'use strict';

const crypto = require('node:crypto');

class PgRateLimitStore {
  constructor(pool, namespace) {
    this.pool = pool;
    this.namespace = String(namespace);
    this.windowMs = 0;
  }

  init(options) {
    this.windowMs = Number(options?.windowMs);
    if (!Number.isSafeInteger(this.windowMs) || this.windowMs < 1) {
      throw new TypeError('A positive integer windowMs is required');
    }
  }

  keyFor(key) {
    const digest = crypto.createHash('sha256').update(String(key)).digest('hex');
    return `${this.namespace}:${digest}`;
  }

  async increment(key) {
    const result = await this.pool.query(
      `INSERT INTO public.mesh_rate_limit_counters (key, hits, reset_at)
       VALUES ($1, 1, NOW() + ($2::bigint * INTERVAL '1 millisecond'))
       ON CONFLICT (key) DO UPDATE
       SET hits = CASE
             WHEN mesh_rate_limit_counters.reset_at <= NOW() THEN 1
             ELSE mesh_rate_limit_counters.hits + 1
           END,
           reset_at = CASE
             WHEN mesh_rate_limit_counters.reset_at <= NOW()
               THEN NOW() + ($2::bigint * INTERVAL '1 millisecond')
             ELSE mesh_rate_limit_counters.reset_at
           END
       RETURNING hits, reset_at`,
      [this.keyFor(key), this.windowMs]
    );
    return {
      totalHits: Number(result.rows[0].hits),
      resetTime: new Date(result.rows[0].reset_at)
    };
  }

  async decrement(key) {
    await this.pool.query(
      `UPDATE public.mesh_rate_limit_counters
       SET hits = GREATEST(0, hits - 1)
       WHERE key = $1`,
      [this.keyFor(key)]
    );
  }

  async resetKey(key) {
    await this.pool.query(
      'DELETE FROM public.mesh_rate_limit_counters WHERE key = $1',
      [this.keyFor(key)]
    );
  }

  async get(key) {
    const result = await this.pool.query(
      `SELECT hits, reset_at
       FROM public.mesh_rate_limit_counters
       WHERE key = $1 AND reset_at > NOW()`,
      [this.keyFor(key)]
    );
    if (!result.rowCount) return undefined;
    return {
      totalHits: Number(result.rows[0].hits),
      resetTime: new Date(result.rows[0].reset_at)
    };
  }

  async shutdown() {}
}

module.exports = PgRateLimitStore;
