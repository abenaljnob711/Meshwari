-- Ensure every existing open profile has a zero-balance wallet, including accounts awaiting approval.
-- No legacy monetary values are copied because their currency is not verified.
BEGIN;
INSERT INTO mesh_driver_wallet_accounts(driver_id,currency_code,balance,withdrawable_balance)
SELECT d.account_id,
       COALESCE((SELECT upper(setting_value) FROM mesh_settings WHERE setting_key='default_currency'),'YER'),
       0,0
FROM mesh_driver_profiles d
JOIN mesh_accounts a ON a.id=d.account_id
WHERE a.lifecycle_state='open'
ON CONFLICT(driver_id,currency_code) DO NOTHING;

INSERT INTO mesh_passenger_wallet_accounts(passenger_id,currency_code,balance)
SELECT p.account_id,
       COALESCE((SELECT upper(setting_value) FROM mesh_settings WHERE setting_key='default_currency'),'YER'),
       0
FROM mesh_passenger_profiles p
JOIN mesh_accounts a ON a.id=p.account_id
WHERE a.lifecycle_state='open'
ON CONFLICT(passenger_id,currency_code) DO NOTHING;
COMMIT;
