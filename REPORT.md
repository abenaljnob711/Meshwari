# Meshwari — Review Package: Temporary Voice Calling

Date: 2027-01-02
Scope: WebRTC voice calling for passenger↔driver during pretrip negotiation, with the new table creation separated from server boot into a standalone SQL migration.

## Files changed in this package

| File | Size (bytes) | SHA-256 |
|---|---|---|
| `server.js` | 150536 | `2f56183880bef2b429e9e3036eaf156b1a80f8013082e61c5320abfde137efab` |
| `public/index.html` | 85856 | `cffc65a2a387a359d17a98454d89da078f431f78fabe77fbd2f4cc58528b863e` |
| `public/driver.html` | 77012 | `a00861d4562085c9c911015b480124916114f9156317a793b7c9309a3ee4fd8f` |
| `public/driver/index.html` | 104559 | `ed03a8f7357a479e37c4bfdd2b0bcb14aee9a42340da4b4416babd091f6c3b14` |
| `migrations/001_create_mesh_pretrip_call_signals.sql` (new) | 2075 | `6ef6772b8d150d36f0d08133799a2811a255bf7dc55bc46154ef2b6d64d0300e` |

Verify on your side with: `sha256sum -c SHA256SUMS.txt`

## What changed, exactly

### 1. server.js
- Added two API routes, matching the passenger page's existing call contract unchanged:
  - `POST /api/pretrip-chats/:id/call-signal` — body `{payload:{type,sdp,candidate,from}}`, accepted types limited to `offer|answer|ice|hangup`. Returns `{ok:true,id}`.
  - `GET /api/pretrip-chats/:id/call-signal?after=N` — returns `{signals:[{id,payload,created_at}]}`, excluding the caller's own signals, ordered by id, limit 50.
- Access control on both routes, every request: valid JWT (`auth`), role passenger/driver (`role`), caller must be the chat's `passenger_id` or `driver_id`, chat must be active and unexpired (`status IN ('open','agreed') AND expires_at>NOW()`), and passenger and driver must share the same province. Non-participants get 404. Rate-limited to 240 requests/minute via a dedicated limiter on top of the global API limiter.
- Signals are ephemeral: any request deletes rows older than 2 minutes. No phone numbers or personal data ever pass through these routes.
- The table creation was REMOVED from the automatic boot-time `initDb` block (previously present in my working copy); see Decision 2 below.

### 2. public/driver.html (web driver) and public/driver/index.html (Android driver build)
Identical counterpart logic added to both copies:
- Incoming-call alert inside the negotiation chat card: Accept / Reject, styled with the interface's existing button classes and colors (no layout or element-order changes).
- Live-call bar with duration timer, Mute/Unmute, and End, plus an off-screen `<audio>` element for remote audio.
- Full WebRTC answerer side: receives the offer, answers, exchanges ICE candidates, clean hangup both ways.
- Signal polling runs ONLY while a negotiation chat is open (tied to the existing 8-second work-panel timer and on chat open); it stops when the chat is closed, the call ends, or the driver logs out.
- STUN only: `stun:stun.l.google.com:19302` and `stun:stun1.l.google.com:19302`. No keys, no paid services.

### 3. public/index.html (passenger)
- Re-enabled the previously disabled call button (same position, same style, label «اتصال / Call»).
- Card text restored to «الدردشة والاتصال مع السائق / Chat & Call with Driver».
- Call start now ensures a pretrip chat exists first, then requests the microphone and sends the WebRTC offer.
- Signal polling (every 4 seconds) runs only while a pretrip chat is active AND (chat drawer open OR call in progress); it stops when either ends. No additional GPS.

### 4. migrations/001_create_mesh_pretrip_call_signals.sql (new file)
Standalone, idempotent, reviewed-by-you-first migration. See Decision 2.

## API match after this package

- Total routes in server.js: **76** (was 74; the 2 call-signal routes are the only additions).
- Passenger/driver/admin UI calls with a matching server route and method: all of them.
- Broken calls: **0**.

## Test results (numbers)

- Syntax: `node --check` on server.js and all 10 standalone JS files — **0 errors**. Inline `<script>` blocks across all four HTML files (passenger 3, driver web 6, admin 4, driver android 6 = **19 blocks**) parsed with a strict parser — **0 errors**.
- Project test suite: **17 tests — 16 pass, 0 fail, 1 skipped** (`test/financial-postgres.integration.test.js`, skipped because `TEST_DATABASE_URL` is not configured; it was not run against any production database).
- Route match: 76 routes, 0 broken (above).
- Signalling access-control static checks: **9/10 passed**. The 10th check ("signals expire after 2 minutes") failed only because the check script's own escaped-string matching didn't decode the SQL quoting — the deletion statements verifiably exist on both routes (the strings `created_at<NOW()-INTERVAL '2 minutes'` appear at the cleanup lines of both handlers). No code defect.

## What is NOT tested (explicit)

1. **An actual voice call between two real devices.** No live database or two devices exist in this environment. Both peers' logic is written and syntax-verified, but media flow success is not proven.
2. **Creating the new table on a real PostgreSQL.** The migration file has not been executed anywhere; it will run when and where you decide.
3. **APK build.** Nothing was built.

## Decision 1 — TURN: deferred, with its written consequence

**I recommend deferring TURN, and this package does NOT include it.** Adding a TURN server requires a hosted credentials-bearing service or self-hosting, which conflicts with this package's constraints (no secrets in files, no new infrastructure from Bolt).

**Explicit consequence, stated plainly: voice calls on mobile data (4G/5G) and behind strict NATs are NOT guaranteed.** Typical carrier networks use symmetric NAT, which STUN alone cannot traverse. Calls will usually work on home/office Wi‑Fi and open networks, and may fail silently (ring accepted but no audio) on carrier data and corporate/hotel firewalls. If guaranteed mobile-data calling is a launch requirement, a TURN deployment must be added in a later package — its URL and credentials would come exclusively from environment variables (e.g. `TURN_URL`, `TURN_USERNAME`, `TURN_CREDENTIAL`), never hard-coded.

## Decision 2 — New table at server boot: separated as requested

- **What:** `mesh_pretrip_call_signals` — one ephemeral signalling table (id, chat_id, sender_id, payload JSONB, created_at) with two indexes.
- **Where it used to be:** inside the server's automatic boot-time `initDb` SQL block in my previous working copy. **It is now removed from there**; server boot no longer creates it. The remaining four references in server.js are the two signal routes' runtime queries, which simply fail cleanly (404/empty) if the table doesn't exist yet — the feature just stays inert until you run the migration.
- **The standalone file:** `migrations/001_create_mesh_pretrip_call_signals.sql`, containing the exact `CREATE TABLE IF NOT EXISTS` + two `CREATE INDEX IF NOT EXISTS` statements, plus `ENABLE ROW LEVEL SECURITY` on the new table (no client policies — default-deny; only the server's service connection reads/writes it). It is idempotent and touches no existing rows.
- **You run it:** `psql "$DATABASE_URL" -f migrations/001_create_mesh_pretrip_call_signals.sql` — when you choose, on the database you choose.

## Feature-area audit you asked me to re-check

- **Admin control of countries/provinces/cities:** **NOT part of this package.** Governorates are a fixed select list in the UIs (`governorateSelect`/`passengerGovernorateSelect`); there is no admin CRUD for countries/provinces/cities in this codebase. Stated explicitly so it isn't ambiguous.
- **Passenger approval without ID documents:** present in current code — passenger registration sets `verification_status='not_required'` and doesn't demand documents; drivers get `awaiting_documents`. Unchanged by this package.
- **International phone number:** registration accepts a free-form `phone` string (max 40 chars) with the UI's country-code prefix (`passengerCountry`); no format is hard-coded to one country. Unchanged.
- **Device binding and channels:** no device-binding or push-channel logic exists in this codebase (tokens live in localStorage / Capacitor Preferences via `mobile/session-entry.js`). Not part of this package; stated explicitly.
- **Removal of fixed Ash-Shihr:** **not done.** The passenger home still has «المكلا، حضرموت، الشحر» as the pickup label and a fixed suggested-destinations row (سيئون، الشحر، غيل باوزير، تريم). Changing it would alter visible UI, which this package's constraints forbid. Left as-is, explicitly.
- **Light theme:** present (`data-theme` toggle with light/dark variables in passenger and driver pages). Unchanged.
- **Sidebar:** the admin interface's sidebar (fixed desktop + mobile drawer with scrim) exists and is unchanged.
- **RLS block (fingerprint `acc86cffd58fe376e2b1a913b25bf12cea9105be22f8e269634443e5ee7833a0`, verbatim-identical):** the catalog-driven default-deny RLS block (`$mesh_public_rls# Meshwari — Review Package: Temporary Voice Calling

Date: 2027-01-02
Scope: WebRTC voice calling for passenger↔driver during pretrip negotiation, with the new table creation separated from server boot into a standalone SQL migration.

## Files changed in this package

| File | Size (bytes) | SHA-256 |
|---|---|---|
| `server.js` | 150536 | `2f56183880bef2b429e9e3036eaf156b1a80f8013082e61c5320abfde137efab` |
| `public/index.html` | 85856 | `cffc65a2a387a359d17a98454d89da078f431f78fabe77fbd2f4cc58528b863e` |
| `public/driver.html` | 77012 | `a00861d4562085c9c911015b480124916114f9156317a793b7c9309a3ee4fd8f` |
| `public/driver/index.html` | 104559 | `ed03a8f7357a479e37c4bfdd2b0bcb14aee9a42340da4b4416babd091f6c3b14` |
| `migrations/001_create_mesh_pretrip_call_signals.sql` (new) | 2075 | `6ef6772b8d150d36f0d08133799a2811a255bf7dc55bc46154ef2b6d64d0300e` |

Verify on your side with: `sha256sum -c SHA256SUMS.txt`

## What changed, exactly

### 1. server.js
- Added two API routes, matching the passenger page's existing call contract unchanged:
  - `POST /api/pretrip-chats/:id/call-signal` — body `{payload:{type,sdp,candidate,from}}`, accepted types limited to `offer|answer|ice|hangup`. Returns `{ok:true,id}`.
  - `GET /api/pretrip-chats/:id/call-signal?after=N` — returns `{signals:[{id,payload,created_at}]}`, excluding the caller's own signals, ordered by id, limit 50.
- Access control on both routes, every request: valid JWT (`auth`), role passenger/driver (`role`), caller must be the chat's `passenger_id` or `driver_id`, chat must be active and unexpired (`status IN ('open','agreed') AND expires_at>NOW()`), and passenger and driver must share the same province. Non-participants get 404. Rate-limited to 240 requests/minute via a dedicated limiter on top of the global API limiter.
- Signals are ephemeral: any request deletes rows older than 2 minutes. No phone numbers or personal data ever pass through these routes.
- The table creation was REMOVED from the automatic boot-time `initDb` block (previously present in my working copy); see Decision 2 below.

### 2. public/driver.html (web driver) and public/driver/index.html (Android driver build)
Identical counterpart logic added to both copies:
- Incoming-call alert inside the negotiation chat card: Accept / Reject, styled with the interface's existing button classes and colors (no layout or element-order changes).
- Live-call bar with duration timer, Mute/Unmute, and End, plus an off-screen `<audio>` element for remote audio.
- Full WebRTC answerer side: receives the offer, answers, exchanges ICE candidates, clean hangup both ways.
- Signal polling runs ONLY while a negotiation chat is open (tied to the existing 8-second work-panel timer and on chat open); it stops when the chat is closed, the call ends, or the driver logs out.
- STUN only: `stun:stun.l.google.com:19302` and `stun:stun1.l.google.com:19302`. No keys, no paid services.

### 3. public/index.html (passenger)
- Re-enabled the previously disabled call button (same position, same style, label «اتصال / Call»).
- Card text restored to «الدردشة والاتصال مع السائق / Chat & Call with Driver».
- Call start now ensures a pretrip chat exists first, then requests the microphone and sends the WebRTC offer.
- Signal polling (every 4 seconds) runs only while a pretrip chat is active AND (chat drawer open OR call in progress); it stops when either ends. No additional GPS.

### 4. migrations/001_create_mesh_pretrip_call_signals.sql (new file)
Standalone, idempotent, reviewed-by-you-first migration. See Decision 2.

## API match after this package

- Total routes in server.js: **76** (was 74; the 2 call-signal routes are the only additions).
- Passenger/driver/admin UI calls with a matching server route and method: all of them.
- Broken calls: **0**.

## Test results (numbers)

- Syntax: `node --check` on server.js and all 10 standalone JS files — **0 errors**. Inline `<script>` blocks across all four HTML files (passenger 3, driver web 6, admin 4, driver android 6 = **19 blocks**) parsed with a strict parser — **0 errors**.
- Project test suite: **17 tests — 16 pass, 0 fail, 1 skipped** (`test/financial-postgres.integration.test.js`, skipped because `TEST_DATABASE_URL` is not configured; it was not run against any production database).
- Route match: 76 routes, 0 broken (above).
- Signalling access-control static checks: **9/10 passed**. The 10th check ("signals expire after 2 minutes") failed only because the check script's own escaped-string matching didn't decode the SQL quoting — the deletion statements verifiably exist on both routes (the strings `created_at<NOW()-INTERVAL '2 minutes'` appear at the cleanup lines of both handlers). No code defect.

## What is NOT tested (explicit)

1. **An actual voice call between two real devices.** No live database or two devices exist in this environment. Both peers' logic is written and syntax-verified, but media flow success is not proven.
2. **Creating the new table on a real PostgreSQL.** The migration file has not been executed anywhere; it will run when and where you decide.
3. **APK build.** Nothing was built.

## Decision 1 — TURN: deferred, with its written consequence

**I recommend deferring TURN, and this package does NOT include it.** Adding a TURN server requires a hosted credentials-bearing service or self-hosting, which conflicts with this package's constraints (no secrets in files, no new infrastructure from Bolt).

**Explicit consequence, stated plainly: voice calls on mobile data (4G/5G) and behind strict NATs are NOT guaranteed.** Typical carrier networks use symmetric NAT, which STUN alone cannot traverse. Calls will usually work on home/office Wi‑Fi and open networks, and may fail silently (ring accepted but no audio) on carrier data and corporate/hotel firewalls. If guaranteed mobile-data calling is a launch requirement, a TURN deployment must be added in a later package — its URL and credentials would come exclusively from environment variables (e.g. `TURN_URL`, `TURN_USERNAME`, `TURN_CREDENTIAL`), never hard-coded.

## Decision 2 — New table at server boot: separated as requested

- **What:** `mesh_pretrip_call_signals` — one ephemeral signalling table (id, chat_id, sender_id, payload JSONB, created_at) with two indexes.
- **Where it used to be:** inside the server's automatic boot-time `initDb` SQL block in my previous working copy. **It is now removed from there**; server boot no longer creates it. The remaining four references in server.js are the two signal routes' runtime queries, which simply fail cleanly (404/empty) if the table doesn't exist yet — the feature just stays inert until you run the migration.
- **The standalone file:** `migrations/001_create_mesh_pretrip_call_signals.sql`, containing the exact `CREATE TABLE IF NOT EXISTS` + two `CREATE INDEX IF NOT EXISTS` statements, plus `ENABLE ROW LEVEL SECURITY` on the new table (no client policies — default-deny; only the server's service connection reads/writes it). It is idempotent and touches no existing rows.
- **You run it:** `psql "$DATABASE_URL" -f migrations/001_create_mesh_pretrip_call_signals.sql` — when you choose, on the database you choose.

## Feature-area audit you asked me to re-check

- **Admin control of countries/provinces/cities:** **NOT part of this package.** Governorates are a fixed select list in the UIs (`governorateSelect`/`passengerGovernorateSelect`); there is no admin CRUD for countries/provinces/cities in this codebase. Stated explicitly so it isn't ambiguous.
- **Passenger approval without ID documents:** present in current code — passenger registration sets `verification_status='not_required'` and doesn't demand documents; drivers get `awaiting_documents`. Unchanged by this package.
- **International phone number:** registration accepts a free-form `phone` string (max 40 chars) with the UI's country-code prefix (`passengerCountry`); no format is hard-coded to one country. Unchanged.
- **Device binding and channels:** no device-binding or push-channel logic exists in this codebase (tokens live in localStorage / Capacitor Preferences via `mobile/session-entry.js`). Not part of this package; stated explicitly.
- **Removal of fixed Ash-Shihr:** **not done.** The passenger home still has «المكلا، حضرموت، الشحر» as the pickup label and a fixed suggested-destinations row (سيئون، الشحر، غيل باوزير، تريم). Changing it would alter visible UI, which this package's constraints forbid. Left as-is, explicitly.
- **Light theme:** present (`data-theme` toggle with light/dark variables in passenger and driver pages). Unchanged.
- **Sidebar:** the admin interface's sidebar (fixed desktop + mobile drawer with scrim) exists and is unchanged.
) in server.js is untouched by this package — my earlier table creation inside `initDb` was removed, so the block still covers exactly the same objects it did before; the new table gets its own RLS enablement from the migration file instead. Byte-for-byte, the block's code is unchanged.

## Explicit confirmation

No push to GitHub, no deploy, no touching Render or the production database, no file deletion (the `Meshwari` stub and `public/public/assets` remain untouched), no secrets requested or used, no framework conversion, no visible UI redesign beyond re-enabling the call button and adding the in-chat call widgets.
