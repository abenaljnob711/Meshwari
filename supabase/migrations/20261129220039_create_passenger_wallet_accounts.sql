-- Add a currency-isolated passenger wallet without migrating ambiguous legacy debt.
BEGIN;
CREATE TABLE mesh_passenger_wallet_accounts (
  id BIGSERIAL PRIMARY KEY,
  passenger_id BIGINT NOT NULL REFERENCES mesh_passenger_profiles(account_id),
  currency_code VARCHAR(3) NOT NULL CHECK (currency_code ~ '^[A-Z]{3}$'),
  balance NUMERIC(12,2) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(passenger_id,currency_code)
);
CREATE TABLE mesh_passenger_wallet_transactions (
  id BIGSERIAL PRIMARY KEY,
  passenger_id BIGINT NOT NULL REFERENCES mesh_passenger_profiles(account_id),
  amount NUMERIC(12,2) NOT NULL CHECK (amount <> 0),
  balance_after NUMERIC(12,2) NOT NULL,
  transaction_type VARCHAR(40) NOT NULL CHECK (transaction_type IN ('top_up','trip_payment','refund','adjustment')),
  currency_code VARCHAR(3) NOT NULL CHECK (currency_code ~ '^[A-Z]{3}$'),
  description TEXT NOT NULL,
  reference_key VARCHAR(160) NOT NULL UNIQUE,
  created_by VARCHAR(80) NOT NULL DEFAULT 'system',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX mesh_passenger_wallet_transactions_idx
  ON mesh_passenger_wallet_transactions(passenger_id,created_at DESC);
ALTER TABLE mesh_passenger_wallet_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE mesh_passenger_wallet_transactions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON mesh_passenger_wallet_accounts,mesh_passenger_wallet_transactions
  FROM PUBLIC,anon,authenticated;
COMMIT;