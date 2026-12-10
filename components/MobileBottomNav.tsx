/**
 * components/MobileBottomNav.tsx — mobile-only bottom nav.
 *
 * TV home-page copy (2026-12-04, Ryan): full-width frosted bar with
 * small side margins, rounded-rect corners, icon stacked above label,
 * active tab = dark pill (NOT blue). Three tabs — 觀察清單 / 圖表 /
 * 選單 — built from a TABS config array so batch 2 inserts 探索 at
 * index 1 ([觀察清單, 探索, 圖表, 選單]). No badge on 選單 (we have
 * no notifications; TV's red dot is a notification badge).
 * Rendered on all mobile tabs (it is the way out of the watchlist /
 * menu pages — TV has no close button there either). The safe-area
 * bottom padding lives on this container (it is always rendered on
 * mobile), using the established MobileCapsules pattern. Hidden on
 * desktop (md:hidden on the root). The nav stays always visible
 * (TV scroll-hides it — interaction, not layout; not copied).
 */

'use client';

export type MobileTab = 'chart' | 'watchlist' | 'menu';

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
    <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M7 5h10M7 10h10M7 15h10" />
      <circle cx="3.5" cy="5" r="1" fill="currentColor" stroke="none" />
      <circle cx="3.5" cy="10" r="1" fill="currentColor" stroke="none" />
      <circle cx="3.5" cy="15" r="1" fill="currentColor" stroke="none" />
    </svg>
  );
}

function MenuIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
      <path d="M4 5.5h12M4 10h12M4 14.5h12" />
    </svg>
  );
}

interface TabDef {
  id: MobileTab;
  label: string;
  testid: string;
  Icon: () => React.JSX.Element;
}

/** Batch 2 inserts 探索 at index 1: [觀察清單, 探索, 圖表, 選單]. */
const TABS: TabDef[] = [
  { id: 'watchlist', label: '觀察清單', testid: 'mobile-nav-watchlist', Icon: ListIcon },
  { id: 'chart', label: '圖表', testid: 'mobile-nav-chart', Icon: HomeIcon },
  { id: 'menu', label: '選單', testid: 'mobile-nav-menu', Icon: MenuIcon },
];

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
        className="flex items-center rounded-[20px] border border-tv-border/60 bg-tv-app/80 p-1 shadow-2xl backdrop-blur-xl"
      >
        {TABS.map(({ id, label, testid, Icon }) => (
          <button
            key={id}
            type="button"
            data-testid={testid}
            aria-current={tab === id ? 'page' : undefined}
            onClick={() => onTabChange(id)}
            className={`flex flex-1 flex-col items-center justify-center gap-0.5 rounded-2xl py-1.5 text-[10px] font-medium ${
              tab === id
                ? 'bg-tv-elevated text-tv-text-strong'
                : 'text-tv-muted hover:text-tv-text'
            }`}
          >
            <Icon />
            {label}
          </button>
        ))}
      </nav>
    </div>
  );
}
