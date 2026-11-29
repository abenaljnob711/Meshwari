-- Meshwari financial ledger foundation.
-- No historical wallet or trip balance is rewritten by this migration.
BEGIN;

ALTER TABLE mesh_trips ADD COLUMN IF NOT EXISTS payment_method VARCHAR(20);
ALTER TABLE mesh_trips ADD COLUMN IF NOT EXISTS currency_code VARCHAR(3);
DO $ BEGIN
  ALTER TABLE mesh_trips ADD CONSTRAINT mesh_trips_currency_code_check
    CHECK (currency_code IS NULL OR currency_code ~ '^[A-Z]{3}
ALTER TABLE mesh_trips ADD COLUMN IF NOT EXISTS commission_rate_snapshot NUMERIC(5,2);
ALTER TABLE mesh_trips ADD COLUMN IF NOT EXISTS settlement_recorded_at TIMESTAMPTZ;
DO $$ BEGIN
  ALTER TABLE mesh_trips ADD CONSTRAINT mesh_trips_payment_method_check
    CHECK (payment_method IS NULL OR payment_method IN ('cash','electronic'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE mesh_trips ADD CONSTRAINT mesh_trips_commission_rate_check
    CHECK (commission_rate_snapshot IS NULL OR commission_rate_snapshot BETWEEN 0 AND 100);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS mesh_trip_financial_ledger (
  id BIGSERIAL PRIMARY KEY,
  trip_id BIGINT NOT NULL REFERENCES mesh_trips(id),
  entry_type VARCHAR(40) NOT NULL CHECK (entry_type IN ('cash_commission_debt','electronic_commission','fare_collected','driver_payout','refund','adjustment')),
  amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  currency_code VARCHAR(3) NOT NULL CHECK (currency_code ~ '^[A-Z]{3}
  reference_key VARCHAR(160) NOT NULL UNIQUE,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by VARCHAR(80) NOT NULL DEFAULT 'system',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS mesh_trip_financial_ledger_trip_idx
  ON mesh_trip_financial_ledger(trip_id, created_at);

CREATE TABLE IF NOT EXISTS mesh_driver_wallet_transactions (
  id BIGSERIAL PRIMARY KEY,
  driver_id BIGINT NOT NULL REFERENCES mesh_driver_profiles(account_id),
  amount NUMERIC(12,2) NOT NULL CHECK (amount <> 0),
  balance_after NUMERIC(12,2) NOT NULL,
  transaction_type VARCHAR(40) NOT NULL,
  description TEXT NOT NULL,
  reference_key VARCHAR(160) NOT NULL UNIQUE,
  created_by VARCHAR(80) NOT NULL DEFAULT 'system',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS mesh_driver_wallet_transactions_driver_idx
  ON mesh_driver_wallet_transactions(driver_id, created_at DESC);

ALTER TABLE mesh_trip_financial_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE mesh_driver_wallet_transactions ENABLE ROW LEVEL SECURITY;

COMMIT;
),
  reference_key VARCHAR(160) NOT NULL UNIQUE,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by VARCHAR(80) NOT NULL DEFAULT 'system',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS mesh_trip_financial_ledger_trip_idx
  ON mesh_trip_financial_ledger(trip_id, created_at);

CREATE TABLE IF NOT EXISTS mesh_driver_wallet_transactions (
  id BIGSERIAL PRIMARY KEY,
  driver_id BIGINT NOT NULL REFERENCES mesh_driver_profiles(account_id),
  amount NUMERIC(12,2) NOT NULL CHECK (amount <> 0),
  balance_after NUMERIC(12,2) NOT NULL,
  transaction_type VARCHAR(40) NOT NULL,
  description TEXT NOT NULL,
  reference_key VARCHAR(160) NOT NULL UNIQUE,
  created_by VARCHAR(80) NOT NULL DEFAULT 'system',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS mesh_driver_wallet_transactions_driver_idx
  ON mesh_driver_wallet_transactions(driver_id, created_at DESC);

ALTER TABLE mesh_trip_financial_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE mesh_driver_wallet_transactions ENABLE ROW LEVEL SECURITY;

COMMIT;
);
EXCEPTION WHEN duplicate_object THEN NULL; END $;
ALTER TABLE mesh_trips ADD COLUMN IF NOT EXISTS commission_rate_snapshot NUMERIC(5,2);
ALTER TABLE mesh_trips ADD COLUMN IF NOT EXISTS settlement_recorded_at TIMESTAMPTZ;
DO $$ BEGIN
  ALTER TABLE mesh_trips ADD CONSTRAINT mesh_trips_payment_method_check
    CHECK (payment_method IS NULL OR payment_method IN ('cash','electronic'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE mesh_trips ADD CONSTRAINT mesh_trips_commission_rate_check
    CHECK (commission_rate_snapshot IS NULL OR commission_rate_snapshot BETWEEN 0 AND 100);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS mesh_trip_financial_ledger (
  id BIGSERIAL PRIMARY KEY,
  trip_id BIGINT NOT NULL REFERENCES mesh_trips(id),
  entry_type VARCHAR(40) NOT NULL CHECK (entry_type IN ('cash_commission_debt','electronic_commission','fare_collected','driver_payout','refund','adjustment')),
  amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  currency_code VARCHAR(3) NOT NULL CHECK (currency_code ~ '^[A-Z]{3}
  reference_key VARCHAR(160) NOT NULL UNIQUE,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by VARCHAR(80) NOT NULL DEFAULT 'system',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS mesh_trip_financial_ledger_trip_idx
  ON mesh_trip_financial_ledger(trip_id, created_at);

CREATE TABLE IF NOT EXISTS mesh_driver_wallet_transactions (
  id BIGSERIAL PRIMARY KEY,
  driver_id BIGINT NOT NULL REFERENCES mesh_driver_profiles(account_id),
  amount NUMERIC(12,2) NOT NULL CHECK (amount <> 0),
  balance_after NUMERIC(12,2) NOT NULL,
  transaction_type VARCHAR(40) NOT NULL,
  description TEXT NOT NULL,
  reference_key VARCHAR(160) NOT NULL UNIQUE,
  created_by VARCHAR(80) NOT NULL DEFAULT 'system',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS mesh_driver_wallet_transactions_driver_idx
  ON mesh_driver_wallet_transactions(driver_id, created_at DESC);

ALTER TABLE mesh_trip_financial_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE mesh_driver_wallet_transactions ENABLE ROW LEVEL SECURITY;

COMMIT;
),
  reference_key VARCHAR(160) NOT NULL UNIQUE,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by VARCHAR(80) NOT NULL DEFAULT 'system',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS mesh_trip_financial_ledger_trip_idx
  ON mesh_trip_financial_ledger(trip_id, created_at);

CREATE TABLE IF NOT EXISTS mesh_driver_wallet_transactions (
  id BIGSERIAL PRIMARY KEY,
  driver_id BIGINT NOT NULL REFERENCES mesh_driver_profiles(account_id),
  amount NUMERIC(12,2) NOT NULL CHECK (amount <> 0),
  balance_after NUMERIC(12,2) NOT NULL,
  transaction_type VARCHAR(40) NOT NULL,
  description TEXT NOT NULL,
  reference_key VARCHAR(160) NOT NULL UNIQUE,
  created_by VARCHAR(80) NOT NULL DEFAULT 'system',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS mesh_driver_wallet_transactions_driver_idx
  ON mesh_driver_wallet_transactions(driver_id, created_at DESC);

ALTER TABLE mesh_trip_financial_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE mesh_driver_wallet_transactions ENABLE ROW LEVEL SECURITY;

COMMIT;
