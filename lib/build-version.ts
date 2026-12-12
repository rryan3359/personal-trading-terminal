'use client';

/**
 * build-version.ts — stale-JS guard for the iOS home-screen
 * shortcut (2026-12-12 drawing-lag round 2).
 *
 * Deployed cache headers are already correct (HTML
 * `max-age=0, must-revalidate`, hashed JS chunks immutable), but a
 * home-screen web app / suspended Safari page can be resumed from
 * memory without any network fetch, so it keeps running the JS it
 * was opened with — across deploys. This guard checks the server's
 * build version on mount and whenever the page becomes visible /
 * is restored from bfcache, and reloads once when the server has a
 * newer build than the running bundle.
 *
 * The running bundle's version is inlined at build time from
 * Vercel's VERCEL_GIT_COMMIT_SHA (next.config.ts `env`); the server
 * reports the same value from /api/version. Local dev has neither
 * ('dev' on both sides) and never reloads. A sessionStorage marker
 * prevents a reload loop if the reload still lands on old JS.
 */

const RUNNING_VERSION = process.env.NEXT_PUBLIC_BUILD_VERSION ?? 'dev';
const RELOAD_MARKER = 'ptt:build-reload-for';

async function checkBuildVersion(): Promise<void> {
  if (RUNNING_VERSION === 'dev') return;
  try {
    const res = await fetch(`/api/version?t=${Date.now()}`, {
      cache: 'no-store',
    });
    if (!res.ok) return;
    const json = (await res.json()) as { version?: unknown };
    const serverVersion =
      typeof json.version === 'string' ? json.version : null;
    if (
      serverVersion === null ||
      serverVersion === 'dev' ||
      serverVersion === RUNNING_VERSION
    ) {
      return;
    }
    if (sessionStorage.getItem(RELOAD_MARKER) === serverVersion) return;
    sessionStorage.setItem(RELOAD_MARKER, serverVersion);
    window.location.reload();
  } catch {
    /* Offline / transient failure: keep running, retry next resume. */
  }
}

/** Start the guard; returns a cleanup function. */
export function startBuildVersionGuard(): () => void {
  void checkBuildVersion();
  const onVisible = () => {
    if (document.visibilityState === 'visible') void checkBuildVersion();
  };
  const onPageShow = (e: PageTransitionEvent) => {
    if (e.persisted) void checkBuildVersion();
  };
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('pageshow', onPageShow);
  return () => {
    document.removeEventListener('visibilitychange', onVisible);
    window.removeEventListener('pageshow', onPageShow);
  };
}
