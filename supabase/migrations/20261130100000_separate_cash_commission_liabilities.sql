-- Keep cash commission liabilities separate from the driver's actual wallet funds.
-- Restore the outstanding debt amount previously deducted from balance by the
-- earlier implementation, then constrain withdrawable funds to balance minus debt.
BEGIN;
ALTER TABLE public.mesh_driver_wallet_accounts
  ADD COLUMN commission_debt_balance NUMERIC(12,2) NOT NULL DEFAULT 0
  CHECK (commission_debt_balance >= 0);

WITH outstanding AS (
  SELECT t.driver_id,l.currency_code,
         GREATEST(SUM(
           CASE
             WHEN l.entry_type='cash_commission_debt' THEN l.amount
             WHEN l.entry_type='adjustment'
               AND l.metadata->>'reason'='driver_commission_cash_received' THEN -l.amount
             ELSE 0
           END
         ),0)::NUMERIC(12,2) AS debt
  FROM public.mesh_trip_financial_ledger l
  JOIN public.mesh_trips t ON t.id=l.trip_id
  WHERE l.entry_type='cash_commission_debt'
     OR (l.entry_type='adjustment'
         AND l.metadata->>'reason'='driver_commission_cash_received')
  GROUP BY t.driver_id,l.currency_code
)
UPDATE public.mesh_driver_wallet_accounts w
SET balance=w.balance+o.debt,
    commission_debt_balance=o.debt,
    updated_at=NOW()
FROM outstanding o
WHERE w.driver_id=o.driver_id AND w.currency_code=o.currency_code
  AND o.debt>0;

ALTER TABLE public.mesh_driver_wallet_accounts
  ADD CONSTRAINT mesh_driver_wallet_accounts_withdrawable_after_debt
  CHECK (withdrawable_balance <= GREATEST(balance-commission_debt_balance,0))
  NOT VALID;
ALTER TABLE public.mesh_driver_wallet_accounts
  VALIDATE CONSTRAINT mesh_driver_wallet_accounts_withdrawable_after_debt;
COMMIT;
