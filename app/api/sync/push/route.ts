/**
 * POST /api/sync/push — write sync documents to Supabase.
 *
 * Body: { docs: { [key]: SyncEnvelope } } (one or more of the five
 * sync documents). Each incoming envelope is MERGED on the server
 * with the stored envelope (same rules as the client merge), then
 * upserted — so two devices pushing at once still converge instead
 * of one overwriting the other. Returns the merged envelopes as
 * stored: 200 { docs: { [key]: SyncEnvelope } }.
 *
 * Auth is the proxy (ptt_session HMAC cookie), same as /api/sync/pull.
 *
 * 400 { error: 'bad_request' } — malformed body / unknown key /
 * invalid envelope. 413 { error: 'doc_too_large' } — one doc over
 * 256KB. 503 not_configured, 502 sync_upstream — see pull route.
 */

import { connection, NextResponse, type NextRequest } from 'next/server';
import {
  fetchSyncDocs,
  syncConfigured,
  upsertSyncDocs,
} from '@/lib/sync-server';
import {
  isSyncEnvelope,
  mergeSyncDoc,
  SYNC_DOC_KEYS,
  type SyncDocKey,
  type SyncEnvelope,
} from '@/lib/sync-merge';

const MAX_DOC_BYTES = 256 * 1024;
const MAX_TOTAL_BYTES = 1024 * 1024;

export async function POST(request: NextRequest) {
  // Explicitly request-time: the handler reads the request body.
  await connection();

  if (!syncConfigured()) {
    return NextResponse.json({ error: 'not_configured' }, { status: 503 });
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'bad_request' }, { status: 400 });
  }
  if (
    typeof body !== 'object' ||
    body === null ||
    !('docs' in body)
  ) {
    return NextResponse.json({ error: 'bad_request' }, { status: 400 });
  }
  const docs = (body as { docs: unknown }).docs;
  if (typeof docs !== 'object' || docs === null || Array.isArray(docs)) {
    return NextResponse.json({ error: 'bad_request' }, { status: 400 });
  }
  const incoming: Partial<Record<SyncDocKey, SyncEnvelope>> = {};
  let totalBytes = 0;
  for (const [key, value] of Object.entries(docs)) {
    if (!(SYNC_DOC_KEYS as readonly string[]).includes(key)) {
      return NextResponse.json({ error: 'bad_request', key }, { status: 400 });
    }
    if (!isSyncEnvelope(value)) {
      return NextResponse.json({ error: 'bad_request', key }, { status: 400 });
    }
    const bytes = JSON.stringify(value).length;
    if (bytes > MAX_DOC_BYTES) {
      console.error('[ptt] sync push doc_too_large', {
        key,
        bytes,
        maxBytes: MAX_DOC_BYTES,
      });
      return NextResponse.json(
        { error: 'doc_too_large', key },
        { status: 413 },
      );
    }
    totalBytes += bytes;
    incoming[key as SyncDocKey] = value;
  }
  if (totalBytes > MAX_TOTAL_BYTES) {
    return NextResponse.json({ error: 'bad_request' }, { status: 400 });
  }
  if (Object.keys(incoming).length === 0) {
    return NextResponse.json({ docs: {} });
  }
  try {
    // Server-side merge with the stored envelopes (idempotent: a
    // client that already merged gets its own merged result back).
    const stored = await fetchSyncDocs();
    const merged: Partial<Record<SyncDocKey, SyncEnvelope>> = {};
    for (const [key, env] of Object.entries(incoming)) {
      const k = key as SyncDocKey;
      merged[k] = mergeSyncDoc(k, env, stored[k] ?? null) ?? env;
    }
    const saved = await upsertSyncDocs(merged);
    return NextResponse.json({ docs: saved });
  } catch (err) {
    console.error('[ptt] sync push failed', err);
    return NextResponse.json({ error: 'sync_upstream' }, { status: 502 });
  }
}
