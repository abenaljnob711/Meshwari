-- Auditable manual cash top-up and driver withdrawal requests.
BEGIN;
CREATE TABLE mesh_wallet_funding_requests (
  id BIGSERIAL PRIMARY KEY,
  account_id BIGINT NOT NULL REFERENCES mesh_accounts(id),
  account_role VARCHAR(12) NOT NULL CHECK (account_role IN ('passenger','driver')),
  request_type VARCHAR(20) NOT NULL CHECK (request_type IN ('cash_topup','driver_withdrawal')),
  amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  currency_code VARCHAR(3) NOT NULL CHECK (currency_code ~ '^[A-Z]{3}$'),
  status VARCHAR(12) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  reference_key VARCHAR(160) NOT NULL UNIQUE,
  requester_note TEXT,
  reviewer_note TEXT,
  reviewed_by BIGINT,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK ((account_role='passenger' AND request_type='cash_topup') OR
         (account_role='driver' AND request_type='driver_withdrawal'))
);
CREATE INDEX mesh_wallet_funding_requests_status_idx
  ON mesh_wallet_funding_requests(status,created_at DESC);
CREATE INDEX mesh_wallet_funding_requests_account_idx
  ON mesh_wallet_funding_requests(account_id,created_at DESC);
ALTER TABLE mesh_wallet_funding_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON mesh_wallet_funding_requests FROM PUBLIC,anon,authenticated;
COMMIT;