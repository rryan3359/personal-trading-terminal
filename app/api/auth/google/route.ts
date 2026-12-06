/**
 * GET /api/auth/google — start Google sign-in (OAuth 2.0 + PKCE).
 *
 * Generates a random `state` (CSRF) and PKCE `code_verifier`, stores
 * both in short-lived httpOnly cookies (10 min), and redirects to
 * Google's authorization page. The callback route
 * (/api/auth/google/callback) verifies the state, exchanges the code,
 * checks the email against the allowlist, and only then issues the
 * session cookie.
 *
 * The one-time cookies are SameSite=Lax: the callback is a top-level
 * GET navigation back from Google, and Lax cookies are sent on those.
 * SameSite=Strict would NOT be sent on the cross-site return trip.
 *
 * Fail closed: when Google sign-in is not configured (missing env),
 * redirect to /login with an error instead of sending the user to
 * Google with a broken client_id.
 */

import { connection, NextResponse, type NextRequest } from 'next/server';
import {
  buildAuthorizeUrl,
  codeChallenge,
  googleAuthEnabled,
  newCodeVerifier,
  newOAuthState,
  OAUTH_COOKIE_MAX_AGE_SECONDS,
  OAUTH_STATE_COOKIE,
  OAUTH_VERIFIER_COOKIE,
} from '@/lib/google-auth';

export async function GET(request: NextRequest) {
  // Explicitly request-time: the state/verifier must be fresh per
  // request, never a prerendered response. (Route handlers that read
  // request properties run at request time under cacheComponents; the
  // `connection()` call makes that explicit here because this handler
  // otherwise only reads env vars.)
  await connection();

  if (!googleAuthEnabled()) {
    return NextResponse.redirect(
      new URL('/login?error=not_configured', request.url),
    );
  }

  const state = newOAuthState();
  const verifier = newCodeVerifier();
  const res = NextResponse.redirect(
    buildAuthorizeUrl(state, codeChallenge(verifier)),
  );
  const cookieOpts = {
    httpOnly: true,
    secure: true,
    sameSite: 'lax' as const,
    path: '/',
    maxAge: OAUTH_COOKIE_MAX_AGE_SECONDS,
  };
  res.cookies.set(OAUTH_STATE_COOKIE, state, cookieOpts);
  res.cookies.set(OAUTH_VERIFIER_COOKIE, verifier, cookieOpts);
  return res;
}
