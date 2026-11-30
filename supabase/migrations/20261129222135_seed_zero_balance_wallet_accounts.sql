-- Create zero-balance currency wallets for existing open accounts.
-- Deliberately does not import legacy wallet/debt fields with unknown currency.
BEGIN;
INSERT INTO public.mesh_driver_wallet_accounts(driver_id,currency_code,balance,withdrawable_balance)
SELECT d.account_id,
       COALESCE((SELECT upper(setting_value) FROM public.mesh_settings WHERE setting_key='default_currency'),'YER'),
       0,0
FROM public.mesh_driver_profiles d
JOIN public.mesh_accounts a ON a.id=d.account_id
WHERE a.lifecycle_state='open'
  AND a.status='active'
ON CONFLICT(driver_id,currency_code) DO NOTHING;

INSERT INTO public.mesh_passenger_wallet_accounts(passenger_id,currency_code,balance)
SELECT p.account_id,
       COALESCE((SELECT upper(setting_value) FROM public.mesh_settings WHERE setting_key='default_currency'),'YER'),
       0
FROM public.mesh_passenger_profiles p
JOIN public.mesh_accounts a ON a.id=p.account_id
WHERE a.lifecycle_state='open'
  AND a.status='active'
ON CONFLICT(passenger_id,currency_code) DO NOTHING;
COMMIT;