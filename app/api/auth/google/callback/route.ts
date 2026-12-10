/**
 * GET /api/auth/google/callback — finish Google sign-in.
 *
 * Registered as the OAuth redirect URI in Google Cloud Console:
 *   https://personal-trading-terminal-nine.vercel.app/api/auth/google/callback
 *
 * Steps, in order (fail closed at every step):
 *   1. Google-side error (e.g. the user cancelled consent) -> /login.
 *   2. `state` must match the one-time cookie from the start route
 *      (constant-time compare); `code` + verifier cookie must be present.
 *      The one-time cookies are cleared on EVERY outcome — they are
 *      spent whether the login succeeds or not.
 *   3. Exchange the code for an access token (PKCE verifier included).
 *   4. Fetch the user's email from Google's userinfo endpoint and check
 *      it against ALLOWED_GOOGLE_EMAIL. `email_verified` must be true.
 *      Any other Google account is rejected with `not_allowed`.
 *   5. Issue the SAME session cookie as POST /api/auth
 *      (`ptt_session = ${expiry}.${HMAC-SHA256(SESSION_SECRET, expiry)}`,
 *      httpOnly, Secure, SameSite=Lax, Path=/, 30 days) and redirect
 *      to /. The gate in proxy.ts verifies this exact format, so Google
 *      sign-in and password sign-in are interchangeable from its point
 *      of view. The Google access token is used once here and never
 *      stored.
 */

import { createHmac } from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import {
  constantTimeEqual,
  exchangeCodeForAccessToken,
  fetchGoogleUserInfo,
  getAllowedGoogleEmail,
  googleAuthEnabled,
  OAUTH_STATE_COOKIE,
  OAUTH_VERIFIER_COOKIE,
} from '@/lib/google-auth';

const COOKIE_NAME = 'ptt_session';
/** Display profile for the account menu avatar (Google sign-in
 *  only): base64url JSON { email, name, picture }. httpOnly, so
 *  client JS never reads or tampers with it — GET /api/auth/me
 *  serves it after verifying the session. Password sign-in never
 *  sets it; /api/auth/me then falls back to the allowlisted email
 *  with no name/picture. Cleared by POST /api/logout. */
const PROFILE_COOKIE = 'ptt_profile';
const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;

/** Clear the one-time state/verifier cookies on a response. */
function clearOAuthCookies(res: NextResponse): void {
  const opts = {
    httpOnly: true,
    secure: true,
    sameSite: 'lax' as const,
    path: '/',
    maxAge: 0,
    expires: new Date(0),
  };
  res.cookies.set(OAUTH_STATE_COOKIE, '', opts);
  res.cookies.set(OAUTH_VERIFIER_COOKIE, '', opts);
}

/** Redirect to /login with an error code, spending the one-time cookies. */
function loginError(request: NextRequest, error: string): NextResponse {
  const res = NextResponse.redirect(
    new URL(`/login?error=${error}`, request.url),
  );
  clearOAuthCookies(res);
  return res;
}

export async function GET(request: NextRequest) {
  // Reading search params keeps this handler dynamic under
  // cacheComponents (same as the other GET routes).
  const params = request.nextUrl.searchParams;

  if (params.get('error') === 'access_denied') {
    return loginError(request, 'cancelled');
  }
  if (params.get('error')) {
    return loginError(request, 'google_error');
  }

  if (!googleAuthEnabled()) {
    return loginError(request, 'not_configured');
  }

  const code = params.get('code');
  const state = params.get('state');
  const stateCookie = request.cookies.get(OAUTH_STATE_COOKIE)?.value;
  const verifier = request.cookies.get(OAUTH_VERIFIER_COOKIE)?.value;

  if (
    !code ||
    !state ||
    !stateCookie ||
    !verifier ||
    !constantTimeEqual(state, stateCookie)
  ) {
    return loginError(request, 'expired');
  }

  const secret = process.env.SESSION_SECRET;
  if (!secret) {
    return loginError(request, 'google_error');
  }

  const accessToken = await exchangeCodeForAccessToken(code, verifier);
  if (!accessToken) {
    return loginError(request, 'google_error');
  }

  const userInfo = await fetchGoogleUserInfo(accessToken);
  const allowed = getAllowedGoogleEmail();
  if (
    !userInfo ||
    !userInfo.emailVerified ||
    !allowed ||
    userInfo.email !== allowed
  ) {
    return loginError(request, 'not_allowed');
  }

  // Same session cookie as POST /api/auth (see its header comment for
  // the format). The Google access token is dropped here, never stored.
  // The display profile goes in its own httpOnly cookie (see the
  // PROFILE_COOKIE comment above) for the account menu avatar.
  const expiry = Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS;
  const sig = createHmac('sha256', secret)
    .update(String(expiry))
    .digest('hex');
  const res = NextResponse.redirect(new URL('/', request.url));
  res.cookies.set(COOKIE_NAME, `${expiry}.${sig}`, {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: '/',
    maxAge: SESSION_TTL_SECONDS,
  });
  res.cookies.set(
    PROFILE_COOKIE,
    Buffer.from(
      JSON.stringify({
        email: userInfo.email,
        name: userInfo.name,
        picture: userInfo.picture,
      }),
    ).toString('base64url'),
    {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/',
      maxAge: SESSION_TTL_SECONDS,
    },
  );
  clearOAuthCookies(res);
  return res;
}
