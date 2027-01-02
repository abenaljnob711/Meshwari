-- ============================================================
-- Meshwari — Manual migration 001: WebRTC call signalling table
-- ============================================================
-- WHY: The voice-call feature (implemented in this package) needs an
-- ephemeral signalling table exchanged between the two participants of a
-- pretrip negotiation chat. Per review decision, database changes must live
-- in a standalone reviewed SQL file — NOT auto-executed at server boot.
--
-- HOW TO RUN (when YOU decide, on the database YOU choose):
--   psql "$DATABASE_URL" -f migrations/001_create_mesh_pretrip_call_signals.sql
--
-- SAFE TO RUN MULTIPLE TIMES (idempotent): uses IF NOT EXISTS throughout.
-- No data is read, modified or deleted; it only creates one new table and
-- two indexes. Existing tables and rows are untouched.
-- ============================================================

CREATE TABLE IF NOT EXISTS mesh_pretrip_call_signals (
  id BIGSERIAL PRIMARY KEY,
  chat_id BIGINT NOT NULL REFERENCES mesh_pretrip_chats(id) ON DELETE CASCADE,
  sender_id BIGINT NOT NULL REFERENCES mesh_accounts(id) ON DELETE CASCADE,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Ordering scan for GET ?after=<id> polling on a chat.
CREATE INDEX IF NOT EXISTS mesh_pretrip_call_signals_chat_idx
  ON mesh_pretrip_call_signals(chat_id, id);

-- Supports periodic cleanup of signals older than 2 minutes.
CREATE INDEX IF NOT EXISTS mesh_pretrip_call_signals_expiry_idx
  ON mesh_pretrip_call_signals(created_at);

-- Row Level Security: the table is only ever accessed by server.js through
-- the service connection, which bypasses RLS. Deny everything for client
-- roles so no anon/authenticated caller can touch call signals directly.
ALTER TABLE mesh_pretrip_call_signals ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='mesh_pretrip_call_signals') THEN
    -- No policies are created: default-deny for all client roles.
    NULL;
  END IF;
END $$;
