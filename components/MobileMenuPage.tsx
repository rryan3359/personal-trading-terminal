/**
 * components/MobileMenuPage.tsx — mobile-only menu page (TV home-page
 * copy, 2026-12-04). Only real rows: 帳號 (small avatar + name /
 * email — the mobile top-bar avatar moved here 2026-12-11, Ryan;
 * taps open the same account bottom sheet as the desktop avatar)
 * / 設定 (opens the existing ChartAppearanceDialog) / 登出
 * (existing handler) / 關於 (static).
 * TV's menu page is mostly account/social features (profile,
 * subscribe, refer, rate, help) that do not apply to a single-user
 * private terminal — all omitted, along with any TV branding.
 * No commit hash in 關於: NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA is not
 * exposed to the client (no vercel.json mapping, nothing in the
 * codebase reads it); do not wire a new env var for this.
 */

'use client';

import { useEffect, useState } from 'react';
import AccountMenu, { AvatarCircle } from '@/components/AccountMenu';
import DataSourcesAttribution from '@/components/DataSourcesAttribution';
import { fetchUserProfile, type UserProfile } from '@/lib/profile';

export default function MobileMenuPage({
  onOpenAppearanceSettings,
  onLogout,
  leaving = false,
}: {
  onOpenAppearanceSettings: () => void;
  onLogout: () => void;
  /** Collapse transition (2026-12-05): true while the page is
   *  animating out before an expand back to the chart — the root
   *  plays tab-out and stops taking taps. Otherwise the root plays
   *  the tab-in mount animation. */
  leaving?: boolean;
}) {
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [imgFailed, setImgFailed] = useState(false);
  /** Account sheet open state (controlled AccountMenu below). */
  const [accountOpen, setAccountOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetchUserProfile().then((p) => {
      if (!cancelled) setProfile(p);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div
      data-testid="mobile-menu-page"
      className={`flex h-full min-h-0 min-w-0 flex-1 flex-col bg-tv-app text-tv-text md:hidden ${
        leaving
          ? 'pointer-events-none animate-[tab-out_200ms_ease-in_forwards]'
          : 'animate-[tab-in_200ms_ease-out]'
      }`}
    >
      {/* Top bar: centred title only (no bell / message / gear —
          TV's are notification / social / account affordances). */}
      <div className="flex shrink-0 items-center justify-center border-b border-tv-border px-2 py-2.5">
        <span className="text-sm font-semibold text-tv-text-strong">
          選單
        </span>
      </div>
      {/* Bottom padding (2026-12-05): the mini bar floats over the
          content's bottom edge, so the last item needs ~64px of
          clearance to stay reachable above the capsule. */}
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-16 pt-3">
        {/* 帳號 (2026-12-11, Ryan: the mobile top-bar avatar is
            gone; the account lives here). Small avatar + name /
            email; taps open the same account bottom sheet as the
            desktop avatar (Google account / 首頁 / 語言 / 資訊 /
            登出, unchanged). */}
        <button
          type="button"
          data-testid="mobile-menu-account"
          onClick={() => setAccountOpen(true)}
          className="flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left hover:bg-tv-hover"
        >
          <AvatarCircle
            profile={profile}
            imgFailed={imgFailed}
            onImgError={() => setImgFailed(true)}
            sizeClass="h-8 w-8"
            textClass="text-sm"
          />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-semibold text-tv-text-strong">
              {profile?.name ?? profile?.email ?? '帳號'}
            </span>
            {profile?.name !== null && profile?.name !== undefined && (
              <span className="block truncate text-xs text-tv-muted">
                {profile.email}
              </span>
            )}
          </span>
          <span aria-hidden className="text-tv-muted">
            ›
          </span>
        </button>
        <div className="my-1 border-t border-tv-border" aria-hidden="true" />
        <button
          type="button"
          data-testid="mobile-menu-settings"
          onClick={onOpenAppearanceSettings}
          className="flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left text-sm text-tv-text-strong hover:bg-tv-hover"
        >
          <span aria-hidden className="text-base leading-none text-tv-text-2">
            ⚙
          </span>
          <span className="min-w-0 flex-1">設定</span>
          <span aria-hidden className="text-tv-muted">
            ›
          </span>
        </button>
        <button
          type="button"
          data-testid="mobile-menu-logout"
          onClick={onLogout}
          className="flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left text-sm font-medium text-tv-down hover:bg-tv-hover"
        >
          <span aria-hidden className="text-base leading-none">
            ⏻
          </span>
          <span className="min-w-0 flex-1">登出</span>
        </button>

        <p className="px-3 pb-1 pt-5 text-xs font-semibold text-tv-text-2">
          關於
        </p>
        <div className="rounded-xl bg-tv-panel px-3 py-3 text-xs leading-relaxed text-tv-text-2">
          <p className="font-semibold text-tv-text-strong">
            Personal Trading Terminal
          </p>
          <div className="mt-1.5">
            <DataSourcesAttribution />
          </div>
          <p className="mt-1.5 break-all">
            https://personal-trading-terminal-nine.vercel.app
          </p>
        </div>
      </div>
      {/* Account sheet, opened from the 帳號 row above. No avatar
          button here (hideAvatar) — the sheet is portalled to
          document.body, so it shows above this page. */}
      <AccountMenu
        onLogout={onLogout}
        hideAvatar
        open={accountOpen}
        onOpenChange={setAccountOpen}
      />
    </div>
  );
}
