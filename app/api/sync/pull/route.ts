/**
 * GET /api/sync/pull — read all sync documents from Supabase.
 *
 * Auth is the proxy: /api/* is gated behind the ptt_session HMAC
 * cookie, so only Ryan can reach this route (401 otherwise). The
 * route itself does no auth — same pattern as the other /api/* routes.
 *
 * 200 { docs: { [key]: SyncEnvelope } } — only keys that exist:
 * the four fixed documents, per-symbol drawings shard rows
 * (`drawings:${source}:${symbol}`), chunk rows for oversized
 * symbols (`drawings:${source}:${symbol}:${index}`), the
 * per-symbol drawings deleted-ids rows
 * (`drawings:${source}:${symbol}:deleted`), the watchlists
 * deleted-ids row (`watchlists:deleted`), and — until migration
 * completes — the legacy single `drawings` row.
 * 503 { error: 'not_configured' } — SUPABASE_URL / service key unset.
 * 502 { error: 'sync_upstream' } — Supabase unreachable / error.
 */

import { connection, NextResponse } from 'next/server';
import { fetchSyncDocs, syncConfigured } from '@/lib/sync-server';

export async function GET() {
  // Explicitly request-time: the response depends on the live
  // Supabase rows, never a prerendered response. (Route handlers
  // that read request properties run at request time under
  // cacheComponents; the connection() call makes that explicit here
  // because this handler otherwise only reads env vars.)
  await connection();

  if (!syncConfigured()) {
    return NextResponse.json({ error: 'not_configured' }, { status: 503 });
  }
  try {
    const docs = await fetchSyncDocs();
    return NextResponse.json({ docs });
  } catch (err) {
    console.error('[ptt] sync pull failed', err);
    return NextResponse.json({ error: 'sync_upstream' }, { status: 502 });
  }
}
