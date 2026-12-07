/**
 * POST /api/sync/push — write sync documents to Supabase.
 *
 * Body: { docs: { [key]: SyncEnvelope } } (one or more sync
 * documents). Each incoming envelope is MERGED on the server
 * with the stored envelope (same rules as the client merge), then
 * upserted — so two devices pushing at once still converge instead
 * of one overwriting the other. Returns the merged envelopes as
 * stored: 200 { docs: { [key]: SyncEnvelope } }.
 *
 * Keys are the four fixed documents (watchlists, appearance,
 * favorites, toolbar) plus per-symbol drawings shard keys
 * (`drawings:${source}:${symbol}`) and chunk keys for symbols
 * whose list alone exceeds the per-doc cap
 * (`drawings:${source}:${symbol}:${index}`); the bare `drawings`
 * key is the legacy single-document format and is still accepted
 * + merged for back-compat, but no client writes it anymore
 * (2026-12-07, push 413 root fix: the single drawings doc grew
 * past 256KB).
 *
 * Auth is the proxy (ptt_session HMAC cookie), same as /api/sync/pull.
 *
 * 400 { error: 'bad_request' } — malformed body / unknown key /
 * invalid envelope. 413 { error: 'doc_too_large' } — one doc over
 * 256KB. 503 not_configured, 502 sync_upstream — see pull route.
 *
 * DELETE /api/sync/push — remove rows. Body: { keys: string[] }.
 * Only the legacy `drawings` key may be deleted (the client calls
 * this after migrating its contents into shard rows and confirming
 * the shard push stored). 200 { deleted: string[] }.
 */

import { connection, NextResponse, type NextRequest } from 'next/server';
import {
  deleteSyncDocs,
  fetchSyncDocs,
  syncConfigured,
  upsertSyncDocs,
} from '@/lib/sync-server';
import {
  isSyncDocKey,
  isSyncEnvelope,
  mergeSyncDoc,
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
  const incoming: Record<string, SyncEnvelope> = {};
  let totalBytes = 0;
  for (const [key, value] of Object.entries(docs)) {
    if (!isSyncDocKey(key)) {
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
    incoming[key] = value;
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
    const merged: Record<string, SyncEnvelope> = {};
    for (const [key, env] of Object.entries(incoming)) {
      merged[key] = mergeSyncDoc(key, env, stored[key] ?? null) ?? env;
    }
    const saved = await upsertSyncDocs(merged);
    return NextResponse.json({ docs: saved });
  } catch (err) {
    console.error('[ptt] sync push failed', err);
    return NextResponse.json({ error: 'sync_upstream' }, { status: 502 });
  }
}

export async function DELETE(request: NextRequest) {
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
    !('keys' in body) ||
    !Array.isArray((body as { keys: unknown }).keys)
  ) {
    return NextResponse.json({ error: 'bad_request' }, { status: 400 });
  }
  const keys = (body as { keys: unknown[] }).keys;
  // Only the legacy single `drawings` row may be deleted. Anything
  // else (fixed docs, shard rows) is rejected so a bad client can
  // never wipe a live document.
  for (const key of keys) {
    if (key !== 'drawings') {
      return NextResponse.json(
        { error: 'bad_request', key: String(key) },
        { status: 400 },
      );
    }
  }
  try {
    await deleteSyncDocs(keys as string[]);
    return NextResponse.json({ deleted: keys });
  } catch (err) {
    console.error('[ptt] sync delete failed', err);
    return NextResponse.json({ error: 'sync_upstream' }, { status: 502 });
  }
}
