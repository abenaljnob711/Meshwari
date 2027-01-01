'use strict';

require('dotenv').config();

const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { Pool } = require('pg');
const rateLimit = require('express-rate-limit');
const PgRateLimitStore = require('./lib/pg-rate-limit-store');
const path = require('path');
const identityStorage = require('./lib/identity-storage');
const { calculateTripSettlement } = require('./meshwari-policy');

const app = express();
app.set('trust proxy', 1);
const PORT = Number(process.env.PORT || 3000);

const required = ['DATABASE_URL', 'JWT_SECRET'];
for (const key of required) {
  if (!process.env[key]) {
    console.error(`Missing environment variable: ${key}`);
    process.exit(1);
  }
}
if (process.env.JWT_SECRET.length < 32) {
  console.error('JWT_SECRET must contain at least 32 characters.');
  process.exit(1);
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.PGSSLMODE === 'disable' ? false : { rejectUnauthorized: false },
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000
});

app.disable('x-powered-by');
app.use(helmet({ contentSecurityPolicy: false }));
app.use((req, res, next) => {
  const identityUpload = req.path === '/api/register' || /^\/api\/admin\/accounts\/\d+\/documents$/.test(req.path);
  express.json({ limit: identityUpload ? '20mb' : '1mb' })(req, res, next);
});

const origins = (process.env.ALLOWED_ORIGINS || '')
  .split(',').map(x => x.trim()).filter(Boolean);
// Capacitor Android WebViews use this local origin with androidScheme=https.
const nativeAppOrigins = new Set(['https://localhost', 'capacitor://localhost']);

app.use(cors({
  origin(origin, cb) {
    if (!origin || origins.length === 0 || origins.includes(origin) || nativeAppOrigins.has(origin)) return cb(null, true);
    return cb(new Error('Origin not allowed'));
  },
  methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'],
  allowedHeaders: ['Content-Type', 'Authorization']
}));

const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, limit: 900,
  standardHeaders: true, legacyHeaders: false
});
const adminLoginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, limit: 5,
  standardHeaders: true, legacyHeaders: false,
  store: new PgRateLimitStore(pool, 'admin-login'),
  message: { error: 'محاولات كثيرة. حاول بعد 15 دقيقة' }
});
const authAttemptLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, limit: 10,
  standardHeaders: true, legacyHeaders: false,
  store: new PgRateLimitStore(pool, 'auth-attempt'),
  message: { error: 'محاولات كثيرة. انتظر 15 دقيقة ثم حاول مجدداً' }
});
const registrationLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, limit: 5,
  standardHeaders: true, legacyHeaders: false,
  store: new PgRateLimitStore(pool, 'registration'),
  message: { error: 'تم تجاوز عدد طلبات التسجيل. حاول لاحقاً' }
});
const usedAdminUnlockChallenges = new Map();
const adminRecoveryLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, limit: 5,
  standardHeaders: true, legacyHeaders: false,
  store: new PgRateLimitStore(pool, 'admin-recovery'),
  message: { error: 'محاولات كثيرة. حاول لاحقاً' }
});

app.use('/api', apiLimiter);
app.use(express.static(path.join(__dirname, 'public')));

const asyncHandler = fn => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);
const clean = (value, max = 200) => String(value ?? '').trim().slice(0, max);
const validNationalId = value => /^[0-9]{6,20}$/.test(String(value || ''));
const YEMEN_GOVERNORATES = new Set(["أبين", "عدن", "البيضاء", "الحديدة", "الجوف", "المهرة", "المحويت", "أمانة العاصمة", "عمران", "ذمار", "حضرموت", "حجة", "إب", "لحج", "مأرب", "ريمة", "شبوة", "صعدة", "صنعاء", "تعز", "الضالع", "سقطرى"]);

const validAdminPassword = value =>
  typeof value === 'string' && value.length >= 12 && value.length <= 200;

function safeEqual(a, b) {
  const left = Buffer.from(String(a || ''), 'utf8');
  const right = Buffer.from(String(b || ''), 'utf8');
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

const signToken = (sub, accountRole, tokenVersion = 0) => {
  const payload = accountRole === 'admin'
    ? { sub: String(sub), role: accountRole, ver: Number(tokenVersion) }
    : { sub: String(sub), role: accountRole };

  // Passenger and driver trust remains on this device until its local app data is cleared.
  // Administrator sessions deliberately retain their existing four-hour expiry.
  const options = accountRole === 'admin' ? { expiresIn: '4h' } : {};
  return jwt.sign(payload, process.env.JWT_SECRET, options);
};

async function auth(req, res, next) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) return res.status(401).json({ error: 'يلزم تسجيل الدخول' });
  try {
    const rawToken = header.slice(7);
    const tokenHint = jwt.decode(rawToken);
    // Keep existing passenger/driver tokens valid after their former 12-hour expiry.
    // Signature verification and the live account-status check below still apply.
    const decoded = jwt.verify(rawToken, process.env.JWT_SECRET, {
      ignoreExpiration: ['passenger', 'driver'].includes(tokenHint?.role)
    });
    if (decoded.role === 'admin') {
      if (decoded.sub === 'admin') {
        const owner = await pool.query('SELECT token_version FROM mesh_admin_auth WHERE id = 1');
        if (!owner.rowCount || Number(decoded.ver) !== Number(owner.rows[0].token_version)) {
          return res.status(401).json({ error: 'انتهت صلاحية الجلسة. سجل الدخول مجدداً' });
        }
        req.user = { ...decoded, isOwner: true, permissions: ['*'], adminId: 1 };
      } else {
        const match = /^admin:(\d+)$/.exec(String(decoded.sub || ''));
        if (!match) return res.status(401).json({ error: 'جلسة المدير غير صالحة' });
        const result = await pool.query(
          `SELECT id, username, permissions, token_version, is_active
           FROM mesh_admin_users WHERE id = $1`, [match[1]]
        );
        if (!result.rowCount || !result.rows[0].is_active || Number(decoded.ver) !== Number(result.rows[0].token_version)) {
          return res.status(401).json({ error: 'تم إيقاف حساب المدير أو انتهت جلسته' });
        }
        req.user = { ...decoded, isOwner: false, adminId: Number(result.rows[0].id),
          username: result.rows[0].username, permissions: result.rows[0].permissions || [] };
      }
    } else if (['passenger', 'driver'].includes(decoded.role)) {
      const account = await pool.query(
        `UPDATE mesh_accounts SET last_activity_at = NOW()
         WHERE id = $1 AND role = $2 AND status = 'active' AND lifecycle_state = 'open'
         RETURNING id`, [decoded.sub, decoded.role]
      );
      if (!account.rowCount) return res.status(403).json({ error: 'الحساب موقوف أو مغلق أو غير معتمد' });
      req.user = decoded;
    } else {
      req.user = decoded;
    }
    return next();
  } catch (error) {
    if (error && (error.name === 'JsonWebTokenError' || error.name === 'TokenExpiredError')) {
      return res.status(401).json({ error: 'الجلسة غير صالحة، سجل الدخول مجدداً' });
    }
    return next(error);
  }
}

const adminPermissionForRequest = req => {
  const path = req.path || '';
  const method = String(req.method || 'GET').toUpperCase();
  if (path === '/admin/whatsapp/settings') return 'manage_whatsapp_settings';
  if (path === '/admin/whatsapp/test') return 'manage_whatsapp_settings';
  if (path === '/admin/accounts' && method === 'GET') return 'issue_otp';
  if (path === '/admin/otp-eligible-accounts') return 'issue_otp';
  if (/^\/admin\/accounts\/\d+\/issue-code$/.test(path) && method === 'POST') return 'issue_otp';
  if (path === '/admin/me') return null;
  return '__owner_only__';
};

const role = (...allowed) => (req, res, next) => {
  if (!req.user || !allowed.includes(req.user.role)) return res.status(403).json({ error: 'ليس لديك صلاحية' });
  if (req.user.role === 'admin' && !req.user.isOwner) {
    const needed = adminPermissionForRequest(req);
    if (needed === '__owner_only__' || (needed && !req.user.permissions.includes(needed))) {
      return res.status(403).json({ error: 'هذه العملية غير مشمولة بصلاحيات حسابك' });
    }
  }
  next();
};

const adminActorId = req => req.user?.isOwner ? 1 : (req.user?.adminId || null);

async function audit(actorId, action, targetId, details = {}) {
  await pool.query(
    `INSERT INTO mesh_audit_logs (actor_id, action, target_id, details)
     VALUES ($1, $2, $3, $4)`,
    [
      actorId && /^\d+$/.test(String(actorId)) ? actorId : null,
      action, targetId || null, JSON.stringify(details)
    ]
  );
}

const DEFAULT_APPROVAL_POLICIES = { passenger: 'manual', driver: 'manual' };

async function getApprovalPolicies(db = pool) {
  const result = await db.query(
    `SELECT setting_key, setting_value FROM mesh_settings
     WHERE setting_key IN ('passenger_approval_mode','driver_approval_mode')`
  );
  const values = Object.fromEntries(result.rows.map(row => [row.setting_key, row.setting_value]));
  return {
    passenger: values.passenger_approval_mode === 'automatic' ? 'automatic' : DEFAULT_APPROVAL_POLICIES.passenger,
    driver: values.driver_approval_mode === 'automatic' ? 'automatic' : DEFAULT_APPROVAL_POLICIES.driver
  };
}


async function processR2DeletionQueue(limit = 20) {
  const client = await pool.connect();
  let rows = [];
  try {
    await client.query('BEGIN');
    const due = await client.query(
      `SELECT id, object_key FROM mesh_r2_deletion_queue
       WHERE next_attempt_at <= NOW()
       ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED`, [limit]
    );
    if (due.rowCount) {
      const ids = due.rows.map(row => row.id);
      await client.query(
        `UPDATE mesh_r2_deletion_queue
         SET next_attempt_at = NOW() + INTERVAL '10 minutes'
         WHERE id = ANY($1::bigint[])`, [ids]
      );
    }
    rows = due.rows;
    await client.query('COMMIT');
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    throw error;
  } finally { client.release(); }
  for (const row of rows) {
    try {
      await identityStorage.remove(row.object_key);
      await pool.query('DELETE FROM mesh_r2_deletion_queue WHERE id=$1', [row.id]);
    } catch (error) {
      await pool.query(
        `UPDATE mesh_r2_deletion_queue
         SET attempts=attempts+1, last_error=$2,
             next_attempt_at=NOW()+make_interval(secs => LEAST(86400::double precision,
               60::double precision * POWER(2, LEAST(attempts, 10))::double precision))
         WHERE id=$1`, [row.id, String(error.message || 'R2 delete failed').slice(0, 500)]
      );
      console.error('R2 deletion queued for retry:', row.id, error.message);
    }
  }
}
async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS mesh_rate_limit_counters (
      key TEXT PRIMARY KEY,
      hits INTEGER NOT NULL DEFAULT 0 CHECK (hits >= 0),
      reset_at TIMESTAMPTZ NOT NULL
    );
    ALTER TABLE mesh_rate_limit_counters ENABLE ROW LEVEL SECURITY;
    CREATE TABLE IF NOT EXISTS mesh_accounts (
      id BIGSERIAL PRIMARY KEY,
      national_id VARCHAR(30) UNIQUE NOT NULL,
      full_name VARCHAR(150) NOT NULL,
      phone VARCHAR(40) NOT NULL,
      role VARCHAR(20) NOT NULL CHECK (role IN ('passenger','driver')),
      status VARCHAR(20) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','active','rejected','blocked')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE mesh_accounts ADD COLUMN IF NOT EXISTS nickname VARCHAR(100);
    ALTER TABLE mesh_accounts ADD COLUMN IF NOT EXISTS province VARCHAR(100);
    ALTER TABLE mesh_accounts ADD COLUMN IF NOT EXISTS approval_mode VARCHAR(20) NOT NULL DEFAULT 'manual';
    ALTER TABLE mesh_accounts ADD COLUMN IF NOT EXISTS verification_status VARCHAR(30) NOT NULL DEFAULT 'not_submitted';
    ALTER TABLE mesh_accounts ADD COLUMN IF NOT EXISTS last_activity_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
    ALTER TABLE mesh_accounts ADD COLUMN IF NOT EXISTS lifecycle_state VARCHAR(20) NOT NULL DEFAULT 'open';
    ALTER TABLE mesh_accounts ADD COLUMN IF NOT EXISTS status_before_block VARCHAR(20);
    ALTER TABLE mesh_accounts ADD COLUMN IF NOT EXISTS closed_at TIMESTAMPTZ;
    ALTER TABLE mesh_accounts ADD COLUMN IF NOT EXISTS closure_reason TEXT;
    ALTER TABLE mesh_accounts ADD COLUMN IF NOT EXISTS anonymized_at TIMESTAMPTZ;
    ALTER TABLE mesh_accounts ADD COLUMN IF NOT EXISTS anonymization_reason TEXT;
    ALTER TABLE mesh_accounts ALTER COLUMN national_id DROP NOT NULL;
    DO $$ BEGIN
      ALTER TABLE mesh_accounts ADD CONSTRAINT mesh_accounts_lifecycle_state_check
        CHECK (lifecycle_state IN ('open','suspended','closed','anonymized'));
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    -- Legacy blocked accounts were temporary stops in the previous administration UI.
    UPDATE mesh_accounts SET lifecycle_state = 'suspended',
      status_before_block = CASE
        WHEN verification_status IN ('awaiting_documents','pending') THEN 'pending'
        ELSE 'active' END
      WHERE status = 'blocked' AND lifecycle_state = 'open' AND status_before_block IS NULL;
    CREATE INDEX IF NOT EXISTS mesh_accounts_activity_idx
      ON mesh_accounts(last_activity_at DESC);
    CREATE INDEX IF NOT EXISTS mesh_accounts_lifecycle_idx
      ON mesh_accounts(lifecycle_state, role, status);

    CREATE TABLE IF NOT EXISTS mesh_passenger_profiles (
      account_id BIGINT PRIMARY KEY REFERENCES mesh_accounts(id) ON DELETE CASCADE,
      customer_debt NUMERIC(12,2) NOT NULL DEFAULT 0,
      is_blocked BOOLEAN NOT NULL DEFAULT FALSE
    );
    ALTER TABLE mesh_passenger_profiles ADD COLUMN IF NOT EXISTS wallet_balance NUMERIC(12,2) NOT NULL DEFAULT 0;
    CREATE TABLE IF NOT EXISTS mesh_driver_profiles (
      account_id BIGINT PRIMARY KEY REFERENCES mesh_accounts(id) ON DELETE CASCADE,
      car_type VARCHAR(100) NOT NULL,
      car_model VARCHAR(100) NOT NULL,
      car_color VARCHAR(60) NOT NULL,
      plate_number VARCHAR(50) NOT NULL,
      registration_number VARCHAR(80) NOT NULL,
      vehicle_image_url TEXT,
      wallet_balance NUMERIC(12,2) NOT NULL DEFAULT 0,
      withdrawable_balance NUMERIC(12,2) NOT NULL DEFAULT 0,
      is_off_duty BOOLEAN NOT NULL DEFAULT TRUE
    );
    CREATE TABLE IF NOT EXISTS mesh_driver_vehicles (
      id BIGSERIAL PRIMARY KEY,
      driver_id BIGINT NOT NULL REFERENCES mesh_accounts(id) ON DELETE CASCADE,
      car_type VARCHAR(100) NOT NULL,
      car_model VARCHAR(100) NOT NULL,
      car_color VARCHAR(60) NOT NULL,
      plate_number VARCHAR(50) NOT NULL,
      registration_number VARCHAR(80) NOT NULL,
      vehicle_image_url TEXT,
      status VARCHAR(20) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','approved','rejected','replaced','removed')),
      is_current BOOLEAN NOT NULL DEFAULT FALSE,
      submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      reviewed_at TIMESTAMPTZ,
      review_reason TEXT
    );
    CREATE INDEX IF NOT EXISTS mesh_driver_vehicles_driver_idx
      ON mesh_driver_vehicles(driver_id, submitted_at DESC);
    CREATE INDEX IF NOT EXISTS mesh_driver_vehicles_pending_idx
      ON mesh_driver_vehicles(status, submitted_at DESC);
    -- Preserve the vehicle already in use when this history table is introduced.
    INSERT INTO mesh_driver_vehicles
      (driver_id, car_type, car_model, car_color, plate_number, registration_number,
       vehicle_image_url, status, is_current)
    SELECT d.account_id, d.car_type, d.car_model, d.car_color, d.plate_number,
      d.registration_number, d.vehicle_image_url,
      'approved', TRUE
    FROM mesh_driver_profiles d
    JOIN mesh_accounts a ON a.id = d.account_id
    WHERE a.lifecycle_state <> 'anonymized' AND NOT EXISTS (
      SELECT 1 FROM mesh_driver_vehicles v WHERE v.driver_id = d.account_id
    );

    CREATE TABLE IF NOT EXISTS mesh_otp_requests (
      id BIGSERIAL PRIMARY KEY,
      account_id BIGINT NOT NULL REFERENCES mesh_accounts(id) ON DELETE CASCADE,
      otp_hash TEXT NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      used_at TIMESTAMPTZ,
      attempts INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS mesh_otp_account_idx ON mesh_otp_requests(account_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS mesh_trips (
      id BIGSERIAL PRIMARY KEY,
      passenger_id BIGINT NOT NULL REFERENCES mesh_accounts(id),
      driver_id BIGINT REFERENCES mesh_accounts(id),
      pickup_address TEXT,
      dropoff_address TEXT NOT NULL,
      pickup_lat DOUBLE PRECISION,
      pickup_lng DOUBLE PRECISION,
      dropoff_lat DOUBLE PRECISION,
      dropoff_lng DOUBLE PRECISION,
      distance_km NUMERIC(10,2),
      fare_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
      status VARCHAR(30) NOT NULL DEFAULT 'requested',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE mesh_driver_profiles ADD COLUMN IF NOT EXISTS latitude DOUBLE PRECISION;
    ALTER TABLE mesh_driver_profiles ADD COLUMN IF NOT EXISTS longitude DOUBLE PRECISION;
    ALTER TABLE mesh_driver_profiles ADD COLUMN IF NOT EXISTS location_updated_at TIMESTAMPTZ;
    ALTER TABLE mesh_trips ADD COLUMN IF NOT EXISTS payment_status VARCHAR(20) NOT NULL DEFAULT 'unpaid';
    ALTER TABLE mesh_trips ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ;
    ALTER TABLE mesh_trips ADD COLUMN IF NOT EXISTS commission_amount NUMERIC(12,2);
    ALTER TABLE mesh_trips ADD COLUMN IF NOT EXISTS driver_net_amount NUMERIC(12,2);
    ALTER TABLE mesh_trips ADD COLUMN IF NOT EXISTS commission_locked_at TIMESTAMPTZ;
    CREATE TABLE IF NOT EXISTS mesh_wallet_ledger (
      id BIGSERIAL PRIMARY KEY,
      account_id BIGINT NOT NULL REFERENCES mesh_accounts(id) ON DELETE CASCADE,
      trip_id BIGINT REFERENCES mesh_trips(id) ON DELETE SET NULL,
      direction VARCHAR(10) NOT NULL CHECK(direction IN ('credit','debit')),
      amount NUMERIC(12,2) NOT NULL CHECK(amount >= 0),
      status VARCHAR(16) NOT NULL DEFAULT 'posted' CHECK(status IN ('pending','posted','settled','void')),
      reason TEXT NOT NULL,
      balance_after NUMERIC(12,2) NOT NULL DEFAULT 0,
      idempotency_key TEXT NOT NULL UNIQUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS mesh_wallet_ledger_account_idx ON mesh_wallet_ledger(account_id,created_at DESC,id DESC);
    CREATE TABLE IF NOT EXISTS mesh_notifications (
      id BIGSERIAL PRIMARY KEY,
      account_id BIGINT NOT NULL REFERENCES mesh_accounts(id) ON DELETE CASCADE,
      notification_type VARCHAR(40) NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL DEFAULT '',
      payload JSONB NOT NULL DEFAULT '{}'::jsonb,
      idempotency_key TEXT UNIQUE,
      read_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS mesh_notifications_account_idx
      ON mesh_notifications(account_id,created_at DESC,id DESC);
    CREATE TABLE IF NOT EXISTS mesh_trip_ratings (
      id BIGSERIAL PRIMARY KEY,
      trip_id BIGINT NOT NULL REFERENCES mesh_trips(id) ON DELETE CASCADE,
      reviewer_id BIGINT NOT NULL REFERENCES mesh_accounts(id) ON DELETE CASCADE,
      reviewee_id BIGINT NOT NULL REFERENCES mesh_accounts(id) ON DELETE CASCADE,
      reviewer_role VARCHAR(20) NOT NULL CHECK (reviewer_role IN ('passenger','driver')),
      stars SMALLINT NOT NULL CHECK (stars BETWEEN 1 AND 5),
      note TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(trip_id, reviewer_id)
    );
    CREATE INDEX IF NOT EXISTS mesh_trip_ratings_reviewee_idx ON mesh_trip_ratings(reviewee_id,created_at DESC);
    INSERT INTO mesh_settings(setting_key,setting_value) VALUES('fixed_commission_amount','0')
      ON CONFLICT(setting_key) DO NOTHING;
    CREATE INDEX IF NOT EXISTS mesh_driver_location_idx
      ON mesh_driver_profiles(is_off_duty, location_updated_at DESC);
    CREATE INDEX IF NOT EXISTS mesh_trips_driver_status_idx
      ON mesh_trips(driver_id, status, created_at DESC);
    CREATE TABLE IF NOT EXISTS mesh_trip_messages (
      id BIGSERIAL PRIMARY KEY,
      trip_id BIGINT NOT NULL REFERENCES mesh_trips(id) ON DELETE CASCADE,
      sender_id BIGINT NOT NULL REFERENCES mesh_accounts(id) ON DELETE CASCADE,
      message TEXT NOT NULL CHECK (char_length(message) BETWEEN 1 AND 1000),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '24 hours')
    );
    ALTER TABLE mesh_trip_messages ALTER COLUMN expires_at SET DEFAULT (NOW() + INTERVAL '10 years');
    CREATE INDEX IF NOT EXISTS mesh_trip_messages_expiry_idx
      ON mesh_trip_messages(trip_id, expires_at, created_at);

    CREATE TABLE IF NOT EXISTS mesh_settings (
      setting_key VARCHAR(100) PRIMARY KEY,
      setting_value TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    -- Existing rows predate activity tracking; migrate their baseline exactly once.
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM mesh_settings WHERE setting_key = 'account_activity_tracking_migrated') THEN
        UPDATE mesh_accounts SET last_activity_at = created_at;

        INSERT INTO mesh_settings(setting_key, setting_value)
          VALUES ('account_activity_tracking_migrated', 'true') ON CONFLICT (setting_key) DO NOTHING;
      END IF;
    END $$;
    CREATE TABLE IF NOT EXISTS mesh_audit_logs (
      id BIGSERIAL PRIMARY KEY,
      actor_id BIGINT,
      action VARCHAR(100) NOT NULL,
      target_id BIGINT,
      details JSONB NOT NULL DEFAULT '{}',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS mesh_admin_auth (
      id SMALLINT PRIMARY KEY CHECK (id = 1),
      username VARCHAR(100) NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      recovery_hash TEXT,
      lock_method VARCHAR(20) NOT NULL DEFAULT 'password',
      lock_secret_hash TEXT,
      token_version INTEGER NOT NULL DEFAULT 1,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS mesh_admin_users (
      id BIGSERIAL PRIMARY KEY,
      username VARCHAR(100) NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      permissions TEXT[] NOT NULL DEFAULT '{}',
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      token_version INTEGER NOT NULL DEFAULT 1,
      created_by BIGINT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    -- Keep delegated-admin audit IDs distinct from the legacy owner actor ID (1).
    SELECT setval(pg_get_serial_sequence('mesh_admin_users','id'),
      GREATEST(COALESCE((SELECT MAX(id) FROM mesh_admin_users), 0), 999999), TRUE);

    ALTER TABLE mesh_admin_auth
      ADD COLUMN IF NOT EXISTS lock_method VARCHAR(20) NOT NULL DEFAULT 'password';

    ALTER TABLE mesh_admin_auth
      ADD COLUMN IF NOT EXISTS lock_secret_hash TEXT;

    INSERT INTO mesh_settings(setting_key, setting_value)
    VALUES ('base_fare','1000'), ('per_km_rate','300'),
      ('passenger_approval_mode','manual'), ('driver_approval_mode','manual'),
      ('whatsapp_otp_enabled','false'), ('whatsapp_otp_template',''), ('whatsapp_otp_language','ar')
    ON CONFLICT (setting_key) DO NOTHING;
    CREATE TABLE IF NOT EXISTS mesh_pretrip_chats (
      id BIGSERIAL PRIMARY KEY,
      passenger_id BIGINT NOT NULL REFERENCES mesh_accounts(id) ON DELETE CASCADE,
      driver_id BIGINT NOT NULL REFERENCES mesh_accounts(id) ON DELETE CASCADE,
      pickup_address TEXT NOT NULL,
      dropoff_address TEXT NOT NULL,
      pickup_lat DOUBLE PRECISION NOT NULL,
      pickup_lng DOUBLE PRECISION NOT NULL,
      dropoff_lat DOUBLE PRECISION,
      dropoff_lng DOUBLE PRECISION,
      status VARCHAR(20) NOT NULL DEFAULT 'open'
        CHECK (status IN ('open','agreed','converted','cancelled','expired')),
      agreed_fare NUMERIC(12,2),
      agreed_by_driver_at TIMESTAMPTZ,
      converted_trip_id BIGINT REFERENCES mesh_trips(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '30 minutes'),
      CHECK (agreed_fare IS NULL OR agreed_fare > 0)
    );
    CREATE INDEX IF NOT EXISTS mesh_pretrip_passenger_idx
      ON mesh_pretrip_chats(passenger_id,status,updated_at DESC);
    CREATE INDEX IF NOT EXISTS mesh_pretrip_driver_idx
      ON mesh_pretrip_chats(driver_id,status,updated_at DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS mesh_pretrip_one_open_per_passenger
      ON mesh_pretrip_chats(passenger_id) WHERE status IN ('open','agreed');
    CREATE UNIQUE INDEX IF NOT EXISTS mesh_pretrip_one_open_per_driver
      ON mesh_pretrip_chats(driver_id) WHERE status IN ('open','agreed');
    CREATE TABLE IF NOT EXISTS mesh_identity_documents (
      id BIGSERIAL PRIMARY KEY,
      account_id BIGINT NOT NULL REFERENCES mesh_accounts(id) ON DELETE CASCADE,
      document_type VARCHAR(40) NOT NULL CHECK (document_type IN ('national_id_front','national_id_back','vehicle_documents','driver_selfie','vehicle_photo')),
      object_key TEXT NOT NULL UNIQUE,
      file_name VARCHAR(160) NOT NULL,
      content_type VARCHAR(40) NOT NULL CHECK (content_type IN ('image/jpeg','image/png','image/webp')),
      size_bytes BIGINT NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 3145728),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS mesh_identity_documents_account_idx ON mesh_identity_documents(account_id, document_type, created_at);
    CREATE TABLE IF NOT EXISTS mesh_r2_deletion_queue (
      id BIGSERIAL PRIMARY KEY,
      object_key TEXT NOT NULL UNIQUE,
      attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS mesh_r2_deletion_queue_due_idx
      ON mesh_r2_deletion_queue(next_attempt_at, id);

    CREATE TABLE IF NOT EXISTS mesh_pretrip_chat_messages (
      id BIGSERIAL PRIMARY KEY,
      chat_id BIGINT NOT NULL REFERENCES mesh_pretrip_chats(id) ON DELETE CASCADE,
      sender_id BIGINT NOT NULL REFERENCES mesh_accounts(id) ON DELETE CASCADE,
      message TEXT NOT NULL CHECK (char_length(message) BETWEEN 1 AND 1000),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS mesh_pretrip_messages_chat_idx
      ON mesh_pretrip_chat_messages(chat_id,created_at,id);
    CREATE TABLE IF NOT EXISTS mesh_pretrip_call_signals (
      id BIGSERIAL PRIMARY KEY,
      chat_id BIGINT NOT NULL REFERENCES mesh_pretrip_chats(id) ON DELETE CASCADE,
      sender_id BIGINT NOT NULL REFERENCES mesh_accounts(id) ON DELETE CASCADE,
      payload JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS mesh_pretrip_call_signals_chat_idx
      ON mesh_pretrip_call_signals(chat_id,id);
    CREATE INDEX IF NOT EXISTS mesh_pretrip_call_signals_expiry_idx
      ON mesh_pretrip_call_signals(created_at);

    -- Default-deny protection for every current public table and sequence.
    -- Catalog-driven enumeration also covers objects created outside this initDb
    -- block; the next startup applies the same protection to newly added objects.
    DO $mesh_public_rls$
    DECLARE
      item RECORD;
      target_role TEXT;
      default_item RECORD;
      object_kind TEXT;
      schema_clause TEXT;
    BEGIN
      -- Enable RLS on all ordinary and partitioned tables in public.
      FOR item IN
        SELECT n.nspname AS schema_name, c.relname AS object_name
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relkind IN ('r', 'p')
        ORDER BY c.relname
      LOOP
        EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', item.schema_name, item.object_name);
        FOREACH target_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
          IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = target_role) THEN
            EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE %I.%I FROM %I',
              item.schema_name, item.object_name, target_role);
          END IF;
        END LOOP;
      END LOOP;

      -- Sequences need a separate privilege revocation; they are not tables.
      FOR item IN
        SELECT n.nspname AS schema_name, c.relname AS object_name
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'S'
        ORDER BY c.relname
      LOOP
        FOREACH target_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
          IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = target_role) THEN
            EXECUTE format('REVOKE ALL PRIVILEGES ON SEQUENCE %I.%I FROM %I',
              item.schema_name, item.object_name, target_role);
          END IF;
        END LOOP;
      END LOOP;

      -- Remove existing global and public-schema default grants for these roles.
      -- Do not touch owner, service_role, or any other grantee's privileges.
      FOR default_item IN
        SELECT DISTINCT d.defaclrole, owner_role.rolname AS owner_name,
               d.defaclnamespace, d.defaclobjtype,
               grantee_role.rolname AS grantee_name
        FROM pg_default_acl d
        JOIN pg_roles owner_role ON owner_role.oid = d.defaclrole
        CROSS JOIN LATERAL aclexplode(d.defaclacl) acl
        JOIN pg_roles grantee_role ON grantee_role.oid = acl.grantee
        WHERE grantee_role.rolname IN ('anon', 'authenticated')
          AND d.defaclobjtype IN ('r', 'S')
          AND (d.defaclnamespace = 0 OR d.defaclnamespace = 'public'::regnamespace)
      LOOP
        object_kind := CASE default_item.defaclobjtype
          WHEN 'r' THEN 'TABLES'
          WHEN 'S' THEN 'SEQUENCES'
        END;
        schema_clause := CASE
          WHEN default_item.defaclnamespace = 0 THEN ''
          ELSE ' IN SCHEMA public'
        END;

        IF pg_has_role(current_user, default_item.defaclrole, 'MEMBER')
           OR current_user = default_item.owner_name THEN
          EXECUTE format(
            'ALTER DEFAULT PRIVILEGES FOR ROLE %I%s REVOKE ALL ON %s FROM %I',
            default_item.owner_name, schema_clause, object_kind, default_item.grantee_name
          );
        ELSE
          RAISE WARNING
            'Skipping default privileges revoke: connected role % is not a member of owner role %, object type %, grantee %',
            current_user, default_item.owner_name, object_kind, default_item.grantee_name;
        END IF;
      END LOOP;
    END
    $mesh_public_rls$;
  `);

  // Migration: preserve the existing Render admin login once, then use database credentials.
  const existing = await pool.query('SELECT id FROM mesh_admin_auth WHERE id = 1');
  if (!existing.rowCount && process.env.ADMIN_USERNAME && process.env.ADMIN_PASSWORD_HASH) {
    await pool.query(
      `INSERT INTO mesh_admin_auth(id, username, password_hash)
       VALUES (1, $1, $2) ON CONFLICT (id) DO NOTHING`,
      [clean(process.env.ADMIN_USERNAME, 100), process.env.ADMIN_PASSWORD_HASH]
    );
    console.log('Legacy admin credentials migrated into database.');
  }
}

/* Health */
app.get('/api/health', asyncHandler(async (req, res) => {
  await pool.query('SELECT 1');
  res.json({ ok: true, service: 'Meshwari API', database: 'connected', identityStorageReady: identityStorage.configured });
}));

/* Administrator-triggered private R2 write/read/delete diagnostic using synthetic data only. */
app.post('/api/admin/security/r2-self-test', auth, role('admin'), asyncHandler(async (req,res)=>{
  if(!identityStorage.configured)return res.status(503).json({ok:false,error:'تخزين الهوية غير مهيأ'});
  const result=await identityStorage.selfTest();
  try{await audit(adminActorId(req),'r2_private_storage_self_test',null,{ok:result.ok,writeRead:result.writeRead,cleanup:result.cleanup,failure:result.failure});}
  catch(error){console.error('R2 self-test audit failed:',error.message);}
  return res.status(result.ok?200:502).json(result.ok
    ? {ok:true,writeRead:true,cleanup:'deleted'}
    : {ok:false,writeRead:result.writeRead,cleanup:result.cleanup,failedAt:result.failure});
}));

/* Registration */
app.post('/api/register', registrationLimiter, asyncHandler(async (req, res) => {
  const requestedRole = req.body?.role;
  const nationalId = clean(req.body?.nationalId, 30);
  const fullName = clean(req.body?.fullName, 150);
  const phone = clean(req.body?.phone, 40);
  const nickname = clean(req.body?.nickname, 100) || null;
  const province = clean(req.body?.province, 100);
  if (!['passenger', 'driver'].includes(requestedRole) || !validNationalId(nationalId) || !fullName || !phone) {
    return res.status(400).json({ error: 'تحقق من نوع الحساب والاسم ورقم البطاقة والجوال' });
  }
  if (!YEMEN_GOVERNORATES.has(province)) return res.status(400).json({ error: 'اختر محافظة صحيحة من محافظات اليمن' });
  let identityDocuments;
  try { identityDocuments = identityStorage.prepare(req.body?.documents, requestedRole); }
  catch (error) { return res.status(400).json({ error: error.message }); }
  if (!identityStorage.configured) return res.status(503).json({ error: 'تخزين مستندات الهوية غير مفعّل. لم يتم إنشاء الحساب حتى لا تضيع مستنداتك.' });

  const client = await pool.connect();
  const uploadedIdentityKeys = [];
  let commitAttempted = false;
  try {
    await client.query('BEGIN');
    const policies = await getApprovalPolicies(client);
    const selectedMode = policies[requestedRole];
    const accountStatus = 'pending';
    const verificationStatus = 'awaiting_documents';

    const old = await client.query(
      `SELECT id, role, status FROM mesh_accounts WHERE national_id = $1 FOR UPDATE`,
      [nationalId]
    );
    if (old.rowCount) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        error: old.rows[0].role === requestedRole
          ? 'الحساب مسجل مسبقاً'
          : 'رقم البطاقة مرتبط بنوع حساب آخر ولا يمكن تغيير دوره'
      });
    }

    let carValues = [];
    if (requestedRole === 'driver') {
      const car = req.body?.car || {};
      carValues = [
        clean(car.type, 120), clean(car.model, 120), clean(car.color, 120),
        clean(car.plateNumber, 120), clean(car.registrationNumber, 120)
      ];
      if (carValues.some(value => !value)) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'أكمل بيانات السيارة والملكية واللوحة' });
      }
    }

    const inserted = await client.query(
      `INSERT INTO mesh_accounts
       (national_id, full_name, nickname, province, phone, role, status, approval_mode, verification_status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [nationalId, fullName, nickname, province, phone, requestedRole, accountStatus, selectedMode, verificationStatus]
    );
    const id = inserted.rows[0].id;

    if (requestedRole === 'passenger') {
      await client.query('INSERT INTO mesh_passenger_profiles(account_id) VALUES ($1)', [id]);
    } else {
      await client.query(
        `INSERT INTO mesh_driver_profiles
         (account_id, car_type, car_model, car_color, plate_number, registration_number)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [id, ...carValues]
      );
    }
    for (const doc of identityDocuments) {
      const objectKey = await identityStorage.put(id, doc);
      uploadedIdentityKeys.push(objectKey);
      await client.query(
        `INSERT INTO mesh_identity_documents(account_id,document_type,object_key,file_name,content_type,size_bytes)
         VALUES($1,$2,$3,$4,$5,$6)`,
        [id, doc.type, objectKey, doc.fileName, doc.contentType, doc.body.length]
      );
    }
    await client.query(`UPDATE mesh_accounts SET verification_status='documents_submitted' WHERE id=$1`, [id]);
    commitAttempted = true;
    await client.query('COMMIT');
    try {
      await audit(null, `${requestedRole}_registration`, id, { approvalMode: selectedMode, verificationStatus: 'documents_submitted', documentCount: identityDocuments.length });
    } catch (auditError) {
      console.error('Registration audit write failed after successful commit:', auditError.message);
    }

    return res.status(201).json({
      ok: true, status: accountStatus, approvalMode: selectedMode, verificationStatus: 'documents_submitted',
      message: selectedMode === 'automatic'
        ? 'تم استلام طلبك. خيار الاعتماد التلقائي محدد، لكن يلزم استكمال التحقق الآلي من الوثائق قبل التفعيل.'
        : 'تم استلام طلبك وهو بانتظار مراجعة واعتماد الإدارة'
    });
  } catch (error) {
    if (!commitAttempted) {
      let rollbackConfirmed = false;
      try {
        await client.query('ROLLBACK');
        rollbackConfirmed = true;
      } catch (rollbackError) {
        console.error('Registration rollback outcome uncertain; uploaded identity objects retained:', rollbackError.message);
      }
      if (rollbackConfirmed) {
        await Promise.allSettled(uploadedIdentityKeys.map(identityStorage.remove));
      }
    } else {
      // COMMIT may have reached PostgreSQL even if the client received an error.
      // Never delete objects after a commit attempt: metadata may already reference them.
      console.error('Registration commit outcome uncertain; identity objects retained for reconciliation:', error.message);
    }
    if (error.code === '23505') return res.status(409).json({ error: 'الحساب مسجل مسبقاً' });
    throw error;
  } finally {
    client.release();
  }
}));

/* Login code request */
app.post('/api/auth/request-code', authAttemptLimiter, asyncHandler(async (req, res) => {
  const nationalId = clean(req.body?.nationalId, 30);
  if (!validNationalId(nationalId)) return res.status(400).json({ error: 'رقم البطاقة غير صحيح' });

  const result = await pool.query(
    `SELECT id, role, status, lifecycle_state FROM mesh_accounts WHERE national_id = $1`, [nationalId]
  );
  if (!result.rowCount) return res.status(404).json({ error: 'الحساب غير موجود' });
  const account = result.rows[0];
  if (account.lifecycle_state !== 'open') {
    return res.status(403).json({ error: 'الحساب مغلق أو موقوف ولا يمكن طلب رمز دخول' });
  }
  if (['blocked', 'rejected'].includes(account.status)) {
    return res.status(403).json({ error: 'الحساب موقوف أو مرفوض' });
  }
  if (account.status !== 'active') {
    return res.status(403).json({ error: 'الحساب بانتظار اعتماد الإدارة أو اكتمال التحقق' });
  }
  res.json({ ok: true, message: 'تم تسجيل طلبك. اطلب رمز الدخول من الإدارة' });
}));

/* Verify one-time login code */
app.post('/api/auth/verify-code', authAttemptLimiter, asyncHandler(async (req, res) => {
  const nationalId = clean(req.body?.nationalId, 30);
  const code = clean(req.body?.code, 6);
  if (!validNationalId(nationalId) || !/^\d{6}$/.test(code)) {
    return res.status(400).json({ error: 'بيانات التحقق غير صحيحة' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const accountResult = await client.query(
      `SELECT * FROM mesh_accounts WHERE national_id = $1 FOR UPDATE`, [nationalId]
    );
    if (!accountResult.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'الحساب غير موجود' });
    }
    const account = accountResult.rows[0];
    if (account.lifecycle_state !== 'open') {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'الحساب مغلق أو موقوف ولا يمكن تسجيل الدخول' });
    }
    if (account.status !== 'active') {
      await client.query('ROLLBACK');
      return res.status(403).json({
        error: account.status === 'pending'
          ? 'الحساب بانتظار اعتماد الإدارة أو اكتمال التحقق'
          : 'الحساب غير مسموح له بالدخول'
      });
    }
    const otpResult = await client.query(
      `SELECT * FROM mesh_otp_requests
       WHERE account_id = $1 AND used_at IS NULL
       ORDER BY created_at DESC LIMIT 1 FOR UPDATE`, [account.id]
    );
    if (!otpResult.rowCount) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'لا يوجد رمز صالح' });
    }
    const otp = otpResult.rows[0];
    if (new Date(otp.expires_at) < new Date() || otp.attempts >= 5) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'انتهت صلاحية الرمز' });
    }
    const validCode = await bcrypt.compare(code, otp.otp_hash);
    if (!validCode) {
      await client.query('UPDATE mesh_otp_requests SET attempts = attempts + 1 WHERE id = $1', [otp.id]);
      await client.query('COMMIT');
      return res.status(400).json({ error: 'الرمز غير صحيح' });
    }
    await client.query('UPDATE mesh_otp_requests SET used_at = NOW() WHERE id = $1', [otp.id]);
    await client.query('UPDATE mesh_accounts SET last_activity_at = NOW() WHERE id = $1', [account.id]);
    await client.query('COMMIT');
    await audit(account.id, 'login', account.id);
    res.json({
      ok: true,
      token: signToken(account.id, account.role),
      account: {
        id: account.id, fullName: account.full_name, full_name: account.full_name,
        nickname: account.nickname, province: account.province,
        nationalId: account.national_id, phone: account.phone, role: account.role, status: account.status
      }
    });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}));

/* Current account */
app.get('/api/me', auth, asyncHandler(async (req, res) => {
  if (!['passenger', 'driver'].includes(req.user.role)) {
    return res.status(403).json({ error: 'غير مسموح' });
  }
  const result = await pool.query(
    `SELECT a.id, a.national_id, a.full_name, a.nickname, a.province, a.phone, a.role, a.status,
       a.approval_mode, a.verification_status, p.customer_debt, p.is_blocked,
       d.car_type, d.car_model, d.car_color, d.plate_number, d.registration_number,
       d.vehicle_image_url, d.wallet_balance, d.withdrawable_balance, d.is_off_duty,
       (SELECT COUNT(*) FROM mesh_driver_vehicles v WHERE v.driver_id = a.id) AS vehicle_count,
       (SELECT v.status FROM mesh_driver_vehicles v WHERE v.driver_id = a.id AND v.status = 'pending' ORDER BY v.submitted_at DESC LIMIT 1) AS pending_vehicle_status
     FROM mesh_accounts a
     LEFT JOIN mesh_passenger_profiles p ON p.account_id = a.id
     LEFT JOIN mesh_driver_profiles d ON d.account_id = a.id
     WHERE a.id = $1`, [req.user.sub]
  );
  if (!result.rowCount || result.rows[0].role !== req.user.role || result.rows[0].status !== 'active') {
    return res.status(403).json({ error: 'الحساب غير نشط أو الدور غير مطابق' });
  }
  const account = result.rows[0];
  account.fullName = account.full_name;
  account.nationalId = account.national_id;
  if (account.role === 'driver') {
    account.car_plate = account.plate_number;
    account.is_on_duty = !account.is_off_duty;
    account.isOnDuty = !account.is_off_duty;
    account.walletBalance = account.wallet_balance;
  }
  res.json({ account });
}));

/* Passenger and driver may update their public profile fields. */
app.patch('/api/me', auth, role('passenger','driver'), asyncHandler(async (req,res) => {
  const fullName = clean(req.body?.fullName ?? req.body?.full_name, 150);
  const nickname = clean(req.body?.nickname, 100) || null;
  const province = clean(req.body?.province, 100);
  if (!fullName) return res.status(400).json({ error: 'الاسم الكامل مطلوب' });
  if (!YEMEN_GOVERNORATES.has(province)) return res.status(400).json({ error: 'اختر محافظة صحيحة من محافظات اليمن' });
  const updated = await pool.query(
    `UPDATE mesh_accounts
     SET full_name=$1, nickname=$2, province=$3, updated_at=NOW()
     WHERE id=$4 AND role=$5 AND lifecycle_state='open' AND status='active'
     RETURNING id, full_name, nickname, province, phone, role, status`,
    [fullName, nickname, province, req.user.sub, req.user.role]
  );
  if (!updated.rowCount) return res.status(404).json({ error: 'الحساب غير موجود أو غير نشط' });
  const row = updated.rows[0];
  res.json({ ok:true, account:{...row, fullName:row.full_name} });
}));

/* Public application settings: expose only values intended for every visitor. */
app.get('/api/settings', asyncHandler(async (req, res) => {
  const result = await pool.query(
    `SELECT setting_key, setting_value FROM mesh_settings
     WHERE setting_key IN ('base_fare', 'per_km_rate')`
  );
  const settings = {};
  for (const row of result.rows) {
    const value = Number(row.setting_value);
    if (Number.isFinite(value) && value >= 0) settings[row.setting_key] = value;
  }
  res.json({ settings });
}));

/* Driver location: stored only while the driver is actively available. */
app.put('/api/driver/location', auth, role('driver'), asyncHandler(async (req, res) => {
  const lat = Number(req.body?.latitude), lng = Number(req.body?.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return res.status(400).json({ error: 'إحداثيات الموقع غير صحيحة' });
  }
  const result = await pool.query(
    `UPDATE mesh_driver_profiles d SET latitude=$1, longitude=$2, location_updated_at=NOW()
     FROM mesh_accounts a WHERE d.account_id=$3 AND a.id=d.account_id AND a.role='driver'
       AND a.status='active' AND a.lifecycle_state='open' AND d.is_off_duty=FALSE
     RETURNING d.location_updated_at`, [lat, lng, req.user.sub]
  );
  if (!result.rowCount) return res.status(409).json({ error: 'فعّل استقبال الرحلات أولاً حتى تتم مشاركة موقعك' });
  const activeTrip=await pool.query(
    `SELECT id,passenger_id FROM mesh_trips WHERE driver_id=$1 AND status='accepted' ORDER BY updated_at DESC LIMIT 1`,
    [req.user.sub]);
  if(activeTrip.rowCount) await pool.query(
    `INSERT INTO mesh_notifications(account_id,notification_type,title,body,payload,idempotency_key)
     VALUES($1,'driver_moving','السائق في الطريق','بدأ السائق التحرك باتجاه موقع الالتقاء',$2::jsonb,$3)
     ON CONFLICT(idempotency_key) DO NOTHING`,
    [activeTrip.rows[0].passenger_id,JSON.stringify({trip_id:activeTrip.rows[0].id}),`trip:${activeTrip.rows[0].id}:driver-moving`]);
  res.json({ ok: true, updatedAt: result.rows[0].location_updated_at });
}));

/* Passenger-visible aggregate only: counts of currently registered, active driver vehicle types. */
app.get('/api/passenger/vehicle-types', auth, role('passenger'), asyncHandler(async (req,res)=>{
 const result=await pool.query(`
  SELECT COALESCE(v.car_type,d.car_type) AS car_type, COUNT(*)::int AS count
  FROM mesh_driver_profiles d
  JOIN mesh_accounts a ON a.id=d.account_id
  LEFT JOIN LATERAL (
   SELECT car_type FROM mesh_driver_vehicles
   WHERE driver_id=d.account_id AND status='approved' AND is_current=TRUE
   ORDER BY submitted_at DESC LIMIT 1
  ) v ON TRUE
  WHERE a.role='driver' AND a.status='active' AND a.lifecycle_state='open'
    AND a.province = (SELECT p.province FROM mesh_accounts p WHERE p.id=$1 AND p.role='passenger')
  GROUP BY COALESCE(v.car_type,d.car_type)
 `,[req.user.sub]);
 res.set('Cache-Control','no-store');
 res.json({vehicleTypes:result.rows});
}));

/* Passenger sees only approved, available drivers with fresh shared locations. */
app.get('/api/drivers/nearby', auth, role('passenger'), asyncHandler(async (req, res) => {
  const lat=Number(req.query.lat), lng=Number(req.query.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat)>90 || Math.abs(lng)>180) {
    return res.status(400).json({ error: 'حدد موقعك على الخريطة أولاً' });
  }
  const result = await pool.query(
    `SELECT a.id, split_part(trim(a.full_name),' ',1) || CASE WHEN array_length(string_to_array(trim(a.full_name),' '),1)>1 THEN ' ' || split_part(trim(a.full_name),' ',2) ELSE '' END AS display_name, COALESCE(v.car_type,d.car_type) AS car_type, d.car_model, d.car_color,
       COALESCE((SELECT ROUND(AVG(r.stars)::numeric,2) FROM mesh_trip_ratings r WHERE r.reviewee_id=a.id),0) AS average_rating,
       (SELECT COUNT(*)::int FROM mesh_trip_ratings r WHERE r.reviewee_id=a.id) AS rating_count,
       (SELECT COUNT(*)::int FROM mesh_trips t WHERE t.driver_id=a.id AND t.status='completed') AS completed_trips,
       d.latitude, d.longitude,
       (6371 * acos(LEAST(1, GREATEST(-1,
         sin(radians($1))*sin(radians(d.latitude)) + cos(radians($1))*cos(radians(d.latitude))*cos(radians(d.longitude-$2))
       )))) AS distance_km
     FROM mesh_accounts a JOIN mesh_driver_profiles d ON d.account_id=a.id
     LEFT JOIN LATERAL (SELECT car_type FROM mesh_driver_vehicles WHERE driver_id=a.id AND status='approved' AND is_current=TRUE ORDER BY submitted_at DESC LIMIT 1) v ON TRUE
     WHERE a.role='driver' AND a.status='active' AND a.lifecycle_state='open'
       AND d.is_off_duty=FALSE AND d.latitude IS NOT NULL AND d.longitude IS NOT NULL
       AND d.location_updated_at > NOW() - INTERVAL '3 minutes'
       AND a.province IS NOT NULL
       AND a.province = (SELECT p.province FROM mesh_accounts p WHERE p.id=$3 AND p.role='passenger')
       AND ($4::text IS NULL OR
         ($4='taxi' AND (COALESCE(v.car_type,d.car_type,'') ILIKE '%تاكسي%' OR COALESCE(v.car_type,d.car_type,'') ILIKE '%taxi%')) OR
         ($4='foxy' AND (COALESCE(v.car_type,d.car_type,'') ILIKE '%فوكسي%' OR COALESCE(v.car_type,d.car_type,'') ILIKE '%foxy%')) OR
         ($4='bus25' AND (COALESCE(v.car_type,d.car_type,'') ILIKE '%باص%' OR COALESCE(v.car_type,d.car_type,'') ILIKE '%حافلة%' OR COALESCE(d.car_type,'') ILIKE '%25%')))
       AND NOT EXISTS (SELECT 1 FROM mesh_trips t WHERE t.driver_id=a.id
         AND t.status IN ('requested','accepted','arrived','in_progress'))
     ORDER BY distance_km ASC LIMIT 30`, [lat,lng,req.user.sub,clean(req.query.vehicleType,20)||null]
  );
  res.json({ drivers: result.rows.map(d=>({...d,distance_km:Number(d.distance_km)})) });
}));

/* Pre-trip negotiation: passenger and driver communicate before a trip exists. */
app.post('/api/pretrip-chats', auth, role('passenger'), asyncHandler(async (req,res) => {
  const driverId=Number(req.body?.driverId);
  const pickupAddress=clean(req.body?.pickupAddress || 'موقعي الحالي',500);
  const destination=clean(req.body?.destination,500);
  const pickupLat=Number(req.body?.pickupLat), pickupLng=Number(req.body?.pickupLng);
  const destinationLat=req.body?.destinationLat == null ? null : Number(req.body.destinationLat);
  const destinationLng=req.body?.destinationLng == null ? null : Number(req.body.destinationLng);
  if(!Number.isSafeInteger(driverId)||!destination||
    !Number.isFinite(pickupLat)||!Number.isFinite(pickupLng)||
    Math.abs(pickupLat)>90||Math.abs(pickupLng)>180||
    ((destinationLat===null)!==(destinationLng===null))||
    (destinationLat!==null&&(!Number.isFinite(destinationLat)||!Number.isFinite(destinationLng)||Math.abs(destinationLat)>90||Math.abs(destinationLng)>180))){
    return res.status(400).json({error:'تحقق من السائق وموقع الانطلاق والوجهة'});
  }
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1::bigint)',[req.user.sub]);
    const active=await client.query("SELECT id FROM mesh_trips WHERE passenger_id=$1 AND status IN ('requested','accepted','arrived','in_progress') LIMIT 1",[req.user.sub]);
    if(active.rowCount){await client.query('ROLLBACK');return res.status(409).json({error:'لديك رحلة قائمة بالفعل'});}
    await client.query("UPDATE mesh_pretrip_chats SET status='expired',updated_at=NOW() WHERE status IN ('open','agreed') AND expires_at<=NOW() AND (passenger_id=$1 OR driver_id=$2)",[req.user.sub,driverId]);
    const driver=await client.query(
      `SELECT a.id FROM mesh_accounts a JOIN mesh_driver_profiles d ON d.account_id=a.id
       JOIN mesh_accounts p ON p.id=$2 AND p.role='passenger'
       WHERE a.id=$1 AND a.role='driver' AND a.status='active' AND a.lifecycle_state='open'
       AND a.province IS NOT NULL AND a.province=p.province
       AND d.is_off_duty=FALSE AND d.latitude IS NOT NULL AND d.longitude IS NOT NULL
       AND d.location_updated_at>NOW()-INTERVAL '3 minutes'
       AND NOT EXISTS(SELECT 1 FROM mesh_trips t WHERE t.driver_id=a.id AND t.status IN ('requested','accepted','arrived','in_progress'))
       FOR UPDATE OF d`,[driverId,req.user.sub]);
    if(!driver.rowCount){await client.query('ROLLBACK');return res.status(409).json({error:'السائق لم يعد متاحاً'});}
    const created=await client.query(
      `INSERT INTO mesh_pretrip_chats(passenger_id,driver_id,pickup_address,dropoff_address,pickup_lat,pickup_lng,dropoff_lat,dropoff_lng)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id,status,expires_at`,
      [req.user.sub,driverId,pickupAddress,destination,pickupLat,pickupLng,destinationLat,destinationLng]);
    await client.query('COMMIT');
    res.status(201).json({ok:true,chat:created.rows[0]});
  }catch(error){
    await client.query('ROLLBACK');
    if(error.code==='23505')return res.status(409).json({error:'لديك أو لدى السائق محادثة تفاوض نشطة أخرى'});
    throw error;
  }finally{client.release();}
}));

app.get('/api/pretrip-chats',auth,role('passenger','driver'),asyncHandler(async(req,res)=>{
  await pool.query("UPDATE mesh_pretrip_chats SET status='expired',updated_at=NOW() WHERE status IN ('open','agreed') AND expires_at<=NOW() AND (passenger_id=$1 OR driver_id=$1)",[req.user.sub]);
  const result=await pool.query(
    `SELECT c.id,c.passenger_id,c.driver_id,c.status,c.pickup_address,c.dropoff_address,
      c.pickup_lat,c.pickup_lng,c.dropoff_lat,c.dropoff_lng,c.agreed_fare,c.created_at,c.expires_at,
      CASE WHEN $2='passenger' THEN split_part(trim(a.full_name),' ',1) || CASE WHEN array_length(string_to_array(trim(a.full_name),' '),1)>1 THEN ' ' || split_part(trim(a.full_name),' ',2) ELSE '' END ELSE COALESCE(NULLIF(a.nickname,''),split_part(trim(a.full_name),' ',1)) END AS other_name
     FROM mesh_pretrip_chats c JOIN mesh_accounts a
       ON a.id=CASE WHEN $2='passenger' THEN c.driver_id ELSE c.passenger_id END
     JOIN mesh_accounts p ON p.id=c.passenger_id
     JOIN mesh_accounts d ON d.id=c.driver_id AND d.province=p.province
     WHERE (c.passenger_id=$1 OR c.driver_id=$1) AND c.status IN ('open','agreed')
     ORDER BY c.updated_at DESC LIMIT 20`,[req.user.sub,req.user.role]);
  res.json({chats:result.rows});
}));

app.get('/api/pretrip-chats/:id',auth,role('passenger','driver'),asyncHandler(async(req,res)=>{
  const id=Number(req.params.id);
  if(!Number.isSafeInteger(id))return res.status(400).json({error:'رقم المحادثة غير صحيح'});
  await pool.query("UPDATE mesh_pretrip_chats SET status='expired',updated_at=NOW() WHERE id=$1 AND status IN ('open','agreed') AND expires_at<=NOW()",[id]);
  const chat=await pool.query(
    `SELECT c.*,CASE WHEN $2='passenger' THEN split_part(trim(a.full_name),' ',1) || CASE WHEN array_length(string_to_array(trim(a.full_name),' '),1)>1 THEN ' ' || split_part(trim(a.full_name),' ',2) ELSE '' END ELSE COALESCE(NULLIF(a.nickname,''),split_part(trim(a.full_name),' ',1)) END AS other_name,
       COALESCE((SELECT setting_value::numeric FROM mesh_settings WHERE setting_key='fixed_commission_amount'),0) AS commission_amount,
       GREATEST(0,COALESCE(c.agreed_fare,0)-COALESCE((SELECT setting_value::numeric FROM mesh_settings WHERE setting_key='fixed_commission_amount'),0)) AS driver_net_amount
     FROM mesh_pretrip_chats c JOIN mesh_accounts a
       ON a.id=CASE WHEN $2='passenger' THEN c.driver_id ELSE c.passenger_id END
     JOIN mesh_accounts p ON p.id=c.passenger_id
     JOIN mesh_accounts d ON d.id=c.driver_id AND d.province=p.province
     WHERE c.id=$1 AND (c.passenger_id=$3 OR c.driver_id=$3)`,[id,req.user.role,req.user.sub]);
  if(!chat.rowCount)return res.status(404).json({error:'المحادثة غير موجودة'});
  const messages=await pool.query(
    'SELECT id,sender_id,message,created_at FROM mesh_pretrip_chat_messages WHERE chat_id=$1 ORDER BY created_at,id LIMIT 200',[id]);
  res.json({chat:chat.rows[0],messages:messages.rows});
}));

app.post('/api/pretrip-chats/:id/messages',auth,role('passenger','driver'),asyncHandler(async(req,res)=>{
  const id=Number(req.params.id),message=clean(req.body?.message,1000);
  if(!Number.isSafeInteger(id)||!message)return res.status(400).json({error:'اكتب رسالة صحيحة'});
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    const chat=await client.query(
      `SELECT c.id,c.passenger_id,c.driver_id FROM mesh_pretrip_chats c
       JOIN mesh_accounts p ON p.id=c.passenger_id
       JOIN mesh_accounts d ON d.id=c.driver_id AND d.province=p.province
       WHERE c.id=$1 AND (c.passenger_id=$2 OR c.driver_id=$2)
         AND c.status IN ('open','agreed') AND c.expires_at>NOW() FOR UPDATE OF c`,
      [id,req.user.sub]);
    if(!chat.rowCount){await client.query('ROLLBACK');return res.status(409).json({error:'انتهت المحادثة أو لم تعد متاحة'});}
    const count=await client.query("SELECT COUNT(*) FROM mesh_pretrip_chat_messages WHERE chat_id=$1 AND sender_id=$2 AND created_at>NOW()-INTERVAL '1 minute'",[id,req.user.sub]);
    if(Number(count.rows[0].count)>=12){await client.query('ROLLBACK');return res.status(429).json({error:'أرسلت رسائل كثيرة. انتظر قليلاً.'});}
    const inserted=await client.query(
      'INSERT INTO mesh_pretrip_chat_messages(chat_id,sender_id,message) VALUES($1,$2,$3) RETURNING id,sender_id,message,created_at',
      [id,req.user.sub,message]);
    await client.query("UPDATE mesh_pretrip_chats SET updated_at=NOW(),expires_at=NOW()+INTERVAL '30 minutes' WHERE id=$1",[id]);
    const recipientId=Number(chat.rows[0].passenger_id)===Number(req.user.sub)?chat.rows[0].driver_id:chat.rows[0].passenger_id;
    await client.query(
      `INSERT INTO mesh_notifications(account_id,notification_type,title,body,payload,idempotency_key)
       VALUES($1,'negotiation_message','رسالة تفاوض جديدة','وصلتك رسالة جديدة في محادثة التفاوض',$2::jsonb,$3)
       ON CONFLICT(idempotency_key) DO NOTHING`,
      [recipientId,JSON.stringify({chat_id:id,message_id:inserted.rows[0].id}),`pretrip-message:${inserted.rows[0].id}:recipient:${recipientId}`]);
    await client.query('COMMIT');
    res.status(201).json({ok:true,message:inserted.rows[0]});
  }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
}));

app.post('/api/pretrip-chats/:id/agreement',auth,role('driver'),asyncHandler(async(req,res)=>{
  const id=Number(req.params.id),raw=String(req.body?.fare??'').trim();
  if(!Number.isSafeInteger(id)||!/^\d{1,10}(?:\.\d{1,2})?$/.test(raw)||Number(raw)<=0)
    return res.status(400).json({error:'أدخل أجرة صحيحة أكبر من صفر'});
  const result=await pool.query(
    `UPDATE mesh_pretrip_chats c SET status='agreed',agreed_fare=$1,agreed_by_driver_at=NOW(),
      updated_at=NOW(),expires_at=NOW()+INTERVAL '30 minutes'
     WHERE c.id=$2 AND c.driver_id=$3 AND c.status IN ('open','agreed') AND c.expires_at>NOW()
       AND EXISTS (SELECT 1 FROM mesh_accounts p JOIN mesh_accounts d ON d.id=c.driver_id
                   WHERE p.id=c.passenger_id AND p.province=d.province)
     RETURNING c.id,c.status,c.agreed_fare,c.expires_at`,[raw,id,req.user.sub]);
  if(!result.rowCount)return res.status(404).json({error:'المحادثة غير متاحة'});
  res.json({ok:true,chat:result.rows[0]});
}));

app.post('/api/pretrip-chats/:id/convert',auth,role('passenger'),asyncHandler(async(req,res)=>{
  const id=Number(req.params.id);
  if(!Number.isSafeInteger(id))return res.status(400).json({error:'رقم المحادثة غير صحيح'});
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1::bigint)',[req.user.sub]);
    const chat=await client.query(
      "SELECT * FROM mesh_pretrip_chats WHERE id=$1 AND passenger_id=$2 AND status='agreed' AND expires_at>NOW() FOR UPDATE",
      [id,req.user.sub]);
    if(!chat.rowCount){await client.query('ROLLBACK');return res.status(409).json({error:'لم يثبت السائق الأجرة أو انتهت صلاحية الاتفاق'});}
    const c=chat.rows[0];
    const active=await client.query("SELECT id FROM mesh_trips WHERE passenger_id=$1 AND status IN ('requested','accepted','arrived','in_progress') LIMIT 1",[req.user.sub]);
    if(active.rowCount){await client.query('ROLLBACK');return res.status(409).json({error:'لديك رحلة قائمة بالفعل'});}
    const driver=await client.query(
      `SELECT a.id FROM mesh_accounts a JOIN mesh_driver_profiles d ON d.account_id=a.id
       JOIN mesh_accounts p ON p.id=$2 AND p.role='passenger'
       WHERE a.id=$1 AND a.role='driver' AND a.status='active' AND a.lifecycle_state='open'
       AND a.province IS NOT NULL AND a.province=p.province
       AND d.is_off_duty=FALSE AND d.location_updated_at>NOW()-INTERVAL '3 minutes'
       AND NOT EXISTS(SELECT 1 FROM mesh_trips t WHERE t.driver_id=a.id AND t.status IN ('requested','accepted','arrived','in_progress'))
       FOR UPDATE OF d`,[c.driver_id,req.user.sub]);
    if(!driver.rowCount){await client.query('ROLLBACK');return res.status(409).json({error:'السائق لم يعد متاحاً'});}
    const trip=await client.query(
      `INSERT INTO mesh_trips(passenger_id,driver_id,pickup_address,dropoff_address,pickup_lat,pickup_lng,dropoff_lat,dropoff_lng,fare_amount,status)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'requested') RETURNING *`,
      [req.user.sub,c.driver_id,c.pickup_address,c.dropoff_address,c.pickup_lat,c.pickup_lng,c.dropoff_lat,c.dropoff_lng,c.agreed_fare]);
    await client.query("UPDATE mesh_pretrip_chats SET status='converted',converted_trip_id=$1,updated_at=NOW() WHERE id=$2",[trip.rows[0].id,id]);
    await client.query('DELETE FROM mesh_pretrip_chat_messages WHERE chat_id=$1',[id]);
    await client.query('COMMIT');
    res.status(201).json({ok:true,trip:trip.rows[0],message:'تم تأكيد السعر وإرسال طلب الرحلة إلى السائق'});
  }catch(error){await client.query('ROLLBACK');if(error.code==='23505')return res.status(409).json({error:'لديك أو لدى السائق طلب نشط آخر'});throw error;}
  finally{client.release();}
}));

app.delete('/api/pretrip-chats/:id',auth,role('passenger','driver'),asyncHandler(async(req,res)=>{
  const id=Number(req.params.id);
  if(!Number.isSafeInteger(id))return res.status(400).json({error:'رقم المحادثة غير صحيح'});
  const result=await pool.query(
    "UPDATE mesh_pretrip_chats SET status='cancelled',updated_at=NOW() WHERE id=$1 AND (passenger_id=$2 OR driver_id=$2) AND status IN ('open','agreed') RETURNING id",
    [id,req.user.sub]);
  if(!result.rowCount)return res.status(404).json({error:'المحادثة غير موجودة أو مغلقة'});
  await pool.query('DELETE FROM mesh_pretrip_chat_messages WHERE chat_id=$1',[id]);
  res.json({ok:true});
}));

/* WebRTC call signalling: only the two participants of an active pretrip chat may
   exchange ephemeral signals. Signals expire within two minutes and are purged
   aggressively; no phone numbers or personal data ever pass through here. */
const callSignalLimiter = rateLimit({
  windowMs: 60 * 1000, limit: 240,
  standardHeaders: true, legacyHeaders: false
});

async function requireChatParticipant(id, req) {
  if(!Number.isSafeInteger(id))return { error: [400, 'رقم المحادثة غير صحيح'] };
  const chat=await pool.query(
    `SELECT c.id,c.passenger_id,c.driver_id FROM mesh_pretrip_chats c
     JOIN mesh_accounts p ON p.id=c.passenger_id
     JOIN mesh_accounts d ON d.id=c.driver_id AND d.province=p.province
     WHERE c.id=$1 AND (c.passenger_id=$2 OR c.driver_id=$2)
       AND c.status IN ('open','agreed') AND c.expires_at>NOW()`,
    [id,req.user.sub]);
  if(!chat.rowCount)return { error: [404, 'المحادثة غير متاحة'] };
  return { chat: chat.rows[0] };
}

app.post('/api/pretrip-chats/:id/call-signal',auth,role('passenger','driver'),callSignalLimiter,asyncHandler(async(req,res)=>{
  const id=Number(req.params.id);
  const payload=req.body?.payload;
  if(!payload||typeof payload!=='object'||Array.isArray(payload))
    return res.status(400).json({error:'إشارة اتصال غير صحيحة'});
  if(!['offer','answer','ice','hangup'].includes(payload.type))
    return res.status(400).json({error:'نوع إشارة غير مدعوم'});
  const checked=await requireChatParticipant(id,req);
  if(checked.error)return res.status(checked.error[0]).json({error:checked.error[1]});
  await pool.query('DELETE FROM mesh_pretrip_call_signals WHERE created_at<NOW()-INTERVAL \'2 minutes\'');
  const signalType=clean(payload.type,10);
  const stored=await pool.query(
    'INSERT INTO mesh_pretrip_call_signals(chat_id,sender_id,payload) VALUES($1,$2,$3) RETURNING id',
    [id,req.user.sub,{type:signalType,sdp:payload.sdp??null,candidate:payload.candidate??null,from:clean(String(payload.from||req.user.role),12)}]);
  res.status(201).json({ok:true,id:stored.rows[0].id});
}));

app.get('/api/pretrip-chats/:id/call-signal',auth,role('passenger','driver'),callSignalLimiter,asyncHandler(async(req,res)=>{
  const id=Number(req.params.id);
  const after=Number(req.query.after||0);
  const checked=await requireChatParticipant(id,req);
  if(checked.error)return res.status(checked.error[0]).json({error:checked.error[1]});
  await pool.query('DELETE FROM mesh_pretrip_call_signals WHERE created_at<NOW()-INTERVAL \'2 minutes\'');
  const rows=await pool.query(
    'SELECT id,payload,created_at FROM mesh_pretrip_call_signals WHERE chat_id=$1 AND sender_id<>$2 AND id>$3 ORDER BY id ASC LIMIT 50',
    [id,req.user.sub,Number.isFinite(after)?Math.max(0,Math.floor(after)):0]);
  res.json({signals:rows.rows});
}));

/* Passenger creates a request for the selected nearby driver. */
app.post('/api/trips', auth, role('passenger'), asyncHandler(async (req, res) => {
  return res.status(409).json({
    error: 'يجب بدء محادثة تفاوض مع السائق والاتفاق على الأجرة قبل إنشاء الرحلة',
    code: 'PRETRIP_CHAT_REQUIRED'
  });
}));

/* Passenger's current requested or active trip. */
app.get('/api/passenger/trips', auth, role('passenger'), asyncHandler(async(req,res)=>{
  const r=await pool.query(
    `SELECT t.*,split_part(trim(a.full_name),' ',1) || CASE WHEN array_length(string_to_array(trim(a.full_name),' '),1)>1 THEN ' ' || split_part(trim(a.full_name),' ',2) ELSE '' END AS driver_name,d.car_type,d.car_model,d.car_color,d.plate_number,
       EXISTS(SELECT 1 FROM mesh_trip_ratings x WHERE x.trip_id=t.id AND x.reviewer_id=$1) AS rated
     FROM mesh_trips t LEFT JOIN mesh_accounts a ON a.id=t.driver_id
     LEFT JOIN mesh_driver_profiles d ON d.account_id=t.driver_id
     WHERE t.passenger_id=$1 AND t.status IN ('requested','accepted','arrived','in_progress')
     ORDER BY t.created_at DESC LIMIT 1`,[req.user.sub]
  );
  res.json({trip:r.rows[0]||null});
}));

/* Passenger trip history. */
app.get('/api/passenger/trips/history', auth, role('passenger'), asyncHandler(async(req,res)=>{
  const r=await pool.query(
    `SELECT t.*,split_part(trim(a.full_name),' ',1) || CASE WHEN array_length(string_to_array(trim(a.full_name),' '),1)>1 THEN ' ' || split_part(trim(a.full_name),' ',2) ELSE '' END AS driver_name,d.car_type,d.car_model,d.car_color,d.plate_number,
       EXISTS(SELECT 1 FROM mesh_trip_ratings x WHERE x.trip_id=t.id AND x.reviewer_id=$1) AS rated
     FROM mesh_trips t LEFT JOIN mesh_accounts a ON a.id=t.driver_id
     LEFT JOIN mesh_driver_profiles d ON d.account_id=t.driver_id
     WHERE t.passenger_id=$1
     ORDER BY t.created_at DESC LIMIT 100`,[req.user.sub]
  );
  res.json({trips:r.rows});
}));

/* Driver's incoming and active trips. */
app.get('/api/driver/trips', auth, role('driver'), asyncHandler(async(req,res)=>{
  const r=await pool.query(
    `SELECT t.id,t.passenger_id,t.dropoff_address,t.pickup_lat,t.pickup_lng,t.fare_amount,t.commission_amount,t.driver_net_amount,t.distance_km,t.status,t.created_at,COALESCE(NULLIF(a.nickname,''),split_part(trim(a.full_name),' ',1)) AS passenger_name,
       (SELECT setting_value::numeric FROM mesh_settings WHERE setting_key='fixed_commission_amount') AS commission_preview,
       GREATEST(0,t.fare_amount-COALESCE((SELECT setting_value::numeric FROM mesh_settings WHERE setting_key='fixed_commission_amount'),0)) AS net_preview
     FROM mesh_trips t JOIN mesh_accounts a ON a.id=t.passenger_id
     WHERE t.driver_id=$1 AND t.status IN ('requested','accepted','arrived','in_progress') ORDER BY t.created_at DESC LIMIT 10`,[req.user.sub]
  );
  res.json({trips:r.rows});
}));

/* Completed trips are exposed only to their driver for rating and history. */
app.get('/api/driver/trips/history',auth,role('driver'),asyncHandler(async(req,res)=>{
 const r=await pool.query(`SELECT t.id,t.passenger_id,t.dropoff_address,t.fare_amount,t.status,t.created_at,t.completed_at,
   COALESCE(NULLIF(a.nickname,''),split_part(trim(a.full_name),' ',1)) AS passenger_name,
   EXISTS(SELECT 1 FROM mesh_trip_ratings x WHERE x.trip_id=t.id AND x.reviewer_id=$1) AS rated
   FROM mesh_trips t JOIN mesh_accounts a ON a.id=t.passenger_id
   WHERE t.driver_id=$1 AND t.status='completed' ORDER BY t.completed_at DESC NULLS LAST LIMIT 100`,[req.user.sub]);
 res.json({trips:r.rows});
}));

/* Rating summary is aggregate-only and does not expose individual reviewer identities. */
app.get('/api/ratings/summary',auth,role('passenger','driver'),asyncHandler(async(req,res)=>{
 const r=await pool.query(`SELECT COUNT(*)::int AS rating_count,COALESCE(ROUND(AVG(stars)::numeric,2),0) AS average_rating
   FROM mesh_trip_ratings WHERE reviewee_id=$1`,[req.user.sub]);
 const trips=await pool.query(`SELECT COUNT(*)::int AS completed_trips FROM mesh_trips WHERE (passenger_id=$1 OR driver_id=$1) AND status='completed'`,[req.user.sub]);
 res.json({summary:{...r.rows[0],completed_trips:trips.rows[0]?.completed_trips||0}});
}));

/* Driver updates the trip lifecycle. */
app.patch('/api/trips/:id/status', auth, asyncHandler(async(req,res)=>{
  if(!['passenger','driver'].includes(req.user.role))return res.status(403).json({error:'غير مسموح'});
  const id=Number(req.params.id),status=clean(req.body?.status,30);
  if(!Number.isSafeInteger(id)||!['accepted','arrived','in_progress','completed','cancelled'].includes(status))return res.status(400).json({error:'حالة الرحلة غير صحيحة'});
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    const trip=await client.query('SELECT * FROM mesh_trips WHERE id=$1 AND (passenger_id=$2 OR driver_id=$2) FOR UPDATE',[id,req.user.sub]);
    if(!trip.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'الرحلة غير موجودة'});}
    const t=trip.rows[0];
    const driverStatuses=['accepted','arrived','in_progress','completed'];
    if(req.user.role==='driver'&&!driverStatuses.includes(status)){await client.query('ROLLBACK');return res.status(403).json({error:'ليس لديك صلاحية لهذه الحالة'});}
    if(req.user.role==='passenger'&&status!=='cancelled'){await client.query('ROLLBACK');return res.status(403).json({error:'الراكب يستطيع إلغاء الطلب فقط'});}
    const allowed={requested:['accepted','cancelled'],accepted:['arrived','cancelled'],arrived:['in_progress','cancelled'],in_progress:['completed']};
    if(!(allowed[t.status]||[]).includes(status)){await client.query('ROLLBACK');return res.status(409).json({error:'لا يمكن تغيير حالة الرحلة من الحالة الحالية'});}
    if(status==='in_progress' && t.commission_locked_at==null){
      const cfg=await client.query("SELECT setting_value FROM mesh_settings WHERE setting_key='fixed_commission_amount'");
      const commission=Math.max(0,Number(cfg.rows[0]?.setting_value||0));
      await client.query('UPDATE mesh_trips SET commission_amount=$1,commission_locked_at=NOW() WHERE id=$2',[commission,id]);
    }
    if(status==='completed' && t.status!=='completed'){
      const settlement=calculateTripSettlement(Number(t.fare_amount||0),Number(t.commission_amount??0));
      const commission=settlement.commissionAmount;
      const fare=settlement.fareAmount;
      const net=settlement.driverNetAmount;
      await client.query('UPDATE mesh_trips SET fare_amount=$1,commission_amount=$2,driver_net_amount=$3 WHERE id=$4',[fare,commission,net,id]);
      if(t.driver_id){
        const wallet=await client.query('UPDATE mesh_driver_profiles SET wallet_balance=wallet_balance+$1,withdrawable_balance=withdrawable_balance+$1 WHERE account_id=$2 RETURNING wallet_balance',[net,t.driver_id]);
        await client.query(`INSERT INTO mesh_wallet_ledger(account_id,trip_id,direction,amount,status,reason,balance_after,idempotency_key)
          VALUES($1,$2,'credit',$3,'posted','صافي مستحقات الرحلة بعد العمولة',$4,$5) ON CONFLICT(idempotency_key) DO NOTHING`,
          [t.driver_id,id,net,wallet.rows[0]?.wallet_balance||0,`trip:${id}:driver-net`]);
      }
      await client.query('INSERT INTO mesh_passenger_profiles(account_id) VALUES($1) ON CONFLICT(account_id) DO NOTHING',[t.passenger_id]);
      const passengerWallet=await client.query('SELECT wallet_balance FROM mesh_passenger_profiles WHERE account_id=$1 FOR UPDATE',[t.passenger_id]);
      await client.query(`INSERT INTO mesh_wallet_ledger(account_id,trip_id,direction,amount,status,reason,balance_after,idempotency_key)
        VALUES($1,$2,'debit',$3,'pending','أجرة رحلة مكتملة — بانتظار تسجيل التسوية خارج التطبيق',$4,$5) ON CONFLICT(idempotency_key) DO NOTHING`,
        [t.passenger_id,id,fare,passengerWallet.rows[0]?.wallet_balance||0,`trip:${id}:passenger-fare`]);
    }
    const updated=await client.query(
      `UPDATE mesh_trips SET status=$1,updated_at=NOW(),completed_at=CASE WHEN $1 IN ('completed','cancelled') THEN NOW() ELSE completed_at END WHERE id=$2 RETURNING *`,[status,id]
    );
    // Cancellation closes the temporary chat immediately. A completed trip keeps
    // the chat available only while payment is still outstanding.
    if(status==='cancelled') await client.query('DELETE FROM mesh_trip_messages WHERE trip_id=$1',[id]);
    if(status==='completed' && t.payment_status==='paid') await client.query('DELETE FROM mesh_trip_messages WHERE trip_id=$1',[id]);
    if(['accepted','arrived','in_progress','completed'].includes(status)){
      const recipientId=req.user.role==='driver'?t.passenger_id:t.driver_id;
      const noticeText={accepted:'وافق السائق على طلب الرحلة.',arrived:'وصل السائق إلى موقع الالتقاء.',in_progress:'بدأ السائق الرحلة.',completed:'اكتملت الرحلة.'}[status];
      if(recipientId) await client.query(
        `INSERT INTO mesh_notifications(account_id,notification_type,title,body,payload,idempotency_key)
         VALUES($1,'trip_status','تحديث الرحلة',$2,$3::jsonb,$4) ON CONFLICT(idempotency_key) DO NOTHING`,
        [recipientId,noticeText,JSON.stringify({trip_id:id,status}),`trip:${id}:status:${status}:recipient:${recipientId}`]);
    }
    await client.query(
      `INSERT INTO mesh_audit_logs(actor_id,action,target_id,details)
       VALUES($1,'trip_status_changed',$2,$3::jsonb)`,
      [req.user.sub,id,JSON.stringify({from:t.status,to:status,actorRole:req.user.role})]
    );
    await client.query('COMMIT');
    res.json({ok:true,trip:updated.rows[0]});
  }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
}));

/* Temporary trip chat: it remains available through the trip and, if needed,
   while an unpaid completed trip is being settled. It is deleted immediately
   when the trip is cancelled or when a completed trip is marked paid. */
app.get('/api/trips/:id/messages',auth,asyncHandler(async(req,res)=>{
  const id=Number(req.params.id);
  if(!Number.isSafeInteger(id))return res.status(400).json({error:'رقم الرحلة غير صحيح'});
  const trip=await pool.query(
    `SELECT id,status,payment_status FROM mesh_trips
     WHERE id=$1 AND (passenger_id=$2 OR driver_id=$2)`,[id,req.user.sub]
  );
  if(!trip.rowCount)return res.status(404).json({error:'المحادثة غير موجودة'});
  const t=trip.rows[0];
  const locked=t.status==='cancelled' || (t.status==='completed' && t.payment_status==='paid');
  if(locked){
    await pool.query('DELETE FROM mesh_trip_messages WHERE trip_id=$1',[id]);
    return res.json({messages:[],locked:true,status:t.status,payment_status:t.payment_status});
  }
  await pool.query('DELETE FROM mesh_trip_messages WHERE trip_id=$1 AND expires_at<=NOW()',[id]);
  const r=await pool.query(
    `SELECT m.id,m.sender_id,m.message,m.created_at,a.full_name AS sender_name
     FROM mesh_trip_messages m JOIN mesh_accounts a ON a.id=m.sender_id
     WHERE m.trip_id=$1 AND m.expires_at>NOW() ORDER BY m.created_at ASC LIMIT 200`,[id]
  );
  res.json({messages:r.rows,locked:false,status:t.status,payment_status:t.payment_status});
}));
app.post('/api/trips/:id/messages',auth,asyncHandler(async(req,res)=>{
  const id=Number(req.params.id),message=clean(req.body?.message,1000);
  if(!Number.isSafeInteger(id)||!message)return res.status(400).json({error:'اكتب رسالة صحيحة'});
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    const trip=await client.query(
      `SELECT id,status,payment_status FROM mesh_trips
       WHERE id=$1 AND (passenger_id=$2 OR driver_id=$2) FOR UPDATE`,[id,req.user.sub]
    );
    if(!trip.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'المحادثة غير موجودة'});}
    const t=trip.rows[0];
    const chatOpen=['accepted','arrived','in_progress'].includes(t.status) || (t.status==='completed' && t.payment_status!=='paid');
    if(!chatOpen){await client.query('ROLLBACK');return res.status(409).json({error:'انتهت المحادثة بعد إتمام الرحلة وتسوية الدفع أو إلغاء الرحلة'});}
    const count=await client.query(`SELECT COUNT(*) FROM mesh_trip_messages WHERE trip_id=$1 AND sender_id=$2 AND created_at>NOW()-INTERVAL '1 minute'`,[id,req.user.sub]);
    if(Number(count.rows[0].count)>=12){await client.query('ROLLBACK');return res.status(429).json({error:'أرسلت رسائل كثيرة. انتظر قليلاً.'});}
    const r=await client.query(`INSERT INTO mesh_trip_messages(trip_id,sender_id,message) VALUES($1,$2,$3) RETURNING id,sender_id,message,created_at`,[id,req.user.sub,message]);
    await client.query('COMMIT');
    res.status(201).json({ok:true,message:r.rows[0]});
  }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
}));

/* Admin confirms that the fare has actually been collected (this does not process a payment). */
/* Wallet: read-only ledger view. No electronic payment is initiated here. */
app.get('/api/wallet',auth,role('passenger','driver'),asyncHandler(async(req,res)=>{
 let balance=0;
 if(req.user.role==='driver'){
  const b=await pool.query('SELECT wallet_balance FROM mesh_driver_profiles WHERE account_id=$1',[req.user.sub]);balance=Number(b.rows[0]?.wallet_balance||0);
 }else{
  const b=await pool.query('SELECT wallet_balance FROM mesh_passenger_profiles WHERE account_id=$1',[req.user.sub]);balance=Number(b.rows[0]?.wallet_balance||0);
 }
 const r=await pool.query(`SELECT id,trip_id,direction,amount,status,reason,balance_after,created_at
   FROM mesh_wallet_ledger WHERE account_id=$1 ORDER BY created_at DESC,id DESC LIMIT 200`,[req.user.sub]);
 res.set('Cache-Control','no-store');res.json({balance,transactions:r.rows});
}));

/* User notifications: scoped to the authenticated account; no cross-account reads. */
app.get('/api/notifications',auth,role('passenger','driver'),asyncHandler(async(req,res)=>{
 const r=await pool.query(
  `SELECT id,notification_type,title,body,payload,read_at,created_at
   FROM mesh_notifications WHERE account_id=$1 ORDER BY created_at DESC,id DESC LIMIT 100`,
  [req.user.sub]);
 const unread=await pool.query('SELECT COUNT(*)::int AS count FROM mesh_notifications WHERE account_id=$1 AND read_at IS NULL',[req.user.sub]);
 res.set('Cache-Control','no-store');res.json({notifications:r.rows,unread_count:unread.rows[0]?.count||0});
}));
app.patch('/api/notifications/:id/read',auth,role('passenger','driver'),asyncHandler(async(req,res)=>{
 const id=Number(req.params.id);if(!Number.isSafeInteger(id))return res.status(400).json({error:'رقم الإشعار غير صحيح'});
 const r=await pool.query('UPDATE mesh_notifications SET read_at=COALESCE(read_at,NOW()) WHERE id=$1 AND account_id=$2 RETURNING id,read_at',[id,req.user.sub]);
 if(!r.rowCount)return res.status(404).json({error:'الإشعار غير موجود'});
 res.json({ok:true,notification:r.rows[0]});
}));
app.patch('/api/notifications/read-all',auth,role('passenger','driver'),asyncHandler(async(req,res)=>{
 const r=await pool.query('UPDATE mesh_notifications SET read_at=NOW() WHERE account_id=$1 AND read_at IS NULL',[req.user.sub]);
 res.json({ok:true,updated:r.rowCount});
}));

/* Ratings: only the two participants of a completed trip may rate each other once. */
app.post('/api/trips/:id/rating',auth,role('passenger','driver'),asyncHandler(async(req,res)=>{
 const id=Number(req.params.id),stars=Number(req.body?.stars),note=clean(req.body?.note,1000);
 if(!Number.isSafeInteger(id)||!Number.isInteger(stars)||stars<1||stars>5)return res.status(400).json({error:'التقييم غير صحيح'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const r=await client.query('SELECT id,passenger_id,driver_id,status FROM mesh_trips WHERE id=$1 FOR UPDATE',[id]);
  if(!r.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'الرحلة غير موجودة'});}
  const t=r.rows[0];if(t.status!=='completed'){await client.query('ROLLBACK');return res.status(409).json({error:'يمكن تقييم الرحلة بعد اكتمالها فقط'});}
  const reviewee=req.user.role==='passenger'?t.driver_id:t.passenger_id;
  if(Number(req.user.sub)!==Number(req.user.role==='passenger'?t.passenger_id:t.driver_id)||!reviewee){await client.query('ROLLBACK');return res.status(403).json({error:'لا تملك صلاحية تقييم هذه الرحلة'});}
  const saved=await client.query('INSERT INTO mesh_trip_ratings(trip_id,reviewer_id,reviewee_id,reviewer_role,stars,note) VALUES($1,$2,$3,$4,$5,$6) RETURNING id,trip_id,stars,note,created_at',[id,req.user.sub,reviewee,req.user.role,stars,note]);
  await client.query(`INSERT INTO mesh_notifications(account_id,notification_type,title,body,payload,idempotency_key)
    VALUES($1,'rating_received','تقييم جديد','استلمت تقييماً جديداً بعد رحلة مكتملة',$2::jsonb,$3) ON CONFLICT(idempotency_key) DO NOTHING`,
    [reviewee,JSON.stringify({trip_id:id,rating_id:saved.rows[0].id}),`rating:${saved.rows[0].id}:reviewee:${reviewee}`]);
  await client.query('COMMIT');res.status(201).json({ok:true,rating:saved.rows[0]});
 }catch(e){await client.query('ROLLBACK');if(e.code==='23505')return res.status(409).json({error:'سبق أن قيّمت هذه الرحلة'});throw e;}
 finally{client.release();}
}));
app.get('/api/ratings/mine',auth,role('passenger','driver'),asyncHandler(async(req,res)=>{
 const r=await pool.query('SELECT id,trip_id,stars,note,created_at FROM mesh_trip_ratings WHERE reviewer_id=$1 ORDER BY created_at DESC LIMIT 100',[req.user.sub]);res.json({ratings:r.rows});
}));

app.patch('/api/admin/trips/:id/payment',auth,role('admin'),asyncHandler(async(req,res)=>{
  const id=Number(req.params.id);
  const paymentStatus=clean(req.body?.paymentStatus,20);
  if(!Number.isSafeInteger(id)||!['paid','unpaid'].includes(paymentStatus))
    return res.status(400).json({error:'حالة الدفع غير صحيحة'});
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    const trip=await client.query('SELECT id,status,payment_status FROM mesh_trips WHERE id=$1 FOR UPDATE',[id]);
    if(!trip.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'الرحلة غير موجودة'});}
    if(trip.rows[0].status!=='completed' && paymentStatus==='paid'){
      await client.query('ROLLBACK');
      return res.status(409).json({error:'لا يمكن تأكيد الدفع قبل إكمال الرحلة'});
    }
    if(trip.rows[0].payment_status==='paid' && paymentStatus==='unpaid'){
      await client.query('ROLLBACK');
      return res.status(409).json({error:'تم إقفال الدفع لهذه الرحلة ولا يمكن إعادة فتح المحادثة'});
    }
    const updated=await client.query('UPDATE mesh_trips SET payment_status=$1,updated_at=NOW() WHERE id=$2 RETURNING id,status,payment_status',[paymentStatus,id]);
    if(paymentStatus==='paid' && trip.rows[0].status==='completed'){
      await client.query("UPDATE mesh_wallet_ledger SET status='settled',reason='تم تسجيل تسوية أجرة الرحلة يدوياً من الإدارة' WHERE trip_id=$1 AND direction='debit' AND status='pending'",[id]);
      await client.query('DELETE FROM mesh_trip_messages WHERE trip_id=$1',[id]);
    }
    await client.query(
      `INSERT INTO mesh_audit_logs(actor_id,action,target_id,details)
       VALUES($1,'trip_payment_status',$2,$3::jsonb)`,
      [req.user.sub,id,JSON.stringify({paymentStatus})]
    );
    await client.query('COMMIT');
    res.json({ok:true,trip:updated.rows[0],chatLocked:paymentStatus==='paid' && trip.rows[0].status==='completed'});
  }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
}));

/* Driver submits a replacement vehicle. The currently approved vehicle remains in history. */
app.post('/api/driver/vehicles', auth, role('driver'), asyncHandler(async (req, res) => {
  const car = req.body?.car || req.body || {};
  const fields = {
    car_type: clean(car.type ?? car.car_type, 100),
    car_model: clean(car.model ?? car.car_model, 100),
    car_color: clean(car.color ?? car.car_color, 60),
    plate_number: clean(car.plateNumber ?? car.plate_number, 50),
    registration_number: clean(car.registrationNumber ?? car.registration_number, 80),
    vehicle_image_url: clean(car.vehicleImageUrl ?? car.vehicle_image_url, 1500)
  };
  if (!fields.car_type || !fields.car_model || !fields.car_color || !fields.plate_number || !fields.registration_number) {
    return res.status(400).json({ error: 'أكمل جميع بيانات السيارة' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const owner = await client.query(
      `SELECT id FROM mesh_accounts WHERE id = $1 AND role = 'driver'
       AND status = 'active' AND lifecycle_state = 'open' FOR UPDATE`, [req.user.sub]
    );
    if (!owner.rowCount) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'الحساب غير نشط أو غير معتمد' });
    }
    const pending = await client.query(
      `SELECT id FROM mesh_driver_vehicles WHERE driver_id = $1 AND status = 'pending' LIMIT 1 FOR UPDATE`,
      [req.user.sub]
    );
    if (pending.rowCount) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'لديك طلب تغيير سيارة قيد مراجعة الإدارة بالفعل' });
    }
    const created = await client.query(
      `INSERT INTO mesh_driver_vehicles
       (driver_id, car_type, car_model, car_color, plate_number, registration_number, vehicle_image_url, status, is_current)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'pending',FALSE) RETURNING id, status, submitted_at`,
      [req.user.sub, fields.car_type, fields.car_model, fields.car_color, fields.plate_number,
       fields.registration_number, fields.vehicle_image_url || null]
    );
    await client.query(
      `INSERT INTO mesh_audit_logs(actor_id, action, target_id, details)
       VALUES ($1, 'driver_vehicle_change_requested', $1, $2::jsonb)`,
      [req.user.sub, JSON.stringify({ vehicleRequestId: created.rows[0].id })]
    );
    await client.query('COMMIT');
    res.status(201).json({ ok: true, vehicle: created.rows[0], message: 'تم إرسال طلب تغيير السيارة. انتظر اعتماد الإدارة.' });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}));

/* Driver may view vehicle history without exposing other drivers. */
app.get('/api/driver/vehicles', auth, role('driver'), asyncHandler(async (req, res) => {
  const result = await pool.query(
    `SELECT id, car_type, car_model, car_color, plate_number, registration_number,
      status, is_current, submitted_at, reviewed_at, review_reason
     FROM mesh_driver_vehicles WHERE driver_id = $1 ORDER BY submitted_at DESC`, [req.user.sub]
  );
  res.json({ vehicles: result.rows });
}));

/* Driver duty state */
app.put('/api/driver/duty', auth, role('driver'), asyncHandler(async (req, res) => {
  let offDuty;
  if (typeof req.body?.offDuty === 'boolean') offDuty = req.body.offDuty;
  else if (typeof req.body?.is_on_duty === 'boolean') offDuty = !req.body.is_on_duty;
  else return res.status(400).json({ error: 'حالة الدوام غير صحيحة' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const account = await client.query(
      `SELECT id, status FROM mesh_accounts WHERE id = $1 AND role = 'driver' FOR UPDATE`,
      [req.user.sub]
    );
    if (!account.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'حساب السائق غير موجود' });
    }
    if (account.rows[0].status !== 'active') {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'السائق غير معتمد أو حسابه موقوف' });
    }
    const profile = await client.query(
      `UPDATE mesh_driver_profiles SET is_off_duty = $1, latitude = CASE WHEN $1 THEN NULL ELSE latitude END, longitude = CASE WHEN $1 THEN NULL ELSE longitude END, location_updated_at = CASE WHEN $1 THEN NULL ELSE location_updated_at END WHERE account_id = $2 RETURNING is_off_duty`,
      [offDuty, req.user.sub]
    );
    if (!profile.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'بيانات مركبة السائق غير موجودة' });
    }
    await client.query('COMMIT');
    res.json({ ok: true, offDuty, is_off_duty: offDuty, is_on_duty: !offDuty });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}));

/* Admin status: reveals only whether first-time setup is needed */
app.get('/api/admin/status', asyncHandler(async (req, res) => {
  const result = await pool.query('SELECT lock_method FROM mesh_admin_auth WHERE id = 1');
  res.json({ setupRequired: !result.rowCount, lockMethod: result.rows[0]?.lock_method || 'password' });
}));
app.post('/api/admin/pattern-challenge', adminLoginLimiter, asyncHandler(async (req, res) => {
  const username = clean(req.body?.username, 100);
  const result = await pool.query('SELECT username, lock_method FROM mesh_admin_auth WHERE id = 1');
  if (!result.rowCount || result.rows[0].lock_method !== 'pattern' || username !== result.rows[0].username) return res.status(401).json({ error: 'اسم المستخدم غير صحيح' });
  res.json({ ok: true, challenge: jwt.sign({ sub: 'admin', role: 'admin_unlock', jti: crypto.randomUUID() }, process.env.JWT_SECRET, { expiresIn: '3m' }) });
}));

/* Secure one-time first administrator setup */
app.post('/api/admin/setup', adminRecoveryLimiter, asyncHandler(async (req, res) => {
  const setupSecret = String(req.body?.setupSecret || '');
  const username = clean(req.body?.username, 100);
  const password = String(req.body?.password || '');
  const confirmation = String(req.body?.confirmation || '');

  if (!process.env.ADMIN_SETUP_SECRET || process.env.ADMIN_SETUP_SECRET.length < 32) {
    return res.status(503).json({ error: 'يلزم إعداد ADMIN_SETUP_SECRET في إعدادات الخادم أولاً' });
  }
  if (!safeEqual(setupSecret, process.env.ADMIN_SETUP_SECRET)) {
    return res.status(401).json({ error: 'رمز التهيئة غير صحيح' });
  }
  if (username.length < 3 || !validAdminPassword(password) || password !== confirmation) {
    return res.status(400).json({ error: 'اسم المستخدم يجب أن يكون 3 أحرف على الأقل وكلمة المرور 12 حرفاً على الأقل مع تطابق التأكيد' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(741928361)');
    const exists = await client.query('SELECT id FROM mesh_admin_auth WHERE id = 1 FOR UPDATE');
    if (exists.rowCount) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'تم إعداد حساب المدير مسبقاً. لا يمكن تكرار التهيئة' });
    }

    const passwordHash = await bcrypt.hash(password, 12);
    const recoveryCode = crypto.randomBytes(24).toString('base64url');
    const recoveryHash = await bcrypt.hash(recoveryCode, 12);
    const inserted = await client.query(
      `INSERT INTO mesh_admin_auth(id, username, password_hash, recovery_hash)
       VALUES (1,$1,$2,$3) RETURNING token_version`,
      [username, passwordHash, recoveryHash]
    );
    await client.query('COMMIT');
    await audit(1, 'admin_initial_setup', null, { username });
    res.status(201).json({
      ok: true,
      token: signToken('admin', 'admin', inserted.rows[0].token_version),
      recoveryCode,
      message: 'احفظ رمز الاستعادة الآن؛ لن يظهر مرة أخرى.'
    });
  } catch (error) {
    await client.query('ROLLBACK');
    if (error.code === '23505') return res.status(409).json({ error: 'اسم المستخدم مستخدم مسبقاً' });
    throw error;
  } finally {
    client.release();
  }
}));

/* Administration login */
app.post('/api/admin/login', adminLoginLimiter, asyncHandler(async (req, res) => {
  const username = clean(req.body?.username, 100);
  const password = String(req.body?.password || '');
  const ownerResult = await pool.query(
    `SELECT username, password_hash, token_version, lock_method, lock_secret_hash
     FROM mesh_admin_auth WHERE id = 1`
  );
  if (ownerResult.rowCount && username === ownerResult.rows[0].username) {
    const admin = ownerResult.rows[0];
    if (admin.lock_method === 'pattern') {
      return res.json({ ok: true, lockRequired: true, lockMethod: 'pattern',
        challenge: jwt.sign({ sub: 'admin', role: 'admin_unlock', jti: crypto.randomUUID() }, process.env.JWT_SECRET, { expiresIn: '3m' }) });
    }
    const valid = await bcrypt.compare(password, admin.password_hash);
    if (!valid) return res.status(401).json({ error: 'بيانات الدخول غير صحيحة' });
    return res.json({ ok: true, token: signToken('admin', 'admin', admin.token_version), isOwner: true });
  }
  const delegated = await pool.query(
    `SELECT id, username, password_hash, permissions, token_version
     FROM mesh_admin_users WHERE username = $1 AND is_active = TRUE`, [username]
  );
  if (!delegated.rowCount || !await bcrypt.compare(password, delegated.rows[0].password_hash)) {
    return res.status(401).json({ error: 'بيانات الدخول غير صحيحة' });
  }
  const manager = delegated.rows[0];
  return res.json({ ok: true, token: signToken(`admin:${manager.id}`, 'admin', manager.token_version),
    isOwner: false, permissions: manager.permissions || [] });
}));

/* Complete the administrator pattern unlock; challenge is short-lived and single-purpose. */
app.post('/api/admin/unlock', adminLoginLimiter, asyncHandler(async (req, res) => {
  let challenge;
  try { challenge = jwt.verify(String(req.body?.challenge || ''), process.env.JWT_SECRET); }
  catch { return res.status(401).json({ error: 'انتهت مهلة التحقق. أعد المحاولة' }); }
  if (challenge.role !== 'admin_unlock' || challenge.sub !== 'admin' || !challenge.jti || usedAdminUnlockChallenges.has(challenge.jti)) return res.status(401).json({ error: 'طلب تحقق غير صالح' });
  for (const [id, expiry] of usedAdminUnlockChallenges) if (expiry < Math.floor(Date.now() / 1000)) usedAdminUnlockChallenges.delete(id);
  usedAdminUnlockChallenges.set(challenge.jti, Number(challenge.exp || 0));
  const pattern = String(req.body?.pattern || '');
  if (!/^[1-9]{4,9}$/.test(pattern) || new Set(pattern).size < 4) return res.status(400).json({ error: 'النمط يجب أن يمر بأربع نقاط مختلفة على الأقل' });
  const result = await pool.query('SELECT lock_secret_hash, token_version, lock_method FROM mesh_admin_auth WHERE id = 1');
  if (!result.rowCount || result.rows[0].lock_method !== 'pattern' || !result.rows[0].lock_secret_hash || !await bcrypt.compare(pattern, result.rows[0].lock_secret_hash)) {
    return res.status(401).json({ error: 'النمط غير صحيح' });
  }
  res.json({ ok: true, token: signToken('admin', 'admin', result.rows[0].token_version) });
}));

app.put('/api/admin/lock', auth, role('admin'), adminRecoveryLimiter, asyncHandler(async (req, res) => {
  const method = String(req.body?.method || '');
  const currentPassword = String(req.body?.currentPassword || '');
  const pattern = String(req.body?.pattern || '');
  if (!['password', 'pattern'].includes(method)) return res.status(400).json({ error: 'طريقة القفل غير مدعومة حالياً' });
  if (method === 'pattern' && (!/^[1-9]{4,9}$/.test(pattern) || new Set(pattern).size < 4)) return res.status(400).json({ error: 'النمط يجب أن يمر بأربع نقاط مختلفة على الأقل' });
  const current = await pool.query('SELECT password_hash FROM mesh_admin_auth WHERE id = 1');
  if (!current.rowCount || !await bcrypt.compare(currentPassword, current.rows[0].password_hash)) return res.status(401).json({ error: 'كلمة المرور الحالية غير صحيحة' });
  const hash = method === 'pattern' ? await bcrypt.hash(pattern, 12) : null;
  const updated = await pool.query(`UPDATE mesh_admin_auth SET lock_method=$1, lock_secret_hash=$2, token_version=token_version+1, updated_at=NOW() WHERE id=1 RETURNING token_version`, [method, hash]);
  await audit(adminActorId(req), 'admin_lock_method_changed', null, { method });
  res.json({ ok: true, method, token: signToken('admin', 'admin', updated.rows[0].token_version) });
}));

/* Password change: current password required; all previous admin tokens revoked */
app.put('/api/admin/password', auth, role('admin'), asyncHandler(async (req, res) => {
  const currentPassword = String(req.body?.currentPassword || '');
  const newPassword = String(req.body?.newPassword || '');
  const confirmation = String(req.body?.confirmation || '');
  if (!validAdminPassword(newPassword) || newPassword !== confirmation) {
    return res.status(400).json({ error: 'كلمة المرور الجديدة يجب أن تكون 12 حرفاً على الأقل وأن يتطابق التأكيد' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query(
      `SELECT username, password_hash, token_version
       FROM mesh_admin_auth WHERE id = 1 FOR UPDATE`
    );
    if (!result.rowCount || !await bcrypt.compare(currentPassword, result.rows[0].password_hash)) {
      await client.query('ROLLBACK');
      return res.status(401).json({ error: 'كلمة المرور الحالية غير صحيحة' });
    }
    const hash = await bcrypt.hash(newPassword, 12);
    const updated = await client.query(
      `UPDATE mesh_admin_auth
       SET password_hash = $1, token_version = token_version + 1, updated_at = NOW()
       WHERE id = 1 RETURNING token_version`,
      [hash]
    );
    await client.query('COMMIT');
    await audit(adminActorId(req), 'admin_password_changed', null);
    res.json({
      ok: true,
      token: signToken('admin', 'admin', updated.rows[0].token_version),
      message: 'تم تغيير كلمة المرور. تم إنهاء الجلسات القديمة.'
    });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}));

/* Generate/rotate a one-time recovery code after verifying current password */
app.post('/api/admin/recovery-code', auth, role('admin'), asyncHandler(async (req, res) => {
  const currentPassword = String(req.body?.currentPassword || '');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query(
      `SELECT password_hash FROM mesh_admin_auth WHERE id = 1 FOR UPDATE`
    );
    if (!result.rowCount || !await bcrypt.compare(currentPassword, result.rows[0].password_hash)) {
      await client.query('ROLLBACK');
      return res.status(401).json({ error: 'كلمة المرور الحالية غير صحيحة' });
    }
    const recoveryCode = crypto.randomBytes(24).toString('base64url');
    const recoveryHash = await bcrypt.hash(recoveryCode, 12);
    await client.query(
      `UPDATE mesh_admin_auth SET recovery_hash = $1, updated_at = NOW() WHERE id = 1`,
      [recoveryHash]
    );
    await client.query('COMMIT');
    await audit(adminActorId(req), 'admin_recovery_code_rotated', null);
    res.json({
      ok: true, recoveryCode,
      message: 'احفظ الرمز في مكان آمن؛ لن يظهر مرة أخرى.'
    });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}));

/* Emergency recovery-code bootstrap using the server owner's setup secret.
   It only works when no recovery code is currently stored. */
app.post('/api/admin/recovery-bootstrap', adminRecoveryLimiter, asyncHandler(async (req, res) => {
  const setupSecret = String(req.body?.setupSecret || '');
  const username = clean(req.body?.username, 100);
  const configuredSecret = process.env.ADMIN_SETUP_SECRET || '';

  if (configuredSecret.length < 32 || !safeEqual(setupSecret, configuredSecret)) {
    return res.status(401).json({ error: 'تعذر إصدار رمز الاستعادة. تحقق من البيانات ومفتاح المالك' });
  }
  if (username.length < 3) {
    return res.status(400).json({ error: 'أدخل اسم المستخدم الصحيح' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query(
      `SELECT username, recovery_hash FROM mesh_admin_auth WHERE id = 1 FOR UPDATE`
    );
    if (!result.rowCount || result.rows[0].username !== username || result.rows[0].recovery_hash) {
      await client.query('ROLLBACK');
      return res.status(401).json({ error: 'تعذر إصدار رمز الاستعادة. تحقق من البيانات ومفتاح المالك' });
    }

    const recoveryCode = crypto.randomBytes(24).toString('base64url');
    const recoveryHash = await bcrypt.hash(recoveryCode, 12);
    await client.query(
      `UPDATE mesh_admin_auth SET recovery_hash = $1, updated_at = NOW() WHERE id = 1`,
      [recoveryHash]
    );
    await client.query('COMMIT');
    await audit(1, 'admin_recovery_code_bootstrapped', null);
    return res.json({
      ok: true,
      recoveryCode,
      message: 'احفظ الرمز الآن؛ لن يظهر مرة أخرى.'
    });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}));

/* Password recovery: one-time recovery code is consumed on success */
app.post('/api/admin/recover', adminRecoveryLimiter, asyncHandler(async (req, res) => {
  const username = clean(req.body?.username, 100);
  const recoveryCode = String(req.body?.recoveryCode || '');
  const newPassword = String(req.body?.newPassword || '');
  const confirmation = String(req.body?.confirmation || '');
  if (!validAdminPassword(newPassword) || newPassword !== confirmation) {
    return res.status(400).json({ error: 'كلمة المرور الجديدة يجب أن تكون 12 حرفاً على الأقل وأن يتطابق التأكيد' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query(
      `SELECT username, recovery_hash FROM mesh_admin_auth WHERE id = 1 FOR UPDATE`
    );
    if (!result.rowCount || result.rows[0].username !== username ||
        !result.rows[0].recovery_hash ||
        !await bcrypt.compare(recoveryCode, result.rows[0].recovery_hash)) {
      await client.query('ROLLBACK');
      return res.status(401).json({ error: 'اسم المستخدم أو رمز الاستعادة غير صحيح' });
    }
    const hash = await bcrypt.hash(newPassword, 12);
    await client.query(
      `UPDATE mesh_admin_auth
       SET password_hash = $1, recovery_hash = NULL,
           token_version = token_version + 1, updated_at = NOW()
       WHERE id = 1`,
      [hash]
    );
    await client.query('COMMIT');
    await audit(1, 'admin_password_recovered', null);
    res.json({ ok: true, message: 'تمت استعادة كلمة المرور. يمكنك تسجيل الدخول الآن.' });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}));

/* Multi-admin identity and delegated permissions. The legacy owner record remains untouched. */
app.get('/api/admin/me', auth, role('admin'), asyncHandler(async (req, res) => {
  res.json({ ok: true, isOwner: !!req.user.isOwner, username: req.user.username || null,
    permissions: req.user.permissions || [] });
}));

app.get('/api/admin/managers', auth, role('admin'), asyncHandler(async (req, res) => {
  if (!req.user.isOwner) return res.status(403).json({ error: 'هذه العملية للمدير الرئيسي فقط' });
  const result = await pool.query(
    `SELECT id, username, permissions, is_active, created_at, updated_at
     FROM mesh_admin_users ORDER BY created_at DESC`
  );
  res.json({ managers: result.rows });
}));

app.post('/api/admin/managers', auth, role('admin'), adminRecoveryLimiter, asyncHandler(async (req, res) => {
  if (!req.user.isOwner) return res.status(403).json({ error: 'هذه العملية للمدير الرئيسي فقط' });
  const username = clean(req.body?.username, 100);
  const password = String(req.body?.password || '');
  const allowed = new Set(['manage_whatsapp_settings', 'issue_otp']);
  const permissions = Array.isArray(req.body?.permissions) ? [...new Set(req.body.permissions)] : [];
  if (username.length < 3 || !validAdminPassword(password) || permissions.some(x => !allowed.has(x))) {
    return res.status(400).json({ error: 'تحقق من اسم المستخدم وكلمة المرور والصلاحيات المحددة' });
  }
  const ownerName = await pool.query('SELECT username FROM mesh_admin_auth WHERE id=1');
  if (ownerName.rowCount && ownerName.rows[0].username.toLowerCase() === username.toLowerCase()) {
    return res.status(409).json({ error: 'اسم المستخدم مستخدم لحساب المدير الرئيسي' });
  }
  const hash = await bcrypt.hash(password, 12);
  try {
    const result = await pool.query(
      `INSERT INTO mesh_admin_users(username, password_hash, permissions, created_by)
       VALUES ($1,$2,$3,1)
       RETURNING id, username, permissions, is_active, created_at`,
      [username, hash, permissions]
    );
    await audit(adminActorId(req), 'admin_manager_created', result.rows[0].id, { username, permissions });
    res.status(201).json({ ok: true, manager: result.rows[0] });
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'اسم المدير مستخدم مسبقاً' });
    throw error;
  }
}));

app.patch('/api/admin/managers/:id', auth, role('admin'), adminRecoveryLimiter, asyncHandler(async (req, res) => {
  if (!req.user.isOwner) return res.status(403).json({ error: 'هذه العملية للمدير الرئيسي فقط' });
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'معرف المدير غير صحيح' });
  const allowed = new Set(['manage_whatsapp_settings', 'issue_otp']);
  const permissions = Array.isArray(req.body?.permissions) ? [...new Set(req.body.permissions)] : null;
  const isActive = typeof req.body?.isActive === 'boolean' ? req.body.isActive : null;
  const password = typeof req.body?.password === 'string' ? req.body.password : null;
  if (permissions && permissions.some(x => !allowed.has(x))) return res.status(400).json({ error: 'صلاحية غير معروفة' });
  if (password !== null && !validAdminPassword(password)) return res.status(400).json({ error: 'كلمة المرور يجب أن تكون 12 حرفاً على الأقل' });
  const current = await pool.query('SELECT id FROM mesh_admin_users WHERE id=$1', [id]);
  if (!current.rowCount) return res.status(404).json({ error: 'المدير غير موجود' });
  const hash = password ? await bcrypt.hash(password, 12) : null;
  const result = await pool.query(
    `UPDATE mesh_admin_users SET
       permissions = COALESCE($1::text[], permissions),
       is_active = COALESCE($2::boolean, is_active),
       password_hash = COALESCE($3::text, password_hash),
       token_version = CASE WHEN $1::text[] IS NOT NULL OR $2::boolean = FALSE OR $3::text IS NOT NULL THEN token_version + 1 ELSE token_version END,
       updated_at = NOW()
     WHERE id=$4
     RETURNING id, username, permissions, is_active, updated_at`,
    [permissions, isActive, hash, id]
  );
  await audit(adminActorId(req), 'admin_manager_updated', id, { permissions, isActive, passwordChanged: !!password });
  res.json({ ok: true, manager: result.rows[0] });
}));

const getWhatsAppConfig = async () => {
  const result = await pool.query(
    `SELECT setting_key, setting_value FROM mesh_settings
     WHERE setting_key IN ('whatsapp_otp_enabled','whatsapp_otp_template','whatsapp_otp_language')`
  );
  const values = Object.fromEntries(result.rows.map(x => [x.setting_key, x.setting_value]));
  const envReady = !!(process.env.WHATSAPP_PHONE_NUMBER_ID && process.env.WHATSAPP_ACCESS_TOKEN &&
    process.env.WHATSAPP_API_VERSION && /^v\d+\.\d+$/.test(process.env.WHATSAPP_API_VERSION));
  const masterSwitchAllows = String(process.env.WHATSAPP_ENABLED || 'false').toLowerCase() === 'true';
  return { enabled: values.whatsapp_otp_enabled === 'true' && masterSwitchAllows, template: values.whatsapp_otp_template || '',
    language: values.whatsapp_otp_language || 'ar', configured: envReady && !!values.whatsapp_otp_template };
};

app.get('/api/admin/whatsapp/settings', auth, role('admin'), asyncHandler(async (req, res) => {
  const config = await getWhatsAppConfig();
  res.json({ ...config, secretsConfigured: !!(process.env.WHATSAPP_ACCESS_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID) });
}));

app.put('/api/admin/whatsapp/settings', auth, role('admin'), asyncHandler(async (req, res) => {
  const enabled = req.body?.enabled === true;
  const template = clean(req.body?.template, 100);
  const language = clean(req.body?.language || 'ar', 20);
  if (!/^[a-zA-Z0-9_]+$/.test(template) && template !== '') return res.status(400).json({ error: 'اسم قالب واتساب غير صالح' });
  if (enabled && (String(process.env.WHATSAPP_ENABLED || 'false').toLowerCase() !== 'true' || !template ||
      !process.env.WHATSAPP_PHONE_NUMBER_ID || !process.env.WHATSAPP_ACCESS_TOKEN ||
      !/^v\d+\.\d+$/.test(process.env.WHATSAPP_API_VERSION || ''))) {
    return res.status(400).json({ error: 'لا يمكن تشغيل الإرسال قبل ضبط متغيرات WhatsApp Business والقالب المعتمد في Render' });
  }
  await pool.query(`INSERT INTO mesh_settings(setting_key,setting_value) VALUES
    ('whatsapp_otp_enabled',$1),('whatsapp_otp_template',$2),('whatsapp_otp_language',$3)
    ON CONFLICT(setting_key) DO UPDATE SET setting_value=EXCLUDED.setting_value`,
    [String(enabled), template, language]);
  await audit(adminActorId(req), 'whatsapp_otp_settings_updated', null, { enabled, template, language });
  res.json({ ok: true, ...(await getWhatsAppConfig()) });
}));

async function sendWhatsAppOtp(phone, code) {
  const config = await getWhatsAppConfig();
  if (!config.enabled) return { status: 'manual', reason: 'disabled' };
  if (!config.configured) return { status: 'failed', reason: 'not_configured' };
  const recipient = String(phone || '').replace(/[\s()-]/g, '');
  if (!/^\+[1-9]\d{7,14}$/.test(recipient)) return { status: 'failed', reason: 'invalid_phone' };
  const url = `https://graph.facebook.com/${process.env.WHATSAPP_API_VERSION}/${process.env.WHATSAPP_PHONE_NUMBER_ID}/messages`;
  const response = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.WHATSAPP_ACCESS_TOKEN}`, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(15000),
    body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to: recipient,
      type: 'template', template: { name: config.template, language: { code: config.language },
        components: [{ type: 'body', parameters: [{ type: 'text', text: code }] }] } })
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    console.error('WhatsApp OTP delivery failed:', response.status, payload?.error?.code || 'provider_error');
    return { status: 'failed', reason: 'provider_rejected' };
  }
  return { status: 'sent', messageId: payload?.messages?.[0]?.id || null };
}

app.get('/api/admin/otp-eligible-accounts', auth, role('admin'), asyncHandler(async (req, res) => {
  const result = await pool.query(`SELECT id, full_name, phone, role FROM mesh_accounts
    WHERE status='active' AND lifecycle_state='open' ORDER BY full_name LIMIT 500`);
  res.json({ accounts: result.rows });
}));

/* Admin approval policies */
app.get('/api/admin/approval-policies', auth, role('admin'), asyncHandler(async (req, res) => {
  const policies = await getApprovalPolicies();
  res.json({
    policies, automaticVerificationReady: false,
    notice: 'الاعتماد التلقائي لن يفعّل الحساب قبل ربط نظام التحقق الآلي من الوثائق.'
  });
}));

app.put('/api/admin/approval-policies', auth, role('admin'), asyncHandler(async (req, res) => {
  const passenger = req.body?.passenger;
  const driver = req.body?.driver;
  if (!['manual', 'automatic'].includes(passenger) || !['manual', 'automatic'].includes(driver)) {
    return res.status(400).json({ error: 'اختر سياسة صحيحة لكل نوع حساب' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO mesh_settings(setting_key, setting_value, updated_at)
       VALUES ('passenger_approval_mode',$1,NOW()), ('driver_approval_mode',$2,NOW())
       ON CONFLICT (setting_key) DO UPDATE
       SET setting_value = EXCLUDED.setting_value, updated_at = NOW()`,
      [passenger, driver]
    );
    await client.query('COMMIT');
    await audit(adminActorId(req), 'approval_policies_updated', null, { passenger, driver });
    res.json({
      ok: true, policies: { passenger, driver }, automaticVerificationReady: false,
      notice: 'تم حفظ الإعدادات. التفعيل التلقائي ينتظر ربط التحقق الآلي من الوثائق.'
    });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}));

/* Admin-only live map: fresh GPS points from active drivers, no public exposure. */
app.get('/api/admin/operations/driver-locations', auth, role('admin'), asyncHandler(async (req,res)=>{
 const result=await pool.query(`
 SELECT a.id,a.full_name,d.car_type,d.latitude,d.longitude,d.location_updated_at,
 CASE WHEN EXISTS(SELECT 1 FROM mesh_trips t WHERE t.driver_id=a.id AND t.status IN ('requested','accepted','arrived','in_progress')) THEN 'busy' ELSE 'available' END availability
 FROM mesh_accounts a JOIN mesh_driver_profiles d ON d.account_id=a.id
 WHERE a.role='driver' AND a.status='active' AND a.lifecycle_state='open'
 AND d.is_off_duty=FALSE AND d.latitude BETWEEN -90 AND 90 AND d.longitude BETWEEN -180 AND 180
 AND d.location_updated_at>NOW()-INTERVAL '3 minutes'
 ORDER BY d.location_updated_at DESC LIMIT 200
 `);
 res.set('Cache-Control','no-store');res.json({drivers:result.rows});
}));

/* Administration overview */
app.get('/api/admin/overview', auth, role('admin'), asyncHandler(async (req, res) => {
  const result = await pool.query(`
    SELECT
      (SELECT COUNT(*) FROM mesh_accounts WHERE role = 'passenger') passengers,
      (SELECT COUNT(*) FROM mesh_accounts WHERE role = 'driver') drivers,
      (SELECT COUNT(*) FROM mesh_accounts WHERE role = 'driver' AND status = 'active') active_drivers,
      (SELECT COUNT(*) FROM mesh_accounts WHERE status = 'pending' AND lifecycle_state = 'open') pending_accounts,
      (SELECT COUNT(*) FROM mesh_accounts WHERE lifecycle_state = 'open' AND status = 'active'
        AND last_activity_at < NOW() - INTERVAL '6 months') inactive_accounts,
      (SELECT COUNT(*) FROM mesh_accounts WHERE lifecycle_state = 'suspended') suspended_accounts,
      (SELECT COUNT(*) FROM mesh_accounts WHERE lifecycle_state = 'closed') closed_accounts,
      (SELECT COUNT(*) FROM mesh_trips) trips,
      (SELECT COUNT(*) FROM mesh_driver_vehicles WHERE status = 'pending') pending_vehicles
  `);
  res.json({ overview: result.rows[0] });
}));

/* Private identity-document review: administrator-only metadata and streamed object retrieval. */
app.get('/api/admin/accounts/:id/documents', auth, role('admin'), asyncHandler(async (req,res)=>{
  const accountId=Number(req.params.id);
  if(!Number.isSafeInteger(accountId)||accountId<1)return res.status(400).json({error:'معرف الحساب غير صحيح'});
  const found=await pool.query('SELECT id FROM mesh_accounts WHERE id=$1',[accountId]);
  if(!found.rowCount)return res.status(404).json({error:'الحساب غير موجود'});
  const [result,legacy]=await Promise.all([
    pool.query('SELECT id,document_type,file_name,content_type,size_bytes,created_at FROM mesh_identity_documents WHERE account_id=$1 ORDER BY document_type,id',[accountId]),
    pool.query('SELECT id,document_type,file_name,mime_type AS content_type,size_bytes,created_at FROM mesh_registration_documents WHERE account_id=$1 ORDER BY document_type,id',[accountId])
  ]);
  res.json({documents:result.rows,legacyDocuments:legacy.rows,legacyRequiresReupload:legacy.rowCount>0});
}));
app.get('/api/admin/documents/:id', auth, role('admin'), asyncHandler(async(req,res)=>{
  const id=Number(req.params.id);
  if(!Number.isSafeInteger(id)||id<1)return res.status(400).json({error:'معرف المستند غير صحيح'});
  const found=await pool.query('SELECT object_key,content_type,file_name FROM mesh_identity_documents WHERE id=$1',[id]);
  if(!found.rowCount)return res.status(404).json({error:'المستند غير موجود'});
  const object=await identityStorage.get(found.rows[0].object_key);
  const bytes=await object.Body.transformToByteArray();
  res.set({'Content-Type':found.rows[0].content_type,'Content-Length':String(bytes.length),'Content-Disposition':'inline','Cache-Control':'private, no-store, max-age=0','X-Content-Type-Options':'nosniff'});
  res.end(Buffer.from(bytes));
}));


/* Upload missing identity documents for existing pending legacy accounts. */
app.post('/api/admin/accounts/:id/documents', auth, role('admin'), asyncHandler(async (req,res)=>{
  const accountId=Number(req.params.id);
  if(!Number.isSafeInteger(accountId)||accountId<1)return res.status(400).json({error:'معرف الحساب غير صحيح'});
  const account=await pool.query(
    `SELECT id,role,status,lifecycle_state,verification_status FROM mesh_accounts WHERE id=$1`,[accountId]
  );
  if(!account.rowCount)return res.status(404).json({error:'الحساب غير موجود'});
  const row=account.rows[0];
  if(row.lifecycle_state!=='open'||!(['pending','rejected'].includes(row.status)||(row.status==='active'&&['pending_review','awaiting_documents'].includes(row.verification_status))))
    return res.status(409).json({error:'رفع المستندات متاح للطلبات المعلقة أو للحسابات النشطة التي تنتظر مراجعة وثائقها فقط'});
  let documents;
  try { documents=identityStorage.prepare(req.body?.documents,row.role,{allowPartial:true}); }
  catch(error){return res.status(400).json({error:error.message});}
  if(!identityStorage.configured)return res.status(503).json({error:'تخزين مستندات الهوية غير مفعّل'});
  const required=row.role==='driver'
    ? ['national_id_front','national_id_back','vehicle_documents','driver_selfie','vehicle_photo']
    : ['national_id_front','national_id_back'];
  const uploaded=[];
  const client=await pool.connect();
  let commitAttempted=false;
  try{
    await client.query('BEGIN');
    const locked=await client.query("SELECT id FROM mesh_accounts WHERE id=$1 AND lifecycle_state='open' AND (status IN ('pending','rejected') OR (status='active' AND verification_status IN ('pending_review','awaiting_documents'))) FOR UPDATE",[accountId]);
    if(!locked.rowCount){await client.query('ROLLBACK');return res.status(409).json({error:'تغيرت حالة الحساب؛ أعد تحميل الصفحة'});}
    const existing=await client.query('SELECT document_type FROM mesh_identity_documents WHERE account_id=$1',[accountId]);
    const present=new Set(existing.rows.map(x=>x.document_type));
    if(documents.some(d=>present.has(d.type))){await client.query('ROLLBACK');return res.status(409).json({error:'يوجد مستند من النوع نفسه؛ لا يمكن استبداله بهذه العملية'});}
    for(const doc of documents){
      const objectKey=await identityStorage.put(accountId,doc);
      uploaded.push(objectKey);
      await client.query(
        `INSERT INTO mesh_identity_documents(account_id,document_type,object_key,file_name,content_type,size_bytes)
         VALUES($1,$2,$3,$4,$5,$6)`,
        [accountId,doc.type,objectKey,doc.fileName,doc.contentType,doc.body.length]
      );
    }
    const merged=new Set([...present,...documents.map(d=>d.type)]);
    const complete=required.every(type=>merged.has(type));
    await client.query(
      `UPDATE mesh_accounts SET verification_status=$2,updated_at=NOW() WHERE id=$1`,
      [accountId,complete?'documents_submitted':'awaiting_documents']
    );
    commitAttempted=true;
    await client.query('COMMIT');
    try{await audit(adminActorId(req),'identity_documents_added',accountId,{count:documents.length,complete});}
    catch(error){console.error('Identity document audit failed after commit:',error.message);}
    return res.status(201).json({ok:true,documentCount:merged.size,documentsComplete:complete});
  }catch(error){
    if(!commitAttempted){
      let rollbackConfirmed=false;
      try{
        await client.query('ROLLBACK');
        rollbackConfirmed=true;
      }catch(rollbackError){
        console.error('Legacy document rollback outcome uncertain; R2 objects retained:',rollbackError.message);
      }
      if(rollbackConfirmed) await Promise.allSettled(uploaded.map(identityStorage.remove));
    }else{
      console.error('Legacy document commit outcome uncertain; R2 objects retained:',error.message);
    }
    throw error;
  }finally{client.release();}
}));

/* Administration accounts */
app.get('/api/admin/accounts', auth, role('admin'), asyncHandler(async (req, res) => {
  const result = await pool.query(`
    SELECT a.id, a.national_id, a.full_name, a.phone, a.role, a.status,
      a.approval_mode, a.verification_status, a.created_at,
      a.last_activity_at, a.lifecycle_state, a.closed_at, a.closure_reason,
      (a.lifecycle_state = 'open' AND a.status = 'active'
        AND a.last_activity_at < NOW() - INTERVAL '6 months') AS is_inactive,
      d.car_type, d.car_model, d.car_color, d.plate_number,
      d.registration_number, d.wallet_balance,
      (SELECT COUNT(*) FROM mesh_identity_documents docs WHERE docs.account_id=a.id) AS document_count,
      (SELECT COUNT(*) FROM mesh_registration_documents legacy_docs WHERE legacy_docs.account_id=a.id) AS legacy_document_count
    FROM mesh_accounts a
    LEFT JOIN mesh_driver_profiles d ON d.account_id = a.id
    ORDER BY a.created_at DESC
  `);
  res.json({ accounts: result.rows });
}));

/* Administration: review replacement vehicles. */
app.get('/api/admin/vehicles/pending', auth, role('admin'), asyncHandler(async (req, res) => {
  const result = await pool.query(
    `SELECT v.*, a.full_name AS driver_name, a.phone AS driver_phone, a.status AS account_status,
      a.lifecycle_state
     FROM mesh_driver_vehicles v JOIN mesh_accounts a ON a.id = v.driver_id
     WHERE v.status = 'pending' AND a.lifecycle_state = 'open'
     ORDER BY v.submitted_at ASC LIMIT 200`
  );
  res.json({ vehicles: result.rows });
}));

app.patch('/api/admin/vehicles/:id/decision', auth, role('admin'), asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  const decision = clean(req.body?.decision, 20);
  const reason = clean(req.body?.reason, 500);
  if (!Number.isSafeInteger(id) || id < 1 || !['approve','reject'].includes(decision)) {
    return res.status(400).json({ error: 'بيانات القرار غير صحيحة' });
  }
  if (decision === 'reject' && reason.length < 3) {
    return res.status(400).json({ error: 'اكتب سبب رفض السيارة' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query(
      `SELECT v.*, a.status AS account_status, a.lifecycle_state
       FROM mesh_driver_vehicles v JOIN mesh_accounts a ON a.id = v.driver_id
       WHERE v.id = $1 FOR UPDATE OF v, a`, [id]
    );
    if (!found.rowCount || found.rows[0].status !== 'pending') {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'طلب السيارة غير موجود أو تمت مراجعته' });
    }
    const v = found.rows[0];
    if (v.lifecycle_state !== 'open' || v.account_status !== 'active') {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'حساب السائق غير نشط أو غير معتمد' });
    }
    if (decision === 'approve') {
      await client.query(
        `UPDATE mesh_driver_vehicles SET is_current = FALSE, status = 'replaced'
         WHERE driver_id = $1 AND is_current = TRUE`, [v.driver_id]
      );
      await client.query(
        `UPDATE mesh_driver_vehicles SET status = 'approved', is_current = TRUE,
           reviewed_at = NOW(), review_reason = NULL WHERE id = $1`, [id]
      );
      await client.query(
        `UPDATE mesh_driver_profiles SET car_type=$1, car_model=$2, car_color=$3,
           plate_number=$4, registration_number=$5, vehicle_image_url=$6, is_off_duty=TRUE
         WHERE account_id=$7`,
        [v.car_type, v.car_model, v.car_color, v.plate_number, v.registration_number,
         v.vehicle_image_url, v.driver_id]
      );
    } else {
      await client.query(
        `UPDATE mesh_driver_vehicles SET status = 'rejected', is_current = FALSE,
           reviewed_at = NOW(), review_reason = $2 WHERE id = $1`, [id, reason]
      );
    }
    await client.query(
      `INSERT INTO mesh_audit_logs(actor_id, action, target_id, details)
       VALUES ($1, $2, $3, $4::jsonb)`,
      [adminActorId(req), decision === 'approve' ? 'driver_vehicle_approved' : 'driver_vehicle_rejected',
       v.driver_id, JSON.stringify({ vehicleRequestId: id, reason: decision === 'reject' ? reason : null })]
    );
    await client.query('COMMIT');
    res.json({ ok: true, message: decision === 'approve' ? 'تم اعتماد السيارة الجديدة' : 'تم رفض طلب السيارة' });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}));

/* Account lifecycle: inactivity is computed from last_activity_at, not a destructive status change. */
app.patch('/api/admin/accounts/:id/lifecycle', auth, role('admin'), asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  const action = clean(req.body?.action, 30);
  const reason = clean(req.body?.reason, 1000);
  const confirmation = clean(req.body?.confirmation, 30);
  if (!Number.isSafeInteger(id) || id < 1 || !['suspend', 'reactivate', 'close'].includes(action)) {
    return res.status(400).json({ error: 'بيانات العملية غير صحيحة' });
  }
  if (['suspend', 'close'].includes(action) && reason.length < 3) {
    return res.status(400).json({ error: 'أدخل سبباً واضحاً للعملية' });
  }
  if (action === 'close' && confirmation !== 'CLOSE') {
    return res.status(400).json({ error: 'تأكيد إغلاق الحساب غير مكتمل' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query(
      `SELECT id, role, status, lifecycle_state FROM mesh_accounts WHERE id = $1 FOR UPDATE`, [id]
    );
    if (!found.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'الحساب غير موجود' });
    }
    const account = found.rows[0];
    if (account.lifecycle_state === 'anonymized') {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'تم إخفاء البيانات الشخصية لهذا الحساب ولا يمكن تعديل حالته' });
    }

    let updated;
    if (action === 'suspend') {
      if (account.lifecycle_state !== 'open') {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'الحساب ليس في الحالة النشطة' });
      }
      updated = await client.query(
        `UPDATE mesh_accounts SET lifecycle_state = 'suspended',
           status_before_block = status, status = 'blocked', updated_at = NOW()
         WHERE id = $1 RETURNING id, status, lifecycle_state`, [id]
      );
      if (account.role === 'driver') {
        await client.query('UPDATE mesh_driver_profiles SET is_off_duty = TRUE WHERE account_id = $1', [id]);
      }
      await client.query('DELETE FROM mesh_otp_requests WHERE account_id = $1', [id]);
      await client.query(
        `INSERT INTO mesh_audit_logs(actor_id, action, target_id, details)
         VALUES ($1, 'account_suspended', $2, $3::jsonb)`, [adminActorId(req), id, JSON.stringify({ reason })]
      );
    } else if (action === 'reactivate') {
      if (account.lifecycle_state !== 'suspended') {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'يمكن إعادة تفعيل الحسابات الموقوفة مؤقتاً فقط' });
      }
      updated = await client.query(
        `UPDATE mesh_accounts SET lifecycle_state = 'open',
           status = COALESCE(status_before_block, 'active'), status_before_block = NULL,
           last_activity_at = NOW(), updated_at = NOW()
         WHERE id = $1 RETURNING id, status, lifecycle_state`, [id]
      );
      await client.query(
        `INSERT INTO mesh_audit_logs(actor_id, action, target_id, details)
         VALUES ($1, 'account_reactivated', $2, '{}'::jsonb)`, [adminActorId(req), id]
      );
    } else {
      if (['closed', 'anonymized'].includes(account.lifecycle_state)) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'الحساب مغلق مسبقاً' });
      }
      updated = await client.query(
        `UPDATE mesh_accounts SET lifecycle_state = 'closed', status = 'blocked',
           closed_at = NOW(), closure_reason = $2, updated_at = NOW()
         WHERE id = $1 RETURNING id, status, lifecycle_state`, [id, reason]
      );
      if (account.role === 'driver') {
        await client.query('UPDATE mesh_driver_profiles SET is_off_duty = TRUE WHERE account_id = $1', [id]);
      }
      await client.query('DELETE FROM mesh_otp_requests WHERE account_id = $1', [id]);
      await client.query(
        `INSERT INTO mesh_audit_logs(actor_id, action, target_id, details)
         VALUES ($1, 'account_closed', $2, $3::jsonb)`, [adminActorId(req), id, JSON.stringify({ reason })]
      );
    }
    await client.query('COMMIT');
    res.json({ ok: true, account: updated.rows[0] });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}));

/* Final privacy deletion: anonymize PII and profiles while retaining trip/account references. */
app.post('/api/admin/accounts/:id/anonymize', auth, role('admin'), adminRecoveryLimiter, asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  const reason = clean(req.body?.reason, 1000);
  const currentPassword = String(req.body?.currentPassword || '');
  let identityKeysToDelete = [];
  const confirmation = clean(req.body?.confirmation, 30);
  if (!Number.isSafeInteger(id) || id < 1 || reason.length < 3 || confirmation !== 'DELETE') {
    return res.status(400).json({ error: 'تأكد من المعرف والسبب واكتب DELETE للتأكيد' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const admin = await client.query(
      'SELECT password_hash FROM mesh_admin_auth WHERE id = 1 FOR UPDATE'
    );
    if (!admin.rowCount || !await bcrypt.compare(currentPassword, admin.rows[0].password_hash)) {
      await client.query('ROLLBACK');
      return res.status(401).json({ error: 'كلمة مرور المدير الحالية غير صحيحة' });
    }
    const found = await client.query(
      `SELECT id, lifecycle_state FROM mesh_accounts WHERE id = $1 FOR UPDATE`, [id]
    );
    if (!found.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'الحساب غير موجود' });
    }
    if (found.rows[0].lifecycle_state !== 'closed') {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'يجب إغلاق الحساب أولاً قبل حذف بياناته نهائياً' });
    }

    const identityRows = await client.query('SELECT object_key FROM mesh_identity_documents WHERE account_id=$1 FOR UPDATE', [id]);
    identityKeysToDelete = identityRows.rows.map(row => row.object_key);
    const legacyIdentityRows = await client.query('SELECT id FROM mesh_registration_documents WHERE account_id=$1 FOR UPDATE', [id]);
    const legacyIdentityDocumentCount = legacyIdentityRows.rowCount;
    for (const objectKey of identityKeysToDelete) {
      await client.query('INSERT INTO mesh_r2_deletion_queue(object_key) VALUES($1) ON CONFLICT(object_key) DO NOTHING',[objectKey]);
    }
    await client.query('DELETE FROM mesh_identity_documents WHERE account_id=$1', [id]);
    await client.query('DELETE FROM mesh_registration_documents WHERE account_id=$1', [id]);
    await client.query('DELETE FROM mesh_otp_requests WHERE account_id = $1', [id]);
    // Remove all personal vehicle records; keep the driver financial profile and passenger debt ledger.
    await client.query('DELETE FROM mesh_driver_vehicles WHERE driver_id = $1', [id]);
    await client.query(
      `UPDATE mesh_driver_profiles SET car_type = '[محذوف]', car_model = '[محذوف]',
         car_color = '[محذوف]', plate_number = '[محذوف]', registration_number = '[محذوف]',
         vehicle_image_url = NULL, is_off_duty = TRUE
       WHERE account_id = $1`, [id]
    );
    await client.query(
      `UPDATE mesh_accounts SET national_id = NULL, full_name = 'حساب محذوف', phone = '',
         lifecycle_state = 'anonymized', anonymized_at = NOW(), anonymization_reason = 'تم تنفيذ الحذف النهائي بواسطة الإدارة',
         closure_reason = 'تم إغلاق الحساب قبل الحذف النهائي',
         status = 'blocked', status_before_block = NULL, updated_at = NOW()
       WHERE id = $1`, [id]
    );
    await client.query(
      `INSERT INTO mesh_audit_logs(actor_id, action, target_id, details)
       VALUES ($1, 'account_personal_data_anonymized', $2, $3::jsonb)`,
      [adminActorId(req), id, JSON.stringify({ reason: 'final_personal_data_erasure', tripsRetained: true, accountReferenceRetained: true, financialProfileRetained: true, legacyIdentityDocumentCount })]
    );
    await client.query('COMMIT');
    processR2DeletionQueue(50).catch(error => console.error('R2 cleanup queued for background retry:', error.message));
    res.json({
      ok: true,
      message: 'تم حذف بيانات الهوية والاتصال وسجلات المركبات ورموز الدخول من الحساب. أُدرجت صور الهوية الخاصة في طابور الحذف الآمن مع إعادة المحاولة تلقائياً عند تعذر الحذف. حُفظت الأرصدة والالتزامات المالية وسجل الرحلات والتدقيق.',
      retained: ['سجل الرحلات والمبالغ والحالات', 'مرجع الحساب الداخلي اللازم للعلاقات', 'الأرصدة والالتزامات المالية', 'سجل التدقيق']
    });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}));

/* Admin issues one-time code */
app.post('/api/admin/accounts/:id/issue-code', auth, role('admin'), adminRecoveryLimiter, asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'معرف غير صحيح' });
  const client = await pool.connect();
  let account;
  let code;
  try {
    await client.query('BEGIN');
    const found = await client.query(
      `SELECT id, role, status, phone FROM mesh_accounts WHERE id=$1 FOR UPDATE`, [id]
    );
    if (!found.rowCount) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'الحساب غير موجود' }); }
    account = found.rows[0];
    if (account.status !== 'active') { await client.query('ROLLBACK'); return res.status(403).json({ error: 'اعتمد الحساب أولاً' }); }
    await client.query(`UPDATE mesh_otp_requests SET used_at=COALESCE(used_at,NOW()) WHERE account_id=$1 AND used_at IS NULL`, [id]);
    code = String(crypto.randomInt(100000, 1000000));
    const hash = await bcrypt.hash(code, 12);
    await client.query(`INSERT INTO mesh_otp_requests(account_id,otp_hash,expires_at)
      VALUES($1,$2,NOW()+INTERVAL '5 minutes')`, [id, hash]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK'); throw error;
  } finally { client.release(); }

  let delivery;
  try { delivery = await sendWhatsAppOtp(account.phone, code); }
  catch (error) { console.error('WhatsApp OTP delivery error:', error.message); delivery = { status: 'failed', reason: 'network_error' }; }
  await audit(adminActorId(req), 'issue_code', id, { delivery: delivery.status });
  if (delivery.status === 'sent') return res.json({ ok: true, delivery: 'sent', expiresInSeconds: 300,
    message: 'تم إرسال رمز التفعيل عبر واتساب. الرمز صالح لمدة 5 دقائق.' });
  return res.json({ ok: true, delivery: delivery.status, reason: delivery.reason || null,
    code, expiresInSeconds: 300,
    message: delivery.status === 'manual' ? 'الإرسال التلقائي متوقف؛ سلّم الرمز يدوياً.' : 'تعذر الإرسال عبر واتساب؛ سلّم الرمز يدوياً.' });
}));

/* Admin changes driver status. Keep account state, vehicle activation, and audit atomic. */
app.patch('/api/admin/drivers/:id/status', auth, role('admin'), asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  const status = clean(req.body?.status, 20);
  if (!Number.isSafeInteger(id) || id < 1 || !['active', 'rejected', 'blocked'].includes(status)) {
    return res.status(400).json({ error: 'بيانات غير صحيحة' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query(
      "SELECT id, role, lifecycle_state FROM mesh_accounts WHERE id=$1 FOR UPDATE", [id]
    );
    if (!found.rowCount || found.rows[0].role !== 'driver') {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'السائق غير موجود' });
    }
    if (found.rows[0].lifecycle_state !== 'open') {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'لا يمكن اعتماد حساب موقوف أو مغلق' });
    }
    if (status === 'active') {
      const docs = await client.query(
        'SELECT document_type FROM mesh_identity_documents WHERE account_id=$1', [id]
      );
      const types = new Set(docs.rows.map(x => x.document_type));
      if (!['national_id_front','national_id_back','vehicle_documents','driver_selfie','vehicle_photo'].every(x => types.has(x))) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'لا يمكن اعتماد السائق قبل استلام جميع مستندات الهوية والسيارة' });
      }
    }
    const result = await client.query(
      `UPDATE mesh_accounts SET status=$1,
         verification_status=CASE WHEN $1='active' THEN 'verified' WHEN $1='rejected' THEN 'rejected' ELSE verification_status END,
         updated_at=NOW()
       WHERE id=$2 AND role='driver' AND lifecycle_state='open'
       RETURNING id,status,verification_status`, [status, id]
    );
    if (!result.rowCount) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'تغيرت حالة الحساب؛ أعد المحاولة' });
    }
    if (status !== 'active') {
      await client.query('UPDATE mesh_driver_profiles SET is_off_duty=TRUE WHERE account_id=$1', [id]);
    } else {
      await client.query(
        `INSERT INTO mesh_driver_vehicles
         (driver_id,car_type,car_model,car_color,plate_number,registration_number,vehicle_image_url,status,is_current)
         SELECT account_id,car_type,car_model,car_color,plate_number,registration_number,
           vehicle_image_url,'approved',TRUE
         FROM mesh_driver_profiles WHERE account_id=$1
         AND NOT EXISTS (SELECT 1 FROM mesh_driver_vehicles WHERE driver_id=$1 AND is_current=TRUE)`, [id]
      );
    }
    await client.query(
      `INSERT INTO mesh_audit_logs(actor_id,action,target_id,details)
       VALUES($1,'driver_status',$2,$3::jsonb)`,
      [adminActorId(req), id, JSON.stringify({ status })]
    );
    await client.query('COMMIT');
    res.json({ ok: true, account: result.rows[0] });
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch (rollbackError) {
      console.error('Driver status rollback failed:', rollbackError.message);
    }
    throw error;
  } finally { client.release(); }
}));

/* Admin changes passenger status. Account state and audit are committed together. */
app.patch('/api/admin/passengers/:id/status', auth, role('admin'), asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  const status = clean(req.body?.status, 20);
  if (!Number.isSafeInteger(id) || id < 1 || !['active', 'blocked', 'rejected'].includes(status)) {
    return res.status(400).json({ error: 'بيانات غير صحيحة' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query(
      "SELECT id,role,lifecycle_state FROM mesh_accounts WHERE id=$1 FOR UPDATE", [id]
    );
    if (!found.rowCount || found.rows[0].role !== 'passenger') {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'الراكب غير موجود' });
    }
    if (found.rows[0].lifecycle_state !== 'open') {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'لا يمكن اعتماد حساب موقوف أو مغلق' });
    }
    if (status === 'active') {
      const docs = await client.query(
        'SELECT document_type FROM mesh_identity_documents WHERE account_id=$1', [id]
      );
      const types = new Set(docs.rows.map(x => x.document_type));
      if (!types.has('national_id_front') || !types.has('national_id_back')) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'لا يمكن اعتماد الراكب قبل استلام صورتي الهوية' });
      }
    }
    const result = await client.query(
      `UPDATE mesh_accounts SET status=$1,
         verification_status=CASE WHEN $1='active' THEN 'verified' WHEN $1='rejected' THEN 'rejected' ELSE verification_status END,
         updated_at=NOW()
       WHERE id=$2 AND role='passenger' AND lifecycle_state='open'
       RETURNING id,status,verification_status`, [status, id]
    );
    if (!result.rowCount) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'تغيرت حالة الحساب؛ أعد المحاولة' });
    }
    await client.query(
      `INSERT INTO mesh_audit_logs(actor_id,action,target_id,details)
       VALUES($1,'passenger_status',$2,$3::jsonb)`,
      [adminActorId(req), id, JSON.stringify({ status })]
    );
    await client.query('COMMIT');
    res.json({ ok: true, account: result.rows[0] });
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch (rollbackError) {
      console.error('Passenger status rollback failed:', rollbackError.message);
    }
    throw error;
  } finally { client.release(); }
}));

/* Administration trips */
app.get('/api/admin/commission',auth,role('admin'),asyncHandler(async(req,res)=>{const r=await pool.query("SELECT setting_value FROM mesh_settings WHERE setting_key='fixed_commission_amount'");res.json({amount:Number(r.rows[0]?.setting_value||0)});}));
app.put('/api/admin/commission',auth,role('admin'),asyncHandler(async(req,res)=>{const amount=Number(req.body?.amount);if(!Number.isFinite(amount)||amount<0||amount>1000000)return res.status(400).json({error:'مبلغ العمولة غير صحيح'});await pool.query("INSERT INTO mesh_settings(setting_key,setting_value,updated_at) VALUES('fixed_commission_amount',$1,NOW()) ON CONFLICT(setting_key) DO UPDATE SET setting_value=EXCLUDED.setting_value,updated_at=NOW()",[String(amount)]);await audit(adminActorId(req),'fixed_commission_updated',null,{amount});res.json({ok:true,amount});}));

app.get('/api/admin/trips', auth, role('admin'), asyncHandler(async (req, res) => {
  const result = await pool.query(`
    SELECT t.*, p.full_name AS passenger_name, d.full_name AS driver_name
    FROM mesh_trips t
    JOIN mesh_accounts p ON p.id = t.passenger_id
    LEFT JOIN mesh_accounts d ON d.id = t.driver_id
    ORDER BY t.created_at DESC LIMIT 500
  `);
  res.json({ trips: result.rows });
}));

/* Administration audit log */
app.get('/api/admin/audit', auth, role('admin'), asyncHandler(async (req, res) => {
  const result = await pool.query(
    `SELECT * FROM mesh_audit_logs ORDER BY created_at DESC LIMIT 500`
  );
  res.json({ logs: result.rows });
}));

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.use((err, req, res, next) => {
  console.error('API error:', err.message);
  if (res.headersSent) return next(err);
  res.status(err.message === 'Origin not allowed' ? 403 : 500).json({
    error: err.message === 'Origin not allowed'
      ? 'المصدر غير مسموح'
      : 'حدث خطأ داخلي في الخادم'
  });
});

(async () => {
  try {
    await initDb();
    const rateLimitCleanup = setInterval(() => {
      pool.query("DELETE FROM mesh_rate_limit_counters WHERE reset_at < NOW() - INTERVAL '24 hours'")
        .catch(error => console.error('Rate-limit counter cleanup failed:', error.message));
    }, 60 * 60 * 1000);
    rateLimitCleanup.unref();
    const r2Cleanup = setInterval(() => {
      processR2DeletionQueue(20).catch(error => console.error('R2 deletion queue worker failed:', error.message));
    }, 60 * 1000);
    r2Cleanup.unref();
    processR2DeletionQueue(20).catch(error => console.error('Initial R2 deletion queue run failed:', error.message));
    const messageCleanup = setInterval(() => {
      pool.query('DELETE FROM mesh_trip_messages WHERE expires_at <= NOW()').catch(error => console.error('Temporary chat cleanup failed:', error.message));
    }, 60 * 60 * 1000);
    messageCleanup.unref();
    app.listen(PORT, '0.0.0.0', () => {
      console.log(`Meshwari API listening on ${PORT}`);
    });
  } catch (error) {
    console.error('Database startup failed:', error);
    process.exit(1);
  }
})();
