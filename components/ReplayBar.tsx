'use client';

import type { ReplayState } from '@/lib/chart-engine';
import { formatReplayTime } from '@/lib/replay-format';

export const IDLE_REPLAY: ReplayState = {
  active: false,
  playing: false,
  atEnd: false,
  speedMs: 1000,
  lastTs: null,
};

/** Replay speeds, shared with the mobile replay bar
 *  (MobileReplayBar) so the two bars can never drift apart. */
export const REPLAY_SPEEDS = [
  { label: '10x', ms: 100 },
  { label: '5x', ms: 200 },
  { label: '2x', ms: 500 },
  { label: '1x', ms: 1000 },
  { label: '0.5x', ms: 2000 },
];

export interface ReplayBarProps {
  replay: ReplayState;
  picking: boolean;
  onPick: () => void;
  onCancelPick: () => void;
  /** Start the replay at the current pick line's bar (picking). */
  onConfirmPick: () => void;
  onPlay: () => void;
  onPause: () => void;
  onStep: () => void;
  onSpeed: (ms: number) => void;
  onExit: () => void;
  /**
   * Root display classes (2026-12-05 mobile replay): Chart passes
   * 'hidden md:flex' so this desktop bar never shows on mobile
   * (the mobile bar lives in the bottom slot instead). Default
   * 'flex' preserves the current behaviour for any other caller.
   */
  className?: string;
}

const btn =
  'rounded px-2 py-1 text-xs text-neutral-200 hover:bg-white/10 disabled:opacity-40';

const confirmBtn =
  'whitespace-nowrap rounded bg-[#2962ff] px-2.5 py-1 text-xs font-medium text-white hover:bg-[#1e53e5]';

/**
 * Desktop replay bar — TV-style (2026-12-05 replay-pick-drag): while
 * picking or playing it is a floating bottom-center overlay, above
 * the time axis / RangeBar (`bottom-8` clears the ~22px time axis),
 * with the CURRENT replay time. Same controls as before
 * (play/pause, step, speed, exit). During picking it shows the hint
 * + a 開始重播 confirm button (the pick line is dragged / tapped
 * into place first). The idle 重播 button stays top-center (the
 * entry point, like TV's top toolbar).
 */
export default function ReplayBar(p: ReplayBarProps) {
  const { replay } = p;
  const inUse = replay.active || p.picking;
  // Current replay time (same format as the mobile bar). During
  // picking there is no replay yet, so the picking row shows the
  // hint instead.
  const timeLabel =
    replay.lastTs !== null ? formatReplayTime(replay.lastTs) : '重播';
  return (
    <div
      data-testid="replay-bar"
      className={`absolute left-1/2 z-20 -translate-x-1/2 items-center gap-1 rounded border border-white/10 bg-neutral-900/90 px-1 py-0.5 ${p.className ?? 'flex'} ${inUse ? 'bottom-8' : 'top-2'}`}
    >
      {!replay.active && !p.picking && (
        <button
          type="button"
          data-testid="replay-open"
          className={btn}
          onClick={p.onPick}
        >
          重播
        </button>
      )}
      {p.picking && (
        <>
          <span
            data-testid="replay-pick-hint"
            className="whitespace-nowrap px-2 text-xs text-sky-300"
          >
            拖曳藍線或點一根 K 線選起點
          </span>
          <button
            type="button"
            data-testid="replay-confirm-pick"
            className={confirmBtn}
            onClick={p.onConfirmPick}
          >
            開始重播
          </button>
          <button
            type="button"
            data-testid="replay-cancel-pick"
            className={btn}
            onClick={p.onCancelPick}
          >
            取消
          </button>
        </>
      )}
      {replay.active && (
        <>
          <span
            data-testid="replay-time"
            className="whitespace-nowrap px-2 text-xs tabular-nums text-sky-300"
          >
            {timeLabel}
          </span>
          <button
            type="button"
            data-testid="replay-play-pause"
            className={btn}
            disabled={replay.atEnd}
            onClick={replay.playing ? p.onPause : p.onPlay}
          >
            {replay.playing ? '暫停' : '播放'}
          </button>
          <button
            type="button"
            data-testid="replay-step"
            className={btn}
            disabled={replay.atEnd}
            onClick={p.onStep}
          >
            下一根
          </button>
          <select
            data-testid="replay-speed"
            aria-label="重播速度"
            className="rounded bg-neutral-800 px-1 py-1 text-xs text-neutral-200"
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
            type="button"
            data-testid="replay-exit"
            className={btn}
            onClick={p.onExit}
          >
            退出重播
          </button>
        </>
      )}
    </div>
  );
}
