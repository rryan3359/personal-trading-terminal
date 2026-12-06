'use client';

import { useEffect, useRef, useState } from 'react';
import type { ReplayState } from '@/lib/chart-engine';

export const IDLE_REPLAY: ReplayState = {
  active: false,
  playing: false,
  atEnd: false,
  speedMs: 1000,
  lastTs: null,
  canStepBack: false,
};

/** Replay speeds, shared with the mobile replay bar
 *  (MobileReplayBar) so the two bars can never drift apart.
 *  TV's speed menu (2026-12-05 replay-music-player, video frame
 *  45): 10x / 5x / 3x / 1x / 0.5x / 0.3x / 0.1x. ms = the interval
 *  between bars at that speed (1x = 1000ms per bar). */
export const REPLAY_SPEEDS = [
  { label: '10x', ms: 100 },
  { label: '5x', ms: 200 },
  { label: '3x', ms: 333 },
  { label: '1x', ms: 1000 },
  { label: '0.5x', ms: 2000 },
  { label: '0.3x', ms: 3333 },
  { label: '0.1x', ms: 10000 },
];

export interface ReplayBarProps {
  replay: ReplayState;
  picking: boolean;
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

/** Icon-size variant for the ▶ / ⏸ glyph buttons (image style). */
const glyphBtn =
  'rounded px-2 py-1 text-base leading-none text-neutral-200 hover:bg-white/10 disabled:opacity-40';

/** Skip-back / skip-forward icons (2026-12-06, Ryan: 上一首／下一首是
 *  比喻，改用圖案標示）: a short vertical bar + a triangle — the
 *  standard ⏮ / ⏭ shape as inline SVG (currentColor) so it renders
 *  identically on every platform (the ⏮/⏭ text glyphs render as
 *  emoji on some systems). Shared with MobileReplayBar. */
export function SkipBackIcon() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 16 16"
      fill="currentColor"
      aria-hidden="true"
      className="shrink-0"
    >
      <rect x="2" y="3.5" width="2" height="9" rx="1" />
      <path
        d="M13.5 3.5 5.5 8l8 4.5Z"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function SkipForwardIcon() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 16 16"
      fill="currentColor"
      aria-hidden="true"
      className="shrink-0"
    >
      <rect x="12" y="3.5" width="2" height="9" rx="1" />
      <path
        d="M2.5 3.5 10.5 8l-8 4.5Z"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
    </svg>
  );
}

const confirmBtn =
  'whitespace-nowrap rounded bg-[#2962ff] px-2.5 py-1 text-xs font-medium text-white hover:bg-[#1e53e5]';

/**
 * Desktop replay bar — image style (2026-12-05 replay-bar-image-style,
 * Ryan: "就用圖上這幾個就好"). A floating bottom-center overlay,
 * above the time axis / RangeBar (`bottom-8` clears the ~22px time
 * axis). Controls, in order: ⏮ prev / ▶ play / ⏸ pause / ⏭ next /
 * speed (a `1x` button opening a popup menu, TV-style). ▶ and ⏸ are
 * SEPARATE buttons, not a toggle: ▶ starts (or resumes) playback,
 * ⏸ freezes it; each is disabled when it has nothing to do (▶ while
 * playing or at the end, ⏸ while paused). No time display and no
 * exit button: exit is the top Toolbar's ⏮ replay button (toggle
 * semantics unchanged). The "自動" dropdown in Ryan's screenshot
 * was never built and is not added. During picking it shows the
 * hint + a 開始重播 confirm button (the pick line is dragged /
 * tapped into place first). While idle it renders nothing — the
 * entry point is the top Toolbar's 重播 button, not this overlay.
 *
 * The speed menu is `absolute` inside a `relative` wrapper around
 * the speed button (opening upward, TV frame 45) — NOT `fixed`:
 * this bar's parent carries `-translate-x-1/2`, which would make
 * a `fixed` menu position itself against the bar instead of the
 * viewport. Outside-click close uses a window pointerdown listener
 * for the same reason (no fixed backdrop).
 *
 * No jump-to-date and no report/summary (Ryan: do not copy those).
 */
export default function ReplayBar(p: ReplayBarProps) {
  const { replay } = p;
  const [speedOpen, setSpeedOpen] = useState(false);
  const speedWrapRef = useRef<HTMLSpanElement | null>(null);
  const closeSpeedMenu = () => setSpeedOpen(false);
  useEffect(() => {
    if (!speedOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeSpeedMenu();
    };
    const onPointerDown = (e: PointerEvent) => {
      if (
        speedWrapRef.current &&
        !speedWrapRef.current.contains(e.target as Node)
      ) {
        closeSpeedMenu();
      }
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [speedOpen]);

  if (!replay.active && !p.picking) return null;

  const speedLabel =
    REPLAY_SPEEDS.find((s) => s.ms === replay.speedMs)?.label ?? '1x';
  return (
    <div
      data-testid="replay-bar"
      className={`absolute bottom-8 left-1/2 z-20 -translate-x-1/2 items-center gap-1 rounded border border-white/10 bg-neutral-900/90 px-1 py-0.5 ${p.className ?? 'flex'}`}
    >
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
          <button
            type="button"
            data-testid="replay-step-back"
            title="上一首（上一根 K 線）"
            aria-label="上一首（上一根 K 線）"
            className={`${glyphBtn} inline-flex items-center justify-center`}
            disabled={!replay.canStepBack}
            onClick={p.onStepBack}
          >
            <SkipBackIcon />
          </button>
          <button
            type="button"
            data-testid="replay-play"
            title="開始播放 K 線"
            aria-label="開始播放 K 線"
            className={glyphBtn}
            disabled={replay.playing || replay.atEnd}
            onClick={p.onPlay}
          >
            ▶
          </button>
          <button
            type="button"
            data-testid="replay-pause"
            title="暫停"
            aria-label="暫停"
            className={glyphBtn}
            disabled={!replay.playing}
            onClick={p.onPause}
          >
            ⏸
          </button>
          <button
            type="button"
            data-testid="replay-step"
            title="下一首（下一根 K 線）"
            aria-label="下一首（下一根 K 線）"
            className={`${glyphBtn} inline-flex items-center justify-center`}
            disabled={replay.atEnd}
            onClick={p.onStep}
          >
            <SkipForwardIcon />
          </button>
          <span ref={speedWrapRef} className="relative">
            <button
              type="button"
              data-testid="replay-speed"
              aria-label="重播速度"
              aria-expanded={speedOpen}
              className={btn}
              onClick={() => setSpeedOpen((o) => !o)}
            >
              {speedLabel} ▾
            </button>
            {speedOpen && (
              <div
                data-testid="replay-speed-menu"
                className="absolute bottom-full left-0 z-50 mb-1 w-28 rounded-md border border-white/10 bg-neutral-900/95 py-1 shadow-lg backdrop-blur-xl"
              >
                {REPLAY_SPEEDS.map((s) => (
                  <button
                    key={s.ms}
                    type="button"
                    data-testid={`replay-speed-${s.label}`}
                    onClick={() => {
                      p.onSpeed(s.ms);
                      closeSpeedMenu();
                    }}
                    className="flex h-8 w-full items-center gap-2 px-3 text-left text-xs text-neutral-200 hover:bg-white/10"
                  >
                    <span className="w-3 shrink-0 text-sky-400">
                      {s.ms === replay.speedMs ? '✓' : ''}
                    </span>
                    {s.label}
                  </button>
                ))}
              </div>
            )}
          </span>
        </>
      )}
    </div>
  );
}
