'use client';

/**
 * Mobile K-line replay bar (2026-12-05, Ryan: TV desktop parity).
 * TV-style bottom control bar for the mobile chart tab, shown
 * while replay is picking or active. It REPLACES the capsule bar
 * (MobileBottomBar) in the same bottom slot — the capsule's swipe
 * would switch symbol/interval, which exits replay by engine
 * design, so the capsule row has no useful job while replay is on.
 * The capsule bar returns unchanged when replay exits.
 *
 * Two rows, thumb-friendly (controls h-11 / 44px):
 *   Row 1: replay time `重播：週五 2026-12-04 13:30` + interval
 *     (the capsule bar normally shows it); during picking the
 *     hint `拖曳藍線或點一下圖表選起點` (no Esc on mobile).
 *   Row 2 (music-player, 2026-12-05 replay-music-player): 上一首,
 *     播放/暫停, 下一首, speed, 退出; during picking a
 *     開始重播 confirm button + 取消 (the pick line is dragged /
 *     tapped into place first).
 * Speeds come from REPLAY_SPEEDS (ReplayBar) so the two bars can
 * never drift apart. The speed <select> is text-base (16px) so
 * iOS does not auto-zoom on focus (same rule as the 2026-12-05
 * search-zoom fix). Bottom padding mirrors the capsule bar's
 * safe-area + margin so the bar sits the same height.
 */

import type { Interval } from '@/lib/types';
import { INTERVAL_LABELS } from '@/lib/types';
import type { ReplayState } from '@/lib/chart-engine';
import { REPLAY_SPEEDS } from '@/components/ReplayBar';
import { formatReplayTime } from '@/lib/replay-format';

export interface MobileReplayBarProps {
  replay: ReplayState;
  picking: boolean;
  interval: Interval;
  onCancelPick: () => void;
  /** Start the replay at the current pick line's bar (picking). */
  onConfirmPick: () => void;
  onPlay: () => void;
  onPause: () => void;
  /** Next bar (music-player 下一首）. */
  onStep: () => void;
  /** Previous bar (music-player 上一首） — engine no-ops at the
   *  start bar; the button is disabled there via canStepBack. */
  onStepBack: () => void;
  onSpeed: (ms: number) => void;
  onExit: () => void;
}

const controlBtn =
  'flex h-11 flex-1 items-center justify-center rounded-lg border border-[#2a2e39] text-sm text-white disabled:opacity-40';

export default function MobileReplayBar(p: MobileReplayBarProps) {
  const { replay, picking } = p;
  return (
    <div
      data-testid="mobile-replay-bar"
      className="flex shrink-0 flex-col gap-1.5 border-t border-[#2a2e39] bg-[#000000] px-3 pt-2 md:hidden"
      style={{
        paddingBottom:
          'max(1.5rem, calc(env(safe-area-inset-bottom) + 1.25rem))',
      }}
    >
      <div className="flex items-center justify-between gap-2">
        {picking ? (
          <span
            data-testid="mobile-replay-pick-hint"
            className="min-w-0 flex-1 truncate text-xs font-medium text-[#7cb3ff]"
          >
            拖曳藍線或點一下圖表選起點
          </span>
        ) : (
          <>
            <span
              data-testid="mobile-replay-time"
              className="min-w-0 flex-1 truncate text-xs font-medium text-[#7cb3ff]"
            >
              {replay.lastTs !== null
                ? formatReplayTime(replay.lastTs)
                : '重播'}
            </span>
            <span className="shrink-0 text-xs text-[#b2b5be]">
              {INTERVAL_LABELS[p.interval]}
            </span>
          </>
        )}
      </div>
      <div className="flex items-center gap-2">
        {picking ? (
          <>
            <button
              data-testid="mobile-replay-confirm-pick"
              onClick={p.onConfirmPick}
              className="flex h-11 flex-1 items-center justify-center rounded-lg bg-[#2962ff] text-sm font-medium text-white"
            >
              開始重播
            </button>
            <button
              data-testid="mobile-replay-cancel-pick"
              onClick={p.onCancelPick}
              className="flex h-11 flex-1 items-center justify-center rounded-lg border border-[#2a2e39] text-sm text-white"
            >
              取消
            </button>
          </>
        ) : (
          <>
            <button
              data-testid="mobile-replay-step-back"
              onClick={p.onStepBack}
              disabled={!replay.canStepBack}
              className={controlBtn}
            >
              上一首
            </button>
            <button
              data-testid="mobile-replay-play-pause"
              onClick={replay.playing ? p.onPause : p.onPlay}
              disabled={replay.atEnd}
              className="flex h-11 flex-1 items-center justify-center rounded-lg bg-[#2962ff] text-sm font-medium text-white disabled:opacity-40"
            >
              {replay.playing ? '暫停' : '播放'}
            </button>
            <button
              data-testid="mobile-replay-step"
              onClick={p.onStep}
              disabled={replay.atEnd}
              className={controlBtn}
            >
              下一首
            </button>
            <select
              data-testid="mobile-replay-speed"
              aria-label="重播速度"
              className="flex h-11 flex-1 items-center justify-center rounded-lg border border-[#2a2e39] bg-[#000000] px-2 text-base text-white outline-none"
              value={replay.speedMs}
              onChange={(e) => p.onSpeed(Number(e.target.value))}
            >
              {REPLAY_SPEEDS.map((s) => (
                <option key={s.ms} value={s.ms}>
                  {s.label}
                </option>
              ))}
            </select>
            <button
              data-testid="mobile-replay-exit"
              onClick={p.onExit}
              className={controlBtn}
            >
              退出
            </button>
          </>
        )}
      </div>
    </div>
  );
}
