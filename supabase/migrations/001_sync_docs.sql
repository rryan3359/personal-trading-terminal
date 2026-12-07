-- 001_sync_docs.sql — Personal Trading Terminal cross-device sync.
--
-- One row per sync document (key TEXT PK, value JSONB = a SyncEnvelope
-- { v: 1, updated_at: <client ms>, data: <the localStorage value> }).
-- Single-user app: the ONLY writer/reader is the Next.js server, using
-- the service_role key (server-side only, never in the browser),
-- reached through /api/sync/* which the app's proxy gates behind the
-- ptt_session HMAC cookie. No browser ever talks to Supabase directly.
--
-- RLS: enabled with NO permissive policies, so anon and authenticated
-- get nothing (RLS deny-by-default). Grants are also revoked
-- explicitly as a second layer. service_role bypasses RLS by design
-- and is the only role the server uses.
--
-- How to apply: Supabase Dashboard → SQL Editor → paste this file
-- (it is short, one run) → Run. Verify with the checks at the bottom.
-- See SYNC_DESIGN.md (batch dir) for the full design.
--
-- NOTE on feeding this through the browser: long SQL pasted via the
-- browser can corrupt in transit (2026-11-26: a UUID off by one char,
-- a line merged into another statement). Before running: compare the
-- pasted text's line count against this file (68 lines total) and
-- eyeball the key/policy names. After running: check the table exists
-- and RLS is enabled (queries below).

create table if not exists public.sync_docs (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

comment on table public.sync_docs is
  'Cross-device sync documents (one row per key: drawings, watchlists, appearance, favorites, toolbar). Single-user: only the Next.js server (service_role, via /api/sync/* behind the ptt_session HMAC gate) reads/writes. RLS denies anon/authenticated; see SYNC_DESIGN.md.';

alter table public.sync_docs enable row level security;

-- Defense in depth: even if RLS were disabled, these roles hold no
-- grants on the table. (No GRANT is needed for service_role: it
-- bypasses RLS by design.)
revoke all on public.sync_docs from anon, authenticated;

-- Verification (run after the migration):
-- 1. Table + RLS on:
--      select tablename, rowsecurity from pg_tables
--        where schemaname = 'public' and tablename = 'sync_docs';
--    -> one row, rowsecurity = t.
-- 2. No permissive policies (deny-by-default):
--      select policyname from pg_policies
--        where schemaname = 'public' and tablename = 'sync_docs';
--    -> zero rows.
-- 3. Direct REST access is denied for the anon key (RLS filters
--    everything — an empty array, not an error):
--      curl -s -H "apikey: <ANON_KEY>" \
--           -H "Authorization: Bearer <ANON_KEY>" \
--           "https://<PROJECT_REF>.supabase.co/rest/v1/sync_docs?select=key"
--    -> []
--    Same request with the service_role key -> rows (after the app
--    has synced once).
-- 4. Round-trip via the service_role key (proves write path):
--      curl -s -X POST \
--        -H "apikey: <SERVICE_ROLE_KEY>" \
--        -H "Authorization: Bearer <SERVICE_ROLE_KEY>" \
--        -H "Content-Type: application/json" \
--        -H "Prefer: resolution=merge-duplicates,return=representation" \
--        -d '[{"key":"_ping","value":{"v":1,"updated_at":0,"data":null}}]' \
--        "https://<PROJECT_REF>.supabase.co/rest/v1/sync_docs?on_conflict=key"
--    -> one row back; then delete it the same way (DELETE with
--    ?key=eq._ping) and confirm the table is empty again.
