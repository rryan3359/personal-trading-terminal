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
/** Id of the default list. This is the server-side list B id
 *  (2026-12-11): using the same id for the code default means a
 *  future sync re-enable merges by id instead of minting a
 *  duplicate list holding the same 64 symbols. */
export const DEFAULT_LIST_ID = '967206c7-8f28-4129-b3ac-5a23ca0d0c8b';
/** The old tiny default (2026-12-11 and earlier): 4 Binance pairs.
 *  Kept so the one-time migration in app/page.tsx can recognise a
 *  stored list that is exactly the old default (not a user choice)
 *  and upgrade it to DEFAULT_WATCHLIST. */
export const LEGACY_DEFAULT_WATCHLIST: WatchlistEntry[] = [
  { source: 'binance', symbol: 'BTCUSDT' },
  { source: 'binance', symbol: 'ETHUSDT' },
  { source: 'binance', symbol: 'SOLUSDT' },
  { source: 'binance', symbol: 'BNBUSDT' },
];
/** Built-in default watchlist (Ryan 2026-12-11: the 64-symbol list B
 *  is the default for everyone who opens the site). Entries are in
 *  server order; sources are binance for USDT pairs, yahoo for
 *  Taiwan / US stocks and indices. Fallback when both legacy keys
 *  are empty/corrupt, and the one-time migration target. */
export const DEFAULT_WATCHLIST: WatchlistEntry[] = [
  { source: 'binance', symbol: 'BTCUSDT' },
  { source: 'binance', symbol: 'ETHUSDT' },
  { source: 'binance', symbol: 'BNBUSDT' },
  { source: 'binance', symbol: 'XRPUSDT' },
  { source: 'binance', symbol: 'SOLUSDT' },
  { source: 'binance', symbol: 'HYPEUSDT' },
  { source: 'binance', symbol: 'ZECUSDT' },
  { source: 'yahoo', symbol: '2330' },
  { source: 'yahoo', symbol: 'AAPL' },
  { source: 'yahoo', symbol: 'NVDA' },
  { source: 'yahoo', symbol: 'GOOGL' },
  { source: 'yahoo', symbol: 'AMD' },
  { source: 'binance', symbol: 'DOGEUSDT' },
  { source: 'binance', symbol: 'LINKUSDT' },
  { source: 'binance', symbol: 'ADAUSDT' },
  { source: 'binance', symbol: 'XLMUSDT' },
  { source: 'binance', symbol: 'NEARUSDT' },
  { source: 'binance', symbol: 'BCHUSDT' },
  { source: 'binance', symbol: 'LTCUSDT' },
  { source: 'binance', symbol: 'AVAXUSDT' },
  { source: 'binance', symbol: 'UNIUSDT' },
  { source: 'binance', symbol: 'SUIUSDT' },
  { source: 'binance', symbol: 'TAOUSDT' },
  { source: 'binance', symbol: 'ENAUSDT' },
  { source: 'binance', symbol: 'AAVEUSDT' },
  { source: 'binance', symbol: 'PEPEUSDT' },
  { source: 'binance', symbol: 'ONDOUSDT' },
  { source: 'binance', symbol: 'PUMPUSDT' },
  { source: 'binance', symbol: 'ASTERUSDT' },
  { source: 'yahoo', symbol: '2454' },
  { source: 'yahoo', symbol: '2317' },
  { source: 'yahoo', symbol: '2308' },
  { source: 'yahoo', symbol: '3711' },
  { source: 'yahoo', symbol: '1303' },
  { source: 'yahoo', symbol: '2881' },
  { source: 'yahoo', symbol: '2891' },
  { source: 'yahoo', symbol: '2383' },
  { source: 'yahoo', symbol: '2412' },
  { source: 'yahoo', symbol: '23032' },
  { source: 'yahoo', symbol: '2408' },
  { source: 'yahoo', symbol: '3037' },
  { source: 'yahoo', symbol: '2382' },
  { source: 'yahoo', symbol: '8027' },
  { source: 'yahoo', symbol: 'MSFT' },
  { source: 'yahoo', symbol: 'AMZN' },
  { source: 'yahoo', symbol: 'SPCX' },
  { source: 'yahoo', symbol: 'TSLA' },
  { source: 'yahoo', symbol: 'ANT' },
  { source: 'yahoo', symbol: 'AVGO' },
  { source: 'yahoo', symbol: 'META' },
  { source: 'yahoo', symbol: 'LLY' },
  { source: 'yahoo', symbol: 'WMT' },
  { source: 'yahoo', symbol: 'SKHY' },
  { source: 'yahoo', symbol: 'JPM' },
  { source: 'yahoo', symbol: '^TWII' },
  { source: 'yahoo', symbol: '^SPX' },
  { source: 'yahoo', symbol: '^NDX' },
  { source: 'yahoo', symbol: '^IXIC' },
  { source: 'yahoo', symbol: '^VXD' },
  { source: 'yahoo', symbol: '^RUT' },
  { source: 'yahoo', symbol: '^NYA' },
  { source: 'yahoo', symbol: '^SOX' },
  { source: 'yahoo', symbol: '^VIX' },
  { source: 'yahoo', symbol: '^DJT' },
];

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
    return {
      version: 1,
      lists: [
        {
          id: DEFAULT_LIST_ID,
          name: DEFAULT_LIST_NAME,
          entries: DEFAULT_WATCHLIST.map((e) => ({ ...e })),
        },
      ],
      activeId: DEFAULT_LIST_ID,
    };
  }
  const crypto = readLegacyList(storage, LEGACY_WATCHLIST_KEY);
  const stocks = readLegacyList(storage, LEGACY_STOCK_WATCHLIST_KEY);
  const entries: WatchlistEntry[] = [
    ...crypto.map((symbol) => ({ source: 'binance' as const, symbol })),
    ...stocks.map((symbol) => ({ source: 'yahoo' as const, symbol })),
  ];
  // Only a list whose content IS the new default carries the server
  // list id; a legacy migration keeps a fresh id so a future sync
  // re-enable never merges unrelated symbols into list B.
  const id = entries.length > 0 ? newListId() : DEFAULT_LIST_ID;
  const finalEntries =
    entries.length > 0
      ? entries
      : DEFAULT_WATCHLIST.map((e) => ({ ...e }));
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
