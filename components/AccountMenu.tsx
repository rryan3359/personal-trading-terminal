'use client';

/**
 * components/AccountMenu.tsx — circular avatar at the far left of
 * the desktop top bar (Toolbar) and the account menu it opens,
 * TV-style (2026-12-11, Ryan). On mobile the top-bar avatar is
 * gone (2026-12-11, Ryan: the account lives in the menu page) —
 * the menu page renders this component with hideAvatar + a
 * controlled `open` prop and opens the same bottom sheet from its
 * 帳號 row. Desktop is unchanged.
 *
 * Avatar: the Google profile picture when sign-in provided one,
 * otherwise a deterministic-colour circle with the email's first
 * letter. No notification badge — there is no notification system.
 * Profile comes from GET /api/auth/me (see lib/profile.ts).
 *
 * Menu (five items only, nothing else):
 *   1. Google account row — avatar + name / email, display-only
 *      (clicking does nothing; there is no account switching).
 *   2. 首頁 — listed for later; taps show a "即將推出" toast and
 *      do NOT navigate anywhere (the page does not exist yet).
 *   3. 語言 — shows the current language (繁體中文) and opens a
 *      language picker. Only 繁體中文 is shipped today; English is
 *      listed as 即將推出 and is not selectable — the picker never
 *      writes a language with no translations. Full English i18n
 *      is a separate later task.
 *   4. 資訊 — data sources (moved here from the status bar +
 *      watchlist footer 2026-12-11, Ryan): Binance（現貨）·
 *      OKX（現貨）· Yahoo Finance（台股／美股／指數）.
 *   5. 登出 — the existing logout handler (red text).
 *
 * Desktop: a fixed dropdown panel anchored under the avatar.
 * Mobile: a bottom sheet (backdrop tap / ✕ / Esc / swipe down to
 * close). Both are portalled to document.body so no transformed
 * ancestor (chart collapse animation) can misplace them.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  avatarColorForEmail,
  avatarInitial,
  fetchUserProfile,
  type UserProfile,
} from '@/lib/profile';
import { loadString, saveString, STORAGE_KEYS } from '@/lib/store';

type MenuView = 'main' | 'language' | 'info';

/** Language the UI actually ships. English is a later i18n task. */
const CURRENT_LANGUAGE = 'zh-TW';
const LANGUAGE_LABEL: Record<string, string> = {
  'zh-TW': '繁體中文',
};

function HomeIcon() {
  return (
    <svg width={17} height={17} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
      <path d="M9 22V12h6v10" />
    </svg>
  );
}

function GlobeIcon() {
  return (
    <svg width={17} height={17} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="10" />
      <path d="M2 12h20" />
      <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
    </svg>
  );
}

function LogoutIcon() {
  return (
    <svg width={17} height={17} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
      <path d="M16 17l5-5-5-5" />
      <path d="M21 12H9" />
    </svg>
  );
}

function InfoIcon() {
  return (
    <svg width={17} height={17} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="10" />
      <path d="M12 16v-4" />
      <path d="M12 8h.01" />
    </svg>
  );
}

function PersonIcon() {
  return (
    <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
      <circle cx="12" cy="7" r="4" />
    </svg>
  );
}

/** Avatar circle: picture, initial fallback, or a person glyph
 *  while the profile is still loading. Exported for the mobile
 *  menu page's 帳號 row (same rendering as the top-bar avatar). */
export function AvatarCircle({
  profile,
  imgFailed,
  onImgError,
  sizeClass,
  textClass,
}: {
  profile: UserProfile | null;
  imgFailed: boolean;
  onImgError: () => void;
  sizeClass: string;
  textClass: string;
}) {
  if (profile === null) {
    return (
      <span
        className={`flex ${sizeClass} shrink-0 items-center justify-center rounded-full bg-tv-border text-tv-text-2`}
        aria-hidden="true"
      >
        <PersonIcon />
      </span>
    );
  }
  if (profile.picture !== null && !imgFailed) {
    return (
      <span
        className={`block ${sizeClass} shrink-0 overflow-hidden rounded-full`}
        aria-hidden="true"
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- Google
            avatar URL, not a local asset; next/image adds nothing here. */}
        <img
          src={profile.picture}
          alt=""
          referrerPolicy="no-referrer"
          onError={onImgError}
          className="h-full w-full object-cover"
          draggable={false}
        />
      </span>
    );
  }
  return (
    <span
      className={`flex ${sizeClass} shrink-0 items-center justify-center rounded-full ${textClass} font-semibold text-white`}
      style={{ backgroundColor: avatarColorForEmail(profile.email) }}
      aria-hidden="true"
    >
      {avatarInitial(profile.email)}
    </span>
  );
}

export default function AccountMenu({
  onLogout,
  hideAvatar = false,
  open: openProp,
  onOpenChange,
}: {
  /** Log out: clear the session cookie and return to /login. */
  onLogout: () => void;
  /** Hide the avatar button — the sheet is opened externally via
   *  the controlled `open` prop (mobile menu page, 2026-12-11:
   *  the top-left avatar is gone on mobile; the menu page's
   *  帳號 row opens the sheet). */
  hideAvatar?: boolean;
  /** Controlled open state (mobile menu page). When omitted, the
   *  avatar button owns the state as before (desktop top bar). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [imgFailed, setImgFailed] = useState(false);
  const [openInternal, setOpenInternal] = useState(false);
  const controlled = openProp !== undefined;
  const open = controlled ? openProp : openInternal;
  const setOpen = useCallback(
    (v: boolean) => {
      if (controlled) onOpenChange?.(v);
      else setOpenInternal(v);
    },
    [controlled, onOpenChange],
  );
  const [view, setView] = useState<MenuView>('main');
  /** Current UI language. State, not a render-time localStorage
   *  read (SSR has no window; the mount effect below syncs the
   *  stored value once, like the page's other persisted state). */
  const [language, setLanguage] = useState<string>(CURRENT_LANGUAGE);
  const [anchor, setAnchor] = useState<{ left: number; top: number } | null>(
    null,
  );
  const [toast, setToast] = useState<string | null>(null);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Bottom-sheet swipe-down to close (mobile): finger start Y and
  // live offset, applied straight to the sheet element.
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const sheetDragRef = useRef<{ startY: number; dy: number } | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchUserProfile().then((p) => {
      if (!cancelled) setProfile(p);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  /* eslint-disable react-hooks/set-state-in-effect -- one-time mount
     sync from localStorage (an external system); a lazy initializer
     would read window during SSR and mismatch hydration. */
  useEffect(() => {
    const stored = loadString(STORAGE_KEYS.language, CURRENT_LANGUAGE);
    if (LANGUAGE_LABEL[stored] !== undefined) setLanguage(stored);
  }, []);
  /* eslint-enable react-hooks/set-state-in-effect */

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const showToast = useCallback((msg: string) => {
    if (toastTimerRef.current !== null) {
      clearTimeout(toastTimerRef.current);
    }
    setToast(msg);
    toastTimerRef.current = setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 1600);
  }, []);

  const close = useCallback(() => {
    setOpen(false);
    setView('main');
  }, [setOpen]);

  const openMenu = useCallback(() => {
    const btn = btnRef.current;
    if (btn) {
      const r = btn.getBoundingClientRect();
      setAnchor({
        left: Math.max(8, Math.min(r.left, window.innerWidth - 280 - 8)),
        top: r.bottom + 4,
      });
    }
    setView('main');
    setOpen(true);
  }, [setOpen]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, close]);

  // Bottom-sheet drag: pull down to dismiss (mobile). The sheet
  // follows the finger while dragging; past 70px it closes, else
  // it springs back.
  const onSheetTouchStart = (e: React.TouchEvent) => {
    sheetDragRef.current = { startY: e.touches[0].clientY, dy: 0 };
  };
  const onSheetTouchMove = (e: React.TouchEvent) => {
    const drag = sheetDragRef.current;
    const el = sheetRef.current;
    if (drag === null || el === null) return;
    drag.dy = Math.max(0, e.touches[0].clientY - drag.startY);
    el.style.transform = `translateY(${drag.dy}px)`;
  };
  const onSheetTouchEnd = () => {
    const drag = sheetDragRef.current;
    const el = sheetRef.current;
    sheetDragRef.current = null;
    if (drag === null || el === null) return;
    el.style.transform = '';
    if (drag.dy > 70) close();
  };

  const languageLabel =
    LANGUAGE_LABEL[language] ?? LANGUAGE_LABEL[CURRENT_LANGUAGE];

  const menuBody = (
    <>
      {view === 'main' ? (
        <>
          {/* Google account — display only, not a button: there is
              no account switching. */}
          <div
            className="flex items-center gap-3 px-3 pb-1 pt-2"
            data-testid="account-menu-profile"
          >
            <AvatarCircle
              profile={profile}
              imgFailed={imgFailed}
              onImgError={() => setImgFailed(true)}
              sizeClass="h-10 w-10"
              textClass="text-base"
            />
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-semibold text-tv-text-strong">
                {profile?.name ?? profile?.email ?? '帳號'}
              </div>
              {profile?.name !== null && profile?.name !== undefined && (
                <div className="truncate text-xs text-tv-muted">
                  {profile.email}
                </div>
              )}
            </div>
          </div>

          <div className="my-1 border-t border-tv-border" aria-hidden="true" />

          <button
            type="button"
            data-testid="account-menu-home"
            onClick={() => {
              close();
              showToast('首頁即將推出');
            }}
            className="flex w-full items-center gap-3 rounded-md px-3 py-2.5 text-left text-sm text-tv-text-strong hover:bg-tv-hover"
          >
            <span className="text-tv-text-2">
              <HomeIcon />
            </span>
            首頁
          </button>
          <button
            type="button"
            data-testid="account-menu-language"
            onClick={() => setView('language')}
            className="flex w-full items-center gap-3 rounded-md px-3 py-2.5 text-left text-sm text-tv-text-strong hover:bg-tv-hover"
          >
            <span className="text-tv-text-2">
              <GlobeIcon />
            </span>
            <span className="min-w-0 flex-1">語言</span>
            <span className="text-xs text-tv-muted">
              {languageLabel} ›
            </span>
          </button>
          <button
            type="button"
            data-testid="account-menu-info"
            onClick={() => setView('info')}
            className="flex w-full items-center gap-3 rounded-md px-3 py-2.5 text-left text-sm text-tv-text-strong hover:bg-tv-hover"
          >
            <span className="text-tv-text-2">
              <InfoIcon />
            </span>
            <span className="min-w-0 flex-1">資訊</span>
            <span className="text-xs text-tv-muted">›</span>
          </button>

          <div className="my-1 border-t border-tv-border" aria-hidden="true" />

          <button
            type="button"
            data-testid="account-menu-logout"
            onClick={onLogout}
            className="flex w-full items-center gap-3 rounded-md px-3 py-2.5 text-left text-sm font-medium text-tv-down hover:bg-tv-hover"
          >
            <span>
              <LogoutIcon />
            </span>
            登出
          </button>
        </>
      ) : view === 'info' ? (
        <>
          <div className="flex items-center gap-2 px-1 pb-1 pt-2">
            <button
              type="button"
              data-testid="account-menu-info-back"
              onClick={() => setView('main')}
              aria-label="返回"
              className="flex h-7 w-7 items-center justify-center rounded text-tv-text-2 hover:bg-tv-hover hover:text-tv-text-strong"
            >
              ‹
            </button>
            <span className="text-sm font-semibold text-tv-text-strong">
              資訊
            </span>
          </div>
          {/* Data sources (moved here from the status bar + watchlist
              footer 2026-12-11, Ryan). The watchlist's "點選切換圖表"
              hint is left behind — it only made sense in the list. */}
          <p
            data-testid="account-menu-info-content"
            className="px-3 pb-2 pt-1 text-xs leading-relaxed text-tv-muted"
          >
            資料來源：Binance（現貨）· OKX（現貨）· Yahoo Finance
            （台股／美股／指數）
          </p>
        </>
      ) : (
        <>
          <div className="flex items-center gap-2 px-1 pb-1 pt-2">
            <button
              type="button"
              data-testid="account-menu-language-back"
              onClick={() => setView('main')}
              aria-label="返回"
              className="flex h-7 w-7 items-center justify-center rounded text-tv-text-2 hover:bg-tv-hover hover:text-tv-text-strong"
            >
              ‹
            </button>
            <span className="text-sm font-semibold text-tv-text-strong">
              語言
            </span>
          </div>
          <button
            type="button"
            data-testid="account-menu-language-zh-TW"
            onClick={() => {
              saveString(STORAGE_KEYS.language, 'zh-TW');
              setLanguage('zh-TW');
              close();
            }}
            className="flex w-full items-center gap-3 rounded-md px-3 py-2.5 text-left text-sm text-tv-text-strong hover:bg-tv-hover"
          >
            <span className="w-4 shrink-0 text-tv-accent">✓</span>
            繁體中文
          </button>
          <button
            type="button"
            data-testid="account-menu-language-en"
            aria-disabled="true"
            onClick={() => showToast('英文版即將推出')}
            className="flex w-full items-center gap-3 rounded-md px-3 py-2.5 text-left text-sm text-tv-muted"
          >
            <span className="w-4 shrink-0" />
            English
            <span className="ml-auto rounded-full bg-tv-border px-2 py-0.5 text-[11px] text-tv-text-2">
              即將推出
            </span>
          </button>
          <p className="px-3 pb-1 pt-1 text-xs leading-relaxed text-tv-muted">
            語言依繁體中文 → 英文順序推出，英文翻譯之後另行推出。
          </p>
        </>
      )}
    </>
  );

  return (
    <>
      {!hideAvatar && (
        <button
          ref={btnRef}
          type="button"
          onClick={() => (open ? close() : openMenu())}
          aria-label="帳號選單"
          aria-expanded={open}
          data-testid="account-avatar"
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full ring-1 ring-tv-border hover:ring-tv-text-2"
        >
          <AvatarCircle
            profile={profile}
            imgFailed={imgFailed}
            onImgError={() => setImgFailed(true)}
            sizeClass="h-7 w-7"
            textClass="text-xs"
          />
        </button>
      )}

      {open &&
        createPortal(
          <div className="fixed inset-0 z-50" role="dialog" aria-label="帳號選單">
            <div
              className="absolute inset-0 bg-black/60 md:bg-transparent"
              onClick={close}
              aria-hidden="true"
            />
            {/* Mobile: bottom sheet. */}
            <div
              ref={sheetRef}
              data-testid="account-menu-sheet"
              className="absolute inset-x-0 bottom-0 max-h-[70vh] overflow-y-auto rounded-t-2xl border-t border-tv-border bg-tv-panel/90 px-2 pb-6 pt-2 backdrop-blur-xl md:hidden"
              onTouchStart={onSheetTouchStart}
              onTouchMove={onSheetTouchMove}
              onTouchEnd={onSheetTouchEnd}
            >
              <div
                className="mx-auto mb-1 h-1 w-10 rounded-full bg-tv-border"
                aria-hidden="true"
              />
              {menuBody}
            </div>
            {/* Desktop: dropdown panel anchored under the avatar. */}
            {anchor !== null && (
              <div
                data-testid="account-menu-dropdown"
                className="fixed hidden w-[280px] rounded-md border border-tv-border bg-tv-panel/90 py-1 shadow-tv-menu backdrop-blur-xl md:block"
                style={{ left: anchor.left, top: anchor.top }}
              >
                {menuBody}
              </div>
            )}
          </div>,
          document.body,
        )}

      {toast !== null &&
        createPortal(
          <div
            className="pointer-events-none fixed bottom-24 left-1/2 z-[60] -translate-x-1/2 whitespace-nowrap rounded-full border border-tv-border bg-black/80 px-4 py-2 text-sm text-white shadow-2xl backdrop-blur-xl md:bottom-8"
            data-testid="account-menu-toast"
            role="status"
          >
            {toast}
          </div>,
          document.body,
        )}
    </>
  );
}
