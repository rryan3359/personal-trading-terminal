'use client';

/**
 * StatusBar.tsx — bottom status bar (TradingView-style), below the
 * range bar. Four sections:
 *
 *   Left:   PEAK logo, then symbol · exchange · interval (e.g.
 *           BTCUSDT · Binance · 15分; Yahoo views read "Yahoo
 *           Finance" instead of "Binance")
 *   Middle: browser timezone + local clock, and a UTC clock
 *   Right:  data source + connection status + last tick time
 *           ("Binance WS" for Binance, "Yahoo 輪詢" for Yahoo, and
 *           for OKX "OKX WS" while its candle socket is live,
 *           "OKX 輪詢" while the REST fallback is serving — the
 *           transport comes from the chart engine via okxTransport,
 *           because a hardcoded label hid whether OKX was on WS.)
 *
 * The PEAK logo (leftmost) paints with `currentColor` and its ink is
 * derived from the bar's own rendered background
 * (logoColorForBackground), so it is white on the dark bar and
 * flips to black if the bar ever goes light (e.g. a light theme) —
 * no ink colour is hardcoded. Note the appearance setting's
 * background colour only recolors the chart canvas, not this bar.
 *
 * The clock here is the single clock of the bottom area: the old
 * RangeBar clock was removed and merged into this bar (one interval,
 * one `now` driving both the local and the UTC readouts). On narrow
 * screens the secondary items hide instead of overflowing: the UTC
 * readout below lg, the last-tick time below sm, the whole middle
 * section below md.
 */

import { useEffect, useRef, useState } from 'react';
import { INTERVAL_LABELS, type DataSourceId, type Interval } from '@/lib/types';
import { STATUS_META } from '@/components/Toolbar';
import DataSourcesAttribution from '@/components/DataSourcesAttribution';
import PeakLogo from '@/components/PeakLogo';
import { logoColorForBackground } from '@/lib/logo-color';
import type { BinanceSocketStatus } from '@/lib/ws/binance';
import type { SyncStatusInfo } from '@/lib/sync-engine';

export interface StatusBarProps {
  symbol: string;
  /** Data source for the labels ('binance' / 'yahoo' / 'okx'). */
  source: DataSourceId;
  interval: Interval;
  connectionStatus: BinanceSocketStatus;
  /** Wall-clock ms of the last live tick, or null before the first tick. */
  lastTickAt: number | null;
  /** OKX chart transport, reported by the chart engine ('ws' while
   *  the OKX candle socket is live, 'rest' while the REST fallback
   *  is serving, null when not on OKX). Only the OKX label uses it. */
  okxTransport?: 'ws' | 'rest' | null;
  /** Cross-device sync status. Absent / 'off' = sync not configured:
   *  nothing is shown (the app is local-only then). */
  syncStatus?: SyncStatusInfo;
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function formatHMS(d: Date, utc: boolean): string {
  return utc
    ? `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`
    : `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export default function StatusBar({
  symbol,
  source,
  interval,
  connectionStatus,
  lastTickAt,
  okxTransport,
  syncStatus,
}: StatusBarProps) {
  const [now, setNow] = useState<Date | null>(null);
  const [timeZone, setTimeZone] = useState('');
  /* "資料來源" popover (subtle attribution, not a footer): a small
     muted affordance in the right cluster opens a small panel above
     the bar. Closes on backdrop press or Escape (same as the
     flyouts). Fixed positioning: the bar itself is overflow-hidden,
     so an absolute panel would be clipped. */
  const [sourcesOpen, setSourcesOpen] = useState(false);
  useEffect(() => {
    if (!sourcesOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSourcesOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [sourcesOpen]);
  /* eslint-disable react-hooks/set-state-in-effect -- one-time mount sync
     from the clock and the browser timezone (external systems); the
     initial render shows a placeholder. */
  useEffect(() => {
    setNow(new Date());
    setTimeZone(
      Intl.DateTimeFormat().resolvedOptions().timeZone || 'Local',
    );
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);
  /* eslint-enable react-hooks/set-state-in-effect */

  const status = STATUS_META[connectionStatus];
  const lastTickText =
    lastTickAt !== null ? formatHMS(new Date(lastTickAt), false) : '—';

  /* PEAK logo ink: derived from the bar's own rendered background
     (not hardcoded). White on the dark bar (bg-tv-workspace token,
     currently #000000 at HEAD); flips to black if the bar goes light
     (light theme). Re-derived whenever the bar or the document root
     changes class/style/data-theme — a theme switch flips the root's
     data-theme, not this component's props. Initial white matches
     the dark default, so the first paint is already correct. */
  const barRef = useRef<HTMLDivElement | null>(null);
  const [logoColor, setLogoColor] = useState<'#ffffff' | '#000000'>(
    '#ffffff',
  );
  useEffect(() => {
    const bar = barRef.current;
    if (!bar) return;
    const update = () => {
      setLogoColor(
        logoColorForBackground(getComputedStyle(bar).backgroundColor),
      );
    };
    update();
    const observer = new MutationObserver(update);
    observer.observe(bar, {
      attributes: true,
      attributeFilter: ['class', 'style'],
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'style', 'data-theme'],
    });
    return () => observer.disconnect();
  }, []);

  return (
    <>
      <div ref={barRef} className="flex h-7 shrink-0 items-center gap-2 overflow-hidden whitespace-nowrap border-t border-tv-border bg-tv-workspace px-2 text-[11px] text-tv-muted">
      <span
        data-testid="peak-logo"
        style={{ color: logoColor }}
        className="flex shrink-0 items-center gap-1.5"
      >
        <PeakLogo className="h-4 w-4" />
        <span className="text-[11px] font-bold tracking-[0.12em]">PEAK</span>
      </span>
      <span className="hidden h-3 w-px shrink-0 bg-tv-border md:block" aria-hidden="true" />
      <span className="min-w-0 shrink truncate" data-testid="status-symbol">
        {symbol} · {source === 'yahoo' ? 'Yahoo Finance' : source === 'okx' ? 'OKX' : 'Binance'} · {INTERVAL_LABELS[interval]}
      </span>
      <span className="hidden h-3 w-px shrink-0 bg-tv-border md:block" aria-hidden="true" />
      <span className="hidden shrink-0 font-mono tabular-nums md:block" data-testid="status-clock">
        {timeZone && timeZone !== 'UTC' ? `${timeZone} ` : ''}
        {now ? formatHMS(now, false) : '--:--:--'}
        {timeZone && timeZone !== 'UTC' && (
          <span className="hidden lg:inline">
            {' '}· UTC {now ? formatHMS(now, true) : '--:--:--'}
          </span>
        )}
        {timeZone === 'UTC' && <span> UTC</span>}
      </span>
      <span
        className="ml-auto flex shrink-0 items-center gap-1.5"
        data-testid="status-connection"
      >
        {syncStatus !== undefined && syncStatus.status !== 'off' && (
          <span
            data-testid="status-sync"
            title={
              syncStatus.status === 'synced' && syncStatus.lastSyncedAt !== null
                ? `上次同步 ${new Date(syncStatus.lastSyncedAt).toLocaleTimeString()}`
                : syncStatus.status === 'error'
                  ? syncStatus.lastError ?? '同步失敗'
                  : undefined
            }
          >
            {syncStatus.status === 'syncing'
              ? '同步中…'
              : syncStatus.status === 'synced'
                ? '已同步'
                : '同步失敗'}
          </span>
        )}
        <span>{source === 'yahoo' ? 'Yahoo 輪詢' : source === 'okx' ? (okxTransport === 'ws' ? 'OKX WS' : 'OKX 輪詢') : 'Binance WS'}</span>
        <span className={`h-2 w-2 rounded-full ${status.dot}`} />
        <span>{status.text}</span>
        <span className="hidden font-mono tabular-nums sm:inline">最後 tick {lastTickText}</span>
        <button
          type="button"
          data-testid="status-sources-button"
          onClick={() => setSourcesOpen((v) => !v)}
          aria-expanded={sourcesOpen}
          title="資料來源與聲明"
          className="shrink-0 rounded px-1 text-tv-muted hover:text-tv-text-2"
        >
          資料來源
        </button>
      </span>
    </div>
    {sourcesOpen && (
      <>
        {/* Transparent backdrop: swallows the press that would
            otherwise hit the chart (same as the flyouts). */}
        <div
          data-testid="status-sources-backdrop"
          aria-hidden="true"
          onClick={() => setSourcesOpen(false)}
          className="fixed inset-0 z-40"
        />
        <div
          role="dialog"
          aria-label="資料來源與聲明"
          data-testid="status-sources-popover"
          className="fixed bottom-8 right-2 z-50 w-80 max-w-[calc(100vw-16px)] rounded-md border border-tv-border bg-[#000000]/95 p-3 shadow-2xl backdrop-blur-xl"
        >
          <DataSourcesAttribution />
        </div>
      </>
    )}
    </>
  );
}
