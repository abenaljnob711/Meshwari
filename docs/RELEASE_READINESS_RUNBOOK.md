# Meshwari release-readiness runbook

This procedure is manual and staging-only. It does not deploy, migrate, or transact against production.

## 1. Live private R2 object test

Add these GitHub Actions repository secrets (Settings → Secrets and variables → Actions):

- `R2_ACCOUNT_ID`
- `R2_ACCESS_KEY_ID`
- `R2_SECRET_ACCESS_KEY`
- `R2_BUCKET_NAME` (the private identity bucket)
- `R2_ENDPOINT` (optional; defaults to the account R2 endpoint)

The token must be scoped only to the intended private bucket with object read/write/delete permissions. Important: GitHub only offers a `workflow_dispatch` workflow for manual execution when that workflow file exists on the repository's default branch. Because PR #54 is still unmerged and must remain unmerged until approval, this workflow cannot yet be manually launched from the Actions UI. Do not merge solely to unlock the test. After an explicitly approved merge, select the workflow and target the staging branch/ref as appropriate. Until then, treat this workflow as prepared but unexecuted. Run **Live release-readiness checks** from Actions with `run_r2=true`. The test writes a synthetic text object under `diagnostics/`, reads it back byte-for-byte, and deletes it. Pass criteria: `ok=true`, `writeRead=true`, `cleanup=deleted`. This does not upload real identity documents and must never use real customer data.

## 2. PostgreSQL staging backup and restore

Add:

- `STAGING_DATABASE_URL`: connection URL for the staging application database.
- `STAGING_DATABASE_ADMIN_URL`: connection URL for the same staging PostgreSQL cluster, using a role allowed to create and drop a disposable database.

Once the workflow is available on the default branch after an approved merge, run **Live release-readiness checks** with `run_postgres_restore=true`. It creates a custom-format `pg_dump`, restores it into a uniquely named disposable database, checks that application tables exist, and drops the disposable database. The dump is kept only on the ephemeral GitHub runner and deleted at job end. This verifies dump/restore mechanics; it is **not** a retained backup policy. Configure a separate encrypted, access-controlled backup destination and retention schedule before launch. Never point either secret at production for this test.

## 3. Wallet and ledger staging acceptance

Use synthetic staging accounts only; never insert test transactions into production. Record evidence for each case:

- Fund wallet, reject invalid amount, and verify one ledger entry and matching balance.
- Withdraw within available funds; reject overdraw and verify rollback leaves balance and ledger unchanged.
- Complete cash trip; verify fare and commission are separate, debt is not represented by a negative wallet balance, and debt is not cleared by passenger fare confirmation.
- Record admin commission receipt; verify only the matching debt is cleared once.
- Repeat requests and run concurrent identical requests; verify idempotency and no duplicate ledger references.
- Reconcile every wallet/currency account against its ledger independently; investigate every non-zero difference.
- Verify each enabled currency's minor-unit scale and rounding rules using documented currency configuration. Do not convert, combine, or silently relabel legacy balances with unknown currency.

Do not mark this section passed until query outputs, test IDs, and reviewer sign-off are attached to the PR.



## 3A. Blocking currency-precision gate (must be resolved before merge)

The current settlement helper and wallet/ledger schema use a fixed two-decimal scale (for example, `NUMERIC(12,2)` and hard-coded minor-unit conversion). A three-letter ISO-style code check is not a currency registry and does not prove that a currency is supported. Therefore:

- Do not enable or accept arbitrary currency codes merely because they match three uppercase letters.
- Before enabling multi-currency settlement, approve an explicit currency registry with each currency's minor-unit scale and rounding rule. Product/finance owners must confirm the actual currencies and rules; do not infer them from the code.
- Apply the same currency scale consistently to trip fares, commission, driver/passenger wallet balances, ledger entries, top-ups, withdrawals, refunds, adjustments, and reconciliation.
- Reject unknown currencies and amounts with excess fractional precision. Never silently round, convert, relabel, or combine historical balances whose currency or scale is unknown.
- Add tests for each approved scale (including zero-, two-, and three-decimal examples where applicable), commission rounding boundaries, and end-to-end wallet/ledger consistency.

**Current status:** blocked. The existing two-decimal helper and `NUMERIC(12,2)` financial columns are not a multi-currency implementation. Keep PR #54 unmerged until the registry, schema strategy, service logic, and tests are implemented and reviewed.

## 4. APK device acceptance and signing

The existing CI APK workflow produces debug APKs. Install each Passenger, Driver, and Admin APK on physical Android devices and record device model, Android version, package ID, install/upgrade result, login/session persistence, logout/revocation, offline/weak-network behavior, GPS/background behavior (driver), notifications, and core flows.

A release APK must be built as a release variant and signed with the project's protected release keystore. Keep the keystore and passwords outside the repository (GitHub encrypted secrets or a secure release workstation); never commit them or print them in logs. Verify each APK with Android `apksigner verify` and preserve the signing certificate fingerprint for future updates. Do not distribute the current debug artifacts as production releases.

## Exit rule

A green workflow is evidence only for the specific checks it executes. Do not merge PR #54, apply production migrations, or deploy to Render until the live R2 check, retained backup policy and restore drill, wallet reconciliation/currency sign-off, and physical-device/release-signing checks are documented and reviewed.
