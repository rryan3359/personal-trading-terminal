/**
 * proxy.ts — site access gate (single-password, HMAC cookie session).
 *
 * Runs before every matched request:
 *   - /login, /api/auth, /api/auth/google, /api/auth/google/callback,
 *     /api/logout and /robots.txt are public through-routes.
 *   - Authenticated requests (valid session cookie) pass through.
 *   - Unauthenticated /api/* requests get 401 JSON.
 *   - Unauthenticated page requests redirect to /login.
 *   - Every response the proxy touches carries X-Robots-Tag: noindex.
 *
 * Session cookie value: `${expiry}.${hmacHex}` where
 *   expiry  = unix seconds, now + 30 days
 *   hmacHex = HMAC-SHA256(SESSION_SECRET, expiry as a decimal string)
 * The same format is produced by POST /api/auth (app/api/auth/route.ts).
 * The two files intentionally duplicate the tiny verify helper instead of
 * importing a shared module: Next.js Proxy is meant to run separately
 * from render code and must not rely on shared modules/globals.
 *
 * Fail closed: if SESSION_SECRET is not set, no cookie can ever validate.
 * Secrets are read only from process.env on the server; nothing here is
 * ever bundled for the browser.
 *
 * WHY proxy.ts, NOT middleware.ts (deviation from Ryan's spec, 2026-12-03):
 * Ryan specified middleware.ts, but in the installed Next 16.4.6 the
 * `middleware` convention is deprecated and — critically — still runs on
 * the Edge Runtime, where `node:crypto` (createHmac / timingSafeEqual,
 * needed for the HMAC session and constant-time compares) is NOT
 * supported: `next build` warns "A Node.js module is loaded
 * ('node:crypto') which is not supported in the Edge Runtime", and a
 * dev-server probe of GET / with middleware.ts returned HTTP 500.
 * Next 16 renamed middleware to `proxy`, and proxy defaults to the
 * Node.js runtime, where node:crypto works. The logic is identical;
 * only the file name and exported function name changed
 * (middleware -> proxy). See node_modules/next/dist/docs/01-app/
 * 02-guides/upgrading/version-16.md § "middleware to proxy".
 */

import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

export const config = {
  // Every page and every /api/* route; only the static-asset paths Ryan
  // listed are excluded (plus the two PEAK app-icon paths, approved
  // 2026-12-11 so iOS can fetch the home-screen icon without a session).
  // /login, /api/auth (+ /api/auth/google and its callback), /api/logout
  // and /robots.txt are let through in the function body instead, so
  // they stay covered by X-Robots-Tag.
  matcher: ['/((?!_next/static|_next/image|favicon.ico|apple-icon.png|icon.png).*)'],
};

const COOKIE_NAME = 'ptt_session';

/**
 * Constant-time string comparison. Both sides are SHA-256 hashed first,
 * so the buffers passed to timingSafeEqual are always 32 bytes (no
 * length-mismatch throw) and the comparison leaks no length information.
 */
function constantTimeEqual(a: string, b: string): boolean {
  const da = createHash('sha256').update(a, 'utf8').digest();
  const db = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(da, db);
}

function isSessionValid(request: NextRequest): boolean {
  const secret = process.env.SESSION_SECRET;
  if (!secret) return false; // fail closed: no secret, no valid session
  const raw = request.cookies.get(COOKIE_NAME)?.value;
  if (!raw) return false;
  const dot = raw.lastIndexOf('.');
  if (dot <= 0) return false;
  const expiryStr = raw.slice(0, dot);
  const sig = raw.slice(dot + 1);
  if (!/^\d+$/.test(expiryStr) || !sig) return false;
  const expiry = Number(expiryStr);
  if (!Number.isFinite(expiry) || expiry <= Math.floor(Date.now() / 1000)) {
    return false;
  }
  const expected = createHmac('sha256', secret).update(expiryStr).digest('hex');
  return constantTimeEqual(sig, expected);
}

function withNoIndex(res: NextResponse): NextResponse {
  res.headers.set('X-Robots-Tag', 'noindex');
  return res;
}

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const authed = isSessionValid(request);

  if (pathname === '/login') {
    // Already logged in: bounce to the terminal instead of showing login.
    if (authed) return withNoIndex(NextResponse.redirect(new URL('/', request.url)));
    return withNoIndex(NextResponse.next());
  }

  // Public through-routes: the login endpoint, the Google sign-in
  // start + callback (they run before any session exists), the logout
  // endpoint (logout while logged out is a harmless no-op, not a 401)
  // and robots.txt.
  if (
    pathname === '/api/auth' ||
    pathname === '/api/auth/google' ||
    pathname === '/api/auth/google/callback' ||
    pathname === '/api/logout' ||
    pathname === '/robots.txt'
  ) {
    return withNoIndex(NextResponse.next());
  }

  if (authed) return withNoIndex(NextResponse.next());

  if (pathname.startsWith('/api/')) {
    return withNoIndex(NextResponse.json({ error: 'unauthorized' }, { status: 401 }));
  }

  return withNoIndex(NextResponse.redirect(new URL('/login', request.url)));
}
