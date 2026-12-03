/**
 * components/MobileBottomNav.tsx — mobile-only bottom nav pill.
 *
 * TV-style frosted glass pill with two tabs: 圖表 (home) + 觀察清單.
 * Rendered on both mobile tabs (it is the way out of the watchlist
 * page — TV has no close button there either). The safe-area bottom
 * padding lives on this container (it is always rendered on mobile),
 * using the established MobileCapsules pattern. Hidden on desktop
 * (md:hidden on the root).
 */

'use client';

export type MobileTab = 'chart' | 'watchlist';

function HomeIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 10.5 10 3l7 7.5" />
      <path d="M5.5 9.5V17h9V9.5" />
    </svg>
  );
}

function ListIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
      <path d="M7 5h10M7 10h10M7 15h10" />
      <circle cx="3.5" cy="5" r="1" fill="currentColor" stroke="none" />
      <circle cx="3.5" cy="10" r="1" fill="currentColor" stroke="none" />
      <circle cx="3.5" cy="15" r="1" fill="currentColor" stroke="none" />
    </svg>
  );
}

export default function MobileBottomNav({
  tab,
  onTabChange,
}: {
  tab: MobileTab;
  onTabChange: (tab: MobileTab) => void;
}) {
  return (
    <div
      className="shrink-0 px-3 pt-1 md:hidden"
      style={{
        paddingBottom:
          'max(1.5rem, calc(env(safe-area-inset-bottom) + 1.25rem))',
      }}
    >
      <nav
        aria-label="主導覽"
        className="mx-auto flex max-w-[320px] items-center rounded-full border border-[#2a2e39]/60 bg-[#131722]/80 p-1 shadow-2xl backdrop-blur-xl"
      >
        <button
          type="button"
          data-testid="mobile-nav-chart"
          aria-current={tab === 'chart' ? 'page' : undefined}
          onClick={() => onTabChange('chart')}
          className={`flex flex-1 items-center justify-center gap-1.5 rounded-full py-2 text-xs font-medium ${
            tab === 'chart'
              ? 'bg-[#2962ff] text-white'
              : 'text-[#787b86] hover:text-[#d1d4dc]'
          }`}
        >
          <HomeIcon />
          圖表
        </button>
        <button
          type="button"
          data-testid="mobile-nav-watchlist"
          aria-current={tab === 'watchlist' ? 'page' : undefined}
          onClick={() => onTabChange('watchlist')}
          className={`flex flex-1 items-center justify-center gap-1.5 rounded-full py-2 text-xs font-medium ${
            tab === 'watchlist'
              ? 'bg-[#2962ff] text-white'
              : 'text-[#787b86] hover:text-[#d1d4dc]'
          }`}
        >
          <ListIcon />
          觀察清單
        </button>
      </nav>
    </div>
  );
}
