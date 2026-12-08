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
 * past 256KB). Deleted-ids (tombstone) keys
 * (`drawings:${source}:${symbol}:deleted`) are also accepted: the
 * server merges their id sets, then filters every drawings doc
 * for the symbol by the merged set, so a deleted drawing actually
 * leaves the stored rows (2026-12-08, deletion propagation). The
 * watchlists deleted-ids key (`watchlists:deleted`) works the same
 * way for whole lists (2026-12-09, list deletion propagation):
 * the server merges its id set, then filters the stored
 * watchlists doc by it, so a deleted list actually leaves the
 * stored row instead of being re-added by a stale client's push.
 * The favorites deleted-ids key (`favorites:deleted`) works the
 * same way for unfavorited tools / intervals (2026-12-09,
 * favorites deletion propagation) — plus the revival handling
 * that only favorites needs: a favorite's id is fixed, so
 * re-favoriting removes it from the tombstone instead of minting
 * a fresh id (see resolveFavoritesDeletion in lib/sync-merge.ts).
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
  cleanDeletedIds,
  cleanDrawingsList,
  cleanFavorites,
  drawingsDeletedSymbolKey,
  drawingsListSymbolKey,
  FAVORITES_DELETED_KEY,
  filterDeletedFavorites,
  filterDeletedOverlays,
  filterDeletedWatchlists,
  isSyncDocKey,
  isSyncEnvelope,
  mergeDeletedIds,
  mergeSyncDoc,
  resolveFavoritesDeletion,
  WATCHLISTS_DELETED_KEY,
  type SyncEnvelope,
} from '@/lib/sync-merge';
import { parseWatchlists } from '@/lib/watchlists';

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
    // Deletion reconciliation (2026-12-08): a drawings shard/chunk
    // merged by union can still hold an overlay another device
    // deleted — the deleted-ids doc for the symbol carries the
    // tombstone, but the per-key merge above never sees it. After
    // the per-key merges, filter every drawings doc for each symbol
    // by that symbol's merged deleted set, so the stored rows
    // actually drop deleted overlays instead of keeping them
    // forever (and re-adding them to any device that pulls). This
    // also covers stored drawings docs that were not in this batch
    // — e.g. the tombstone arrived in a later batch than the shard,
    // or the client pushes in <=800KB batches — by filtering and
    // upserting them here too.
    const deletedBySymbol = new Map<string, string[]>();
    for (const [key, env] of Object.entries(merged)) {
      const s = drawingsDeletedSymbolKey(key);
      if (s !== null) deletedBySymbol.set(s, cleanDeletedIds(env.data));
    }
    for (const [key, env] of Object.entries(stored)) {
      const s = drawingsDeletedSymbolKey(key);
      if (s !== null && !deletedBySymbol.has(s) && env !== null) {
        deletedBySymbol.set(s, cleanDeletedIds(env.data));
      }
    }
    for (const [symbolKey, deletedIds] of deletedBySymbol) {
      if (deletedIds.length === 0) continue;
      const filterDoc = (
        key: string,
        env: SyncEnvelope,
      ): SyncEnvelope | null => {
        if (drawingsListSymbolKey(key) !== symbolKey) return null;
        const list = cleanDrawingsList(env.data);
        const filtered = filterDeletedOverlays(list, deletedIds);
        if (filtered.length === list.length) return null;
        return { v: 1, updated_at: env.updated_at, data: filtered };
      };
      for (const [key, env] of Object.entries(merged)) {
        const f = filterDoc(key, env);
        if (f !== null) merged[key] = f;
      }
      for (const [key, env] of Object.entries(stored)) {
        if (env === null || key in merged) continue;
        const f = filterDoc(key, env);
        if (f !== null) merged[key] = f;
      }
    }
    // Watchlists deletion reconciliation (2026-12-09): same rule
    // as drawings. The merged tombstone set is the union of the
    // incoming doc and the stored doc; filter the merged (and
    // stored, if not in this batch) watchlists doc by it, so a
    // list deleted on any device actually leaves the stored row
    // instead of being re-added by a stale client's push.
    const mergedWatchlistsDeleted = mergeDeletedIds(
      WATCHLISTS_DELETED_KEY in merged
        ? cleanDeletedIds(merged[WATCHLISTS_DELETED_KEY].data)
        : [],
      WATCHLISTS_DELETED_KEY in stored
        ? cleanDeletedIds(stored[WATCHLISTS_DELETED_KEY].data)
        : [],
    );
    if (mergedWatchlistsDeleted.length > 0) {
      const filterWatchlistsDoc = (
        env: SyncEnvelope,
      ): SyncEnvelope | null => {
        const store = parseWatchlists(env.data);
        if (store === null) return null;
        const filtered = filterDeletedWatchlists(
          store,
          mergedWatchlistsDeleted,
        );
        if (
          filtered === null ||
          filtered.lists.length === store.lists.length
        ) {
          return null;
        }
        return { v: 1, updated_at: env.updated_at, data: filtered };
      };
      if ('watchlists' in merged) {
        const f = filterWatchlistsDoc(merged['watchlists']);
        if (f !== null) merged['watchlists'] = f;
      }
      if ('watchlists' in stored && !('watchlists' in merged)) {
        const f = filterWatchlistsDoc(stored['watchlists']);
        if (f !== null) merged['watchlists'] = f;
      }
    }
    // Favorites deletion reconciliation (2026-12-09): same rule
    // as watchlists, plus the revival handling that only
    // favorites needs. The merged tombstone set is the union of
    // the incoming doc and the stored doc, minus any id the
    // incoming favorites doc revives (see resolveFavoritesDeletion
    // — a re-favorite is only honoured when the incoming
    // favorites envelope is newer than the stored tombstone, so a
    // stale client's copy can never resurrect an unfavorite).
    // The merged (and stored, if not in this batch) favorites doc
    // is filtered by the effective set, so an unfavorited tool
    // actually leaves the stored row instead of being re-added by
    // a stale client's push. The tombstone row is written back
    // whenever a revival cleared ids — the incoming doc may have
    // been absent entirely (an empty local set is not pushed) —
    // so the stored row converges instead of re-adding them, and
    // its stamp advances past the revival so other devices drop
    // their stale local tombstone for the id.
    const incomingFavDeleted =
      FAVORITES_DELETED_KEY in incoming
        ? cleanDeletedIds(incoming[FAVORITES_DELETED_KEY].data)
        : [];
    const storedFavDeleted =
      FAVORITES_DELETED_KEY in stored &&
      stored[FAVORITES_DELETED_KEY] !== null
        ? cleanDeletedIds(stored[FAVORITES_DELETED_KEY].data)
        : [];
    const storedFavDeletedUpdatedAt =
      FAVORITES_DELETED_KEY in stored &&
      stored[FAVORITES_DELETED_KEY] !== null
        ? stored[FAVORITES_DELETED_KEY].updated_at
        : 0;
    const incomingFavDeletedUpdatedAt =
      FAVORITES_DELETED_KEY in incoming
        ? incoming[FAVORITES_DELETED_KEY].updated_at
        : 0;
    const incomingFavUpdatedAt =
      'favorites' in incoming ? incoming['favorites'].updated_at : 0;
    const mergedFavDeleted = mergeDeletedIds(
      incomingFavDeleted,
      storedFavDeleted,
    );
    let effectiveFavDeleted = mergedFavDeleted;
    if ('favorites' in merged && mergedFavDeleted.length > 0) {
      const resolved = resolveFavoritesDeletion(
        cleanFavorites(merged['favorites'].data),
        incomingFavUpdatedAt,
        incomingFavDeleted,
        storedFavDeleted,
        storedFavDeletedUpdatedAt,
      );
      effectiveFavDeleted = resolved.deleted;
      merged['favorites'] = {
        v: 1,
        updated_at: merged['favorites'].updated_at,
        data: resolved.fav,
      };
    }
    if ('favorites' in stored && !('favorites' in merged)) {
      const before = cleanFavorites(stored['favorites'].data);
      const filtered = filterDeletedFavorites(before, effectiveFavDeleted);
      if (
        filtered.tools.length !== before.tools.length ||
        filtered.intervals.length !== before.intervals.length
      ) {
        merged['favorites'] = {
          v: 1,
          updated_at: stored['favorites'].updated_at,
          data: filtered,
        };
      }
    }
    const favRevivedCount =
      mergedFavDeleted.length - effectiveFavDeleted.length;
    if ('favorites:deleted' in merged || favRevivedCount > 0) {
      merged[FAVORITES_DELETED_KEY] = {
        v: 1,
        updated_at: Math.max(
          incomingFavDeletedUpdatedAt,
          storedFavDeletedUpdatedAt,
          favRevivedCount > 0 ? incomingFavUpdatedAt : 0,
        ),
        data: effectiveFavDeleted,
      };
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
