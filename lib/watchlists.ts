/**
 * lib/watchlists.ts — multi-list watchlist model (mobile-only feature).
 *
 * The desktop panel always renders the DEFAULT list (lists[0]); the
 * mobile full page renders the ACTIVE list. Storage key
 * `ptt:watchlists-v1` (see STORAGE_KEYS.watchlists in lib/store.ts).
 *
 * Migration (critical — must not lose symbols): on first load, if the
 * new key is absent, build it from the existing keys — default list
 * named `預設`, entries = [...ptt:watchlist (binance),
 * ...ptt:stock-watchlist (yahoo)] (crypto first, then stocks, matching
 * the current display order). Corrupt/empty old keys → the built-in
 * DEFAULT_WATCHLIST. Migration runs only when the new key is absent,
 * so it is idempotent. The old keys keep being written for the
 * default list (page.tsx persist effect), so a build at 77bed7b8
 * would still see the symbols; the old keys are read ONLY here.
 *
 * Pure helpers (unit-tested, no React, no window except through the
 * optional storage argument — pass a fake storage in Node tests).
 */

import { classifyTicker, type StockGroup } from '@/lib/stock-tickers';

export type WatchlistSource = 'binance' | 'yahoo' | 'okx';

export interface WatchlistEntry {
  source: WatchlistSource;
  symbol: string;
}

export interface WatchlistList {
  id: string;
  name: string;
  entries: WatchlistEntry[];
}

export interface WatchlistsStore {
  version: 1;
  lists: WatchlistList[];
  activeId: string;
}

/** Storage key for the multi-list store (also STORAGE_KEYS.watchlists). */
export const WATCHLISTS_KEY = 'ptt:watchlists-v1';
/** Legacy single-list keys, read ONLY during migration. */
export const LEGACY_WATCHLIST_KEY = 'ptt:watchlist';
export const LEGACY_STOCK_WATCHLIST_KEY = 'ptt:stock-watchlist';
/** Name of the default list (never deletable, always lists[0]). */
export const DEFAULT_LIST_NAME = '預設';
/** Built-in fallback when both legacy keys are empty/corrupt. */
export const DEFAULT_WATCHLIST = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT'];

/** Minimal storage surface (window.localStorage in the browser). */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): StorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

export function newListId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `wl-${Date.now().toString(36)}-${Math.floor(Math.random() * 0xffffff).toString(16)}`;
  }
}

function isEntry(v: unknown): v is WatchlistEntry {
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Record<string, unknown>;
  return (
    (o.source === 'binance' || o.source === 'yahoo' || o.source === 'okx') &&
    typeof o.symbol === 'string' &&
    o.symbol.length > 0
  );
}

/** Clean one list: valid entries only, deduped (same source+symbol),
 *  name falls back to DEFAULT_LIST_NAME for the default slot. */
function cleanList(v: unknown, fallbackName: string): WatchlistList | null {
  if (typeof v !== 'object' || v === null) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.id !== 'string' || o.id === '') return null;
  if (!Array.isArray(o.entries)) return null;
  const seen = new Set<string>();
  const entries: WatchlistEntry[] = [];
  for (const e of o.entries) {
    if (!isEntry(e)) continue;
    const key = `${e.source}:${e.symbol}`;
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push({ source: e.source, symbol: e.symbol });
  }
  return {
    id: o.id,
    name:
      typeof o.name === 'string' && o.name.trim() !== ''
        ? o.name
        : fallbackName,
    entries,
  };
}

/** Validate a parsed store; returns null when it cannot be salvaged. */
export function parseWatchlists(raw: unknown): WatchlistsStore | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const o = raw as Record<string, unknown>;
  if (o.version !== 1 || !Array.isArray(o.lists)) return null;
  const lists: WatchlistList[] = [];
  for (const v of o.lists as unknown[]) {
    const list = cleanList(v, DEFAULT_LIST_NAME);
    if (list !== null) lists.push(list);
  }
  if (lists.length === 0) return null;
  const activeId =
    typeof o.activeId === 'string' &&
    lists.some((l) => l.id === o.activeId)
      ? o.activeId
      : lists[0].id;
  return { version: 1, lists, activeId };
}

/** Read a legacy string-array key; corrupt / non-array → []. */
function readLegacyList(
  storage: StorageLike,
  key: string,
): string[] {
  try {
    const raw = storage.getItem(key);
    if (raw === null) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (v): v is string => typeof v === 'string' && v !== '',
    );
  } catch {
    return [];
  }
}

/** Build the migrated store from the legacy keys. */
export function migrateWatchlists(
  storage: StorageLike | null = defaultStorage(),
): WatchlistsStore {
  if (storage === null) {
    const id = newListId();
    return {
      version: 1,
      lists: [
        {
          id,
          name: DEFAULT_LIST_NAME,
          entries: DEFAULT_WATCHLIST.map((symbol) => ({
            source: 'binance' as const,
            symbol,
          })),
        },
      ],
      activeId: id,
    };
  }
  const crypto = readLegacyList(storage, LEGACY_WATCHLIST_KEY);
  const stocks = readLegacyList(storage, LEGACY_STOCK_WATCHLIST_KEY);
  const entries: WatchlistEntry[] = [
    ...crypto.map((symbol) => ({ source: 'binance' as const, symbol })),
    ...stocks.map((symbol) => ({ source: 'yahoo' as const, symbol })),
  ];
  const finalEntries =
    entries.length > 0
      ? entries
      : DEFAULT_WATCHLIST.map((symbol) => ({
          source: 'binance' as const,
          symbol,
        }));
  const id = newListId();
  const store: WatchlistsStore = {
    version: 1,
    lists: [{ id, name: DEFAULT_LIST_NAME, entries: finalEntries }],
    activeId: id,
  };
  saveWatchlists(store, storage);
  return store;
}

/**
 * Load the store: the new key when present and valid, otherwise
 * migrate from the legacy keys (and persist the result). Never
 * throws; a corrupt new key falls back to migration, which itself
 * falls back to the built-in default list.
 */
export function loadWatchlists(
  storage: StorageLike | null = defaultStorage(),
): WatchlistsStore {
  if (storage !== null) {
    try {
      const raw = storage.getItem(WATCHLISTS_KEY);
      if (raw !== null) {
        const parsed = parseWatchlists(JSON.parse(raw) as unknown);
        if (parsed !== null) return parsed;
      }
    } catch {
      // Corrupt new key — fall through to migration.
    }
  }
  return migrateWatchlists(storage);
}

export function saveWatchlists(
  store: WatchlistsStore,
  storage: StorageLike | null = defaultStorage(),
): void {
  if (storage === null) return;
  try {
    storage.setItem(WATCHLISTS_KEY, JSON.stringify(store));
  } catch {
    // Storage full / unavailable — non-fatal.
  }
}

/** The default list: always lists[0] (it can never be deleted). */
export function defaultList(store: WatchlistsStore): WatchlistList {
  return store.lists[0];
}

/** The active list; falls back to the default when activeId is stale. */
export function activeList(store: WatchlistsStore): WatchlistList {
  return (
    store.lists.find((l) => l.id === store.activeId) ?? store.lists[0]
  );
}

/** Split one list's entries into the shapes the Watchlist props take.
 *  Crypto entries keep their source (Binance vs OKX) so rows can
 *  select/remove the right one; stocks stay a flat Yahoo ticker list. */
export function splitEntries(entries: WatchlistEntry[]): {
  crypto: WatchlistEntry[];
  stocks: string[];
} {
  const crypto: WatchlistEntry[] = [];
  const stocks: string[] = [];
  for (const e of entries) {
    if (e.source === 'binance' || e.source === 'okx') crypto.push(e);
    else stocks.push(e.symbol);
  }
  return { crypto, stocks };
}

/** Display group of one entry (crypto | tw | us | index). */
export type WatchlistGroup = 'crypto' | StockGroup;

export function groupOfEntry(entry: WatchlistEntry): WatchlistGroup {
  if (entry.source === 'binance' || entry.source === 'okx') return 'crypto';
  return classifyTicker(entry.symbol) ?? 'us';
}

/**
 * Reorder within one display group only: move the element at
 * group-index `from` to group-index `to` inside the group's
 * subsequence of `entries`, preserving every other group's relative
 * order. Out-of-range indices or from === to → unchanged copy.
 * A cross-group move is refused by construction (the caller only
 * ever passes indices within one group).
 */
export function reorderWithinGroup(
  entries: WatchlistEntry[],
  group: WatchlistGroup,
  from: number,
  to: number,
): WatchlistEntry[] {
  const positions: number[] = [];
  const groupEntries: WatchlistEntry[] = [];
  entries.forEach((e, i) => {
    if (groupOfEntry(e) === group) {
      positions.push(i);
      groupEntries.push(e);
    }
  });
  if (
    from < 0 ||
    from >= groupEntries.length ||
    to < 0 ||
    to >= groupEntries.length ||
    from === to
  ) {
    return [...entries];
  }
  const [moved] = groupEntries.splice(from, 1);
  groupEntries.splice(to, 0, moved);
  const next = [...entries];
  positions.forEach((pos, i) => {
    next[pos] = groupEntries[i];
  });
  return next;
}

/** Add one entry to a list (no-op when already present). Pure. */
export function addEntry(
  store: WatchlistsStore,
  listId: string,
  entry: WatchlistEntry,
): WatchlistsStore {
  return {
    ...store,
    lists: store.lists.map((l) =>
      l.id !== listId
        ? l
        : l.entries.some(
            (e) => e.source === entry.source && e.symbol === entry.symbol,
          )
          ? l
          : { ...l, entries: [...l.entries, entry] },
    ),
  };
}

/** Remove one entry from a list (no-op when absent). Pure. */
export function removeEntry(
  store: WatchlistsStore,
  listId: string,
  source: WatchlistSource,
  symbol: string,
): WatchlistsStore {
  return {
    ...store,
    lists: store.lists.map((l) =>
      l.id !== listId
        ? l
        : {
            ...l,
            entries: l.entries.filter(
              (e) => !(e.source === source && e.symbol === symbol),
            ),
          },
    ),
  };
}

/** Default name for the Nth created list (`清單 N`). */
export function nextListName(store: WatchlistsStore): string {
  let n = store.lists.length + 1;
  const names = new Set(store.lists.map((l) => l.name));
  while (names.has(`清單 ${n}`)) n += 1;
  return `清單 ${n}`;
}
