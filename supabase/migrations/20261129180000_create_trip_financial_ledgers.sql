-- Meshwari financial ledger foundation.
-- Does not rewrite historical trips or wallet balances.
BEGIN;

ALTER TABLE mesh_trips
  ADD COLUMN payment_method VARCHAR(20),
  ADD COLUMN currency_code VARCHAR(3),
  ADD COLUMN commission_rate_snapshot NUMERIC(5,2),
  ADD COLUMN settlement_recorded_at TIMESTAMPTZ;

ALTER TABLE mesh_trips
  ADD CONSTRAINT mesh_trips_payment_method_check
  CHECK (payment_method IS NULL OR payment_method IN ('cash','electronic'));

ALTER TABLE mesh_trips
  ADD CONSTRAINT mesh_trips_currency_code_check
  CHECK (currency_code IS NULL OR (length(currency_code) = 3 AND currency_code = upper(currency_code)));

ALTER TABLE mesh_trips
  ADD CONSTRAINT mesh_trips_commission_rate_check
  CHECK (commission_rate_snapshot IS NULL OR commission_rate_snapshot BETWEEN 0 AND 100);

CREATE TABLE mesh_trip_financial_ledger (
  id BIGSERIAL PRIMARY KEY,
  trip_id BIGINT NOT NULL REFERENCES mesh_trips(id),
  entry_type VARCHAR(40) NOT NULL CHECK (entry_type IN ('cash_commission_debt','electronic_commission','fare_collected','driver_payout','refund','adjustment')),
  amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  currency_code VARCHAR(3) NOT NULL CHECK (length(currency_code) = 3 AND currency_code = upper(currency_code)),
  reference_key VARCHAR(160) NOT NULL UNIQUE,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by VARCHAR(80) NOT NULL DEFAULT 'system',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX mesh_trip_financial_ledger_trip_idx
  ON mesh_trip_financial_ledger(trip_id, created_at);

-- Separate balance per currency; legacy wallet_balance remains untouched because its currency is not proven.
CREATE TABLE mesh_driver_wallet_accounts (
  id BIGSERIAL PRIMARY KEY,
  driver_id BIGINT NOT NULL REFERENCES mesh_driver_profiles(account_id),
  currency_code VARCHAR(3) NOT NULL CHECK (length(currency_code) = 3 AND currency_code = upper(currency_code)),
  balance NUMERIC(12,2) NOT NULL DEFAULT 0,
  withdrawable_balance NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (withdrawable_balance >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(driver_id, currency_code)
);

CREATE TABLE mesh_driver_wallet_transactions (
  id BIGSERIAL PRIMARY KEY,
  driver_id BIGINT NOT NULL REFERENCES mesh_driver_profiles(account_id),
  amount NUMERIC(12,2) NOT NULL CHECK (amount <> 0),
  balance_after NUMERIC(12,2) NOT NULL,
  transaction_type VARCHAR(40) NOT NULL,
  currency_code VARCHAR(3) NOT NULL CHECK (length(currency_code) = 3 AND currency_code = upper(currency_code)),
  description TEXT NOT NULL,
  reference_key VARCHAR(160) NOT NULL UNIQUE,
  created_by VARCHAR(80) NOT NULL DEFAULT 'system',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX mesh_driver_wallet_transactions_driver_idx
  ON mesh_driver_wallet_transactions(driver_id, created_at DESC);

ALTER TABLE mesh_driver_wallet_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE mesh_trip_financial_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE mesh_driver_wallet_transactions ENABLE ROW LEVEL SECURITY;

-- Access is exclusively through the authenticated backend, never the public Data API.
REVOKE ALL ON mesh_driver_wallet_accounts, mesh_trip_financial_ledger, mesh_driver_wallet_transactions FROM PUBLIC, anon, authenticated;

COMMIT;
