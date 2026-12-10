/**
 * POST /api/logout — clear the session cookie.
 *
 * Always returns `{ ok: true }` with a Set-Cookie that clears
 * `ptt_session` (same Path and attributes as login, Max-Age 0, plus
 * an epoch Expires as a second belt-and-braces measure). The Google
 * display-profile cookie (`ptt_profile`, set by the sign-in
 * callback for the account menu avatar) is cleared the same way.
 * Logout is idempotent: calling it while already logged out is a
 * harmless no-op that still returns 200.
 *
 * No env vars are read (clearing needs no signature) and the login
 * rate-limit counter is not touched (logout is not a failed attempt).
 * proxy.ts lets /api/logout through without a session (see its
 * public through-routes list).
 *
 * Limitation (honest, by design): the session is a stateless HMAC
 * cookie — there is no server-side session table to revoke. Logout
 * only clears the cookie in *this* browser; a cookie value copied
 * out beforehand still validates until its expiry (max 30 days).
 * Server-side revocation would need a session blacklist store and
 * is out of scope for Phase 1.
 */

import { NextResponse } from 'next/server';

const COOKIE_NAME = 'ptt_session';
/** Display profile set by the Google sign-in callback (the account
 *  menu avatar). Cleared on logout with the session, same Path and
 *  attributes, so a stale picture/name never survives sign-out. */
const PROFILE_COOKIE = 'ptt_profile';

export async function POST() {
  const res = NextResponse.json({ ok: true });
  res.cookies.set(COOKIE_NAME, '', {
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    path: '/',
    maxAge: 0,
    expires: new Date(0),
  });
  res.cookies.set(PROFILE_COOKIE, '', {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: '/',
    maxAge: 0,
    expires: new Date(0),
  });
  return res;
}
