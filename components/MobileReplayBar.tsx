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
 * Thumb-friendly (controls h-11 / 44px), single row while active
 * (image style, 2026-12-05 replay-bar-image-style, Ryan: "就用圖
 * 上這幾個就好"): ⏮ prev, ▶ play, ⏸ pause, ⏭ next, speed, plus
 * a compact ✕ exit button (2026-12-06, Ryan: 補上 — the Toolbar
 * toggle is desktop-only, so mobile needs its own exit). ▶ and
 * ⏸ are SEPARATE buttons, not a toggle: ▶ starts (or resumes)
 * playback, ⏸ freezes it; each is disabled when it has nothing
 * to do (▶ while playing or at the end, ⏸ while paused). No time
 * display (the top bar already shows the interval; the replay
 * time lives on the pick line's axis label). Exit calls the same
 * engine stopReplay() as the desktop Toolbar toggle, so it gets
 * the fix3 exit fast-path (cached live data, instant restore).
 * During picking it shows the hint row + 開始重播 confirm +
 * 取消 (the pick line is dragged / tapped into place first).
 * Speeds come from REPLAY_SPEEDS (ReplayBar) so the two bars can
 * never drift apart. The speed <select> is text-base (16px) so
 * iOS does not auto-zoom on focus (same rule as the 2026-12-05
 * search-zoom fix). Bottom padding mirrors the capsule bar's
 * safe-area + margin so the bar sits the same height.
 *
 * (2026-12-06: the KNOWN GAP noted here before — mobile had no
 * direct exit from an active replay — is closed by the ✕ button
 * above.)
 */

import type { ReplayState } from '@/lib/chart-engine';
import {
  REPLAY_SPEEDS,
  SkipBackIcon,
  SkipForwardIcon,
} from '@/components/ReplayBar';

export interface MobileReplayBarProps {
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
  /** Exit the active replay (mobile only — the Toolbar toggle is
   *  desktop-only). Same engine stopReplay() as desktop. */
  onExit: () => void;
}

const controlBtn =
  'flex h-11 flex-1 items-center justify-center rounded-lg border border-tv-border text-sm text-tv-text-strong disabled:opacity-40';

/** Blue primary ▶ button (image style): the start/resume action. */
const playBtn =
  'flex h-11 flex-1 items-center justify-center rounded-lg bg-[#2962ff] text-base font-medium text-white disabled:opacity-40';

/** Neutral ⏸ button (image style): same frame as controlBtn,
 *  icon-sized text so the glyph reads like the ▶ button. */
const pauseBtn =
  'flex h-11 flex-1 items-center justify-center rounded-lg border border-tv-border text-base text-tv-text-strong disabled:opacity-40';

export default function MobileReplayBar(p: MobileReplayBarProps) {
  const { replay, picking } = p;
  return (
    <div
      data-testid="mobile-replay-bar"
      className="flex shrink-0 flex-col gap-1.5 border-t border-tv-border bg-tv-app px-3 pt-2 md:hidden"
      style={{
        paddingBottom:
          'max(1.5rem, calc(env(safe-area-inset-bottom) + 1.25rem))',
      }}
    >
      {picking && (
        <div className="flex items-center justify-between gap-2">
          <span
            data-testid="mobile-replay-pick-hint"
            className="min-w-0 flex-1 truncate text-xs font-medium text-tv-accent"
          >
            拖曳藍線或點一下圖表選起點
          </span>
        </div>
      )}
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
              className="flex h-11 flex-1 items-center justify-center rounded-lg border border-tv-border text-sm text-tv-text-strong"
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
              title="上一首（上一根 K 線）"
              aria-label="上一首（上一根 K 線）"
              className={controlBtn}
            >
              <SkipBackIcon />
            </button>
            <button
              data-testid="mobile-replay-play"
              onClick={p.onPlay}
              disabled={replay.playing || replay.atEnd}
              title="開始播放 K 線"
              aria-label="開始播放 K 線"
              className={playBtn}
            >
              ▶
            </button>
            <button
              data-testid="mobile-replay-pause"
              onClick={p.onPause}
              disabled={!replay.playing}
              title="暫停"
              aria-label="暫停"
              className={pauseBtn}
            >
              ⏸
            </button>
            <button
              data-testid="mobile-replay-step"
              onClick={p.onStep}
              disabled={replay.atEnd}
              title="下一首（下一根 K 線）"
              aria-label="下一首（下一根 K 線）"
              className={controlBtn}
            >
              <SkipForwardIcon />
            </button>
            <select
              data-testid="mobile-replay-speed"
              aria-label="重播速度"
              className="flex h-11 flex-1 items-center justify-center rounded-lg border border-tv-border bg-tv-app px-2 text-base text-tv-text-strong outline-none"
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
              title="退出重播"
              aria-label="退出重播"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-tv-border text-base text-tv-text-strong"
            >
              ✕
            </button>
          </>
        )}
      </div>
    </div>
  );
}
