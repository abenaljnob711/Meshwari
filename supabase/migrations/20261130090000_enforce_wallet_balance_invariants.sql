-- Enforce non-negative wallet balances and prevent withdrawable funds
-- from exceeding the driver's total wallet balance.
ALTER TABLE public.mesh_driver_wallet_accounts
  ADD CONSTRAINT mesh_driver_wallet_accounts_balance_nonnegative
  CHECK (balance >= 0) NOT VALID;
ALTER TABLE public.mesh_driver_wallet_accounts
  ADD CONSTRAINT mesh_driver_wallet_accounts_withdrawable_nonnegative
  CHECK (withdrawable_balance >= 0) NOT VALID;
ALTER TABLE public.mesh_driver_wallet_accounts
  ADD CONSTRAINT mesh_driver_wallet_accounts_withdrawable_lte_balance
  CHECK (withdrawable_balance <= balance) NOT VALID;
ALTER TABLE public.mesh_passenger_wallet_accounts
  ADD CONSTRAINT mesh_passenger_wallet_accounts_balance_nonnegative
  CHECK (balance >= 0) NOT VALID;

ALTER TABLE public.mesh_driver_wallet_accounts
  VALIDATE CONSTRAINT mesh_driver_wallet_accounts_balance_nonnegative;
ALTER TABLE public.mesh_driver_wallet_accounts
  VALIDATE CONSTRAINT mesh_driver_wallet_accounts_withdrawable_nonnegative;
ALTER TABLE public.mesh_driver_wallet_accounts
  VALIDATE CONSTRAINT mesh_driver_wallet_accounts_withdrawable_lte_balance;
ALTER TABLE public.mesh_passenger_wallet_accounts
  VALIDATE CONSTRAINT mesh_passenger_wallet_accounts_balance_nonnegative;
