/**
 * lib/sync-server.ts — server-side Supabase access for cross-device sync.
 *
 * SERVER ONLY. Never import from client components: it reads
 * SUPABASE_SERVICE_ROLE_KEY, which must never reach the browser.
 * The browser only ever talks to /api/sync/*; the proxy gates those
 * routes behind the app's own HMAC session cookie, so only Ryan can
 * reach this module at all.
 *
 * No @supabase/supabase-js dependency: the server talks to PostgREST
 * with plain fetch (select + upsert on one table). That keeps the
 * sync path dependency-free and fully testable against a stub.
 *
 * Env vars (Vercel Production, server-only — NO NEXT_PUBLIC_ prefix):
 *   SUPABASE_URL                e.g. https://xyzcompany.supabase.co
 *   SUPABASE_SERVICE_ROLE_KEY   the service_role key (NOT the anon key)
 * When either is missing the sync routes answer 503 not_configured
 * and the client stays local-only.
 */

import type { SyncDocKey, SyncEnvelope } from '@/lib/sync-merge';

const FETCH_TIMEOUT_MS = 8000;

function baseUrl(): string | null {
  const url = (process.env.SUPABASE_URL ?? '').trim();
  if (url === '') return null;
  return url.replace(/\/+$/, '');
}

function serviceKey(): string | null {
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim();
  return key === '' ? null : key;
}

/** True when the server can reach Supabase. False = sync is off. */
export function syncConfigured(): boolean {
  return baseUrl() !== null && serviceKey() !== null;
}

interface SyncRow {
  key: string;
  value: SyncEnvelope;
  updated_at: string;
}

function restHeaders(): Record<string, string> {
  const key = serviceKey() ?? '';
  return {
    apikey: key,
    Authorization: `Bearer ${key}`,
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
}

function timeoutSignal(): AbortSignal {
  return AbortSignal.timeout(FETCH_TIMEOUT_MS);
}

/**
 * Read every sync_docs row. Returns the envelopes keyed by doc key.
 * Throws on any upstream failure (network, non-2xx, bad JSON) — the
 * route turns that into a 502 without leaking Supabase details.
 */
export async function fetchSyncDocs(): Promise<
  Partial<Record<SyncDocKey, SyncEnvelope>>
> {
  const url = baseUrl();
  if (url === null) throw new Error('supabase not configured');
  const res = await fetch(`${url}/rest/v1/sync_docs?select=key,value`, {
    method: 'GET',
    headers: restHeaders(),
    signal: timeoutSignal(),
  });
  if (!res.ok) {
    throw new Error(`supabase select failed: ${res.status}`);
  }
  const rows = (await res.json()) as unknown;
  if (!Array.isArray(rows)) throw new Error('supabase select: bad shape');
  const out: Partial<Record<SyncDocKey, SyncEnvelope>> = {};
  for (const row of rows) {
    if (
      typeof row !== 'object' ||
      row === null ||
      typeof (row as SyncRow).key !== 'string'
    ) {
      continue;
    }
    const r = row as SyncRow;
    out[r.key as SyncDocKey] = r.value;
  }
  return out;
}

/**
 * Upsert envelopes (one row per doc key). Uses PostgREST upsert with
 * on_conflict=key so a repeated push is idempotent. Sets updated_at
 * from the server clock on every write. Returns the rows as stored.
 */
export async function upsertSyncDocs(
  docs: Partial<Record<SyncDocKey, SyncEnvelope>>,
): Promise<Partial<Record<SyncDocKey, SyncEnvelope>>> {
  const url = baseUrl();
  if (url === null) throw new Error('supabase not configured');
  const rows = Object.entries(docs).map(([key, value]) => ({
    key,
    value,
    updated_at: new Date().toISOString(),
  }));
  if (rows.length === 0) return {};
  const res = await fetch(`${url}/rest/v1/sync_docs?on_conflict=key`, {
    method: 'POST',
    headers: {
      ...restHeaders(),
      Prefer: 'resolution=merge-duplicates,return=representation',
    },
    body: JSON.stringify(rows),
    signal: timeoutSignal(),
  });
  if (!res.ok) {
    throw new Error(`supabase upsert failed: ${res.status}`);
  }
  const saved = (await res.json()) as unknown;
  if (!Array.isArray(saved)) throw new Error('supabase upsert: bad shape');
  const out: Partial<Record<SyncDocKey, SyncEnvelope>> = {};
  for (const row of saved) {
    if (
      typeof row !== 'object' ||
      row === null ||
      typeof (row as SyncRow).key !== 'string'
    ) {
      continue;
    }
    const r = row as SyncRow;
    out[r.key as SyncDocKey] = r.value;
  }
  return out;
}
