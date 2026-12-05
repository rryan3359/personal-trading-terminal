'use client';

import type { ReplayState } from '@/lib/chart-engine';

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

export default function ReplayBar(p: ReplayBarProps) {
  const { replay } = p;
  return (
    <div
      data-testid="replay-bar"
      className={`absolute left-1/2 top-2 z-20 -translate-x-1/2 items-center gap-1 rounded border border-white/10 bg-neutral-900/90 px-1 py-0.5 ${p.className ?? 'flex'}`}
    >
      {!replay.active && !p.picking && (
        <button className={btn} onClick={p.onPick}>
          重播
        </button>
      )}
      {p.picking && (
        <>
          <span className="px-2 text-xs text-sky-300">
            點擊圖表選擇起點（Esc 取消）
          </span>
          <button className={btn} onClick={p.onCancelPick}>
            取消
          </button>
        </>
      )}
      {replay.active && (
        <>
          <button
            className={btn}
            disabled={replay.atEnd}
            onClick={replay.playing ? p.onPause : p.onPlay}
          >
            {replay.playing ? '暫停' : '播放'}
          </button>
          <button className={btn} disabled={replay.atEnd} onClick={p.onStep}>
            下一根
          </button>
          <select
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
          <button className={btn} onClick={p.onExit}>
            退出重播
          </button>
        </>
      )}
    </div>
  );
}
