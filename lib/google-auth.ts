/**
 * lib/google-auth.ts — Google (Gmail) sign-in helpers for the site gate.
 *
 * Minimal hand-rolled OAuth 2.0 authorization-code flow with PKCE
 * (no auth dependency). After Google confirms the email, the callback
 * route issues the SAME stateless HMAC session cookie as POST /api/auth,
 * so the gate in proxy.ts treats Google sign-in and password sign-in
 * identically. Only the single allowlisted Gmail (ALLOWED_GOOGLE_EMAIL)
 * may sign in; every other Google account is rejected.
 *
 * Env vars (Vercel Production):
 *   GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET — OAuth web client from
 *     Google Cloud Console (redirect URI below must be registered there).
 *   ALLOWED_GOOGLE_EMAIL — the one Gmail allowed in, e.g.
 *     sour0988@gmail.com (Ryan's Gmail).
 *   GOOGLE_REDIRECT_URI — optional override; defaults to the production
 *     callback URL.
 *
 * Secrets are read only from process.env on the server; nothing here is
 * ever bundled for the browser. Fail closed: with any env var missing,
 * Google sign-in is disabled and the login page hides the Google button.
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const GOOGLE_AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_USERINFO_URL =
  'https://openidconnect.googleapis.com/v1/userinfo';

/** One-time cookies set by the start route, read + cleared by the callback. */
export const OAUTH_STATE_COOKIE = 'ptt_oauth_state';
export const OAUTH_VERIFIER_COOKIE = 'ptt_oauth_verifier';
/** 10 minutes: long enough to finish Google's consent screen, short enough to be useless if leaked. */
export const OAUTH_COOKIE_MAX_AGE_SECONDS = 10 * 60;

/**
 * The redirect URI registered in the Google Cloud OAuth client. Defaults
 * to the production callback; override with GOOGLE_REDIRECT_URI only if
 * the registered URI ever differs. This value is sent to Google on every
 * authorize + token call and must match the registration exactly.
 */
export function getGoogleRedirectUri(): string {
  return (
    process.env.GOOGLE_REDIRECT_URI ??
    'https://personal-trading-terminal-nine.vercel.app/api/auth/google/callback'
  );
}

/** True only when every env var Google sign-in needs is present. */
export function googleAuthEnabled(): boolean {
  return Boolean(
    process.env.GOOGLE_CLIENT_ID &&
      process.env.GOOGLE_CLIENT_SECRET &&
      process.env.ALLOWED_GOOGLE_EMAIL,
  );
}

/** The allowlisted Gmail, lowercased + trimmed for comparison. */
export function getAllowedGoogleEmail(): string {
  return (process.env.ALLOWED_GOOGLE_EMAIL ?? '').trim().toLowerCase();
}

function base64url(buf: Buffer): string {
  return buf.toString('base64url');
}

/** Cryptographically random OAuth `state` (CSRF protection). */
export function newOAuthState(): string {
  return base64url(randomBytes(32));
}

/**
 * PKCE `code_verifier`: 32 random bytes -> 43 base64url chars, inside
 * PKCE's 43-128 character range.
 */
export function newCodeVerifier(): string {
  return base64url(randomBytes(32));
}

/** PKCE `code_challenge` for a verifier (method S256). */
export function codeChallenge(verifier: string): string {
  return base64url(createHash('sha256').update(verifier, 'utf8').digest());
}

/**
 * Constant-time string comparison. Both sides are SHA-256 hashed first,
 * so the buffers passed to timingSafeEqual are always 32 bytes (no
 * length-mismatch throw) and the comparison leaks no length information.
 * (Same tiny helper as POST /api/auth and proxy.ts, duplicated on
 * purpose — see the proxy.ts header comment.)
 */
export function constantTimeEqual(a: string, b: string): boolean {
  const da = createHash('sha256').update(a, 'utf8').digest();
  const db = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(da, db);
}

/** Google authorization URL for the start route to redirect to. */
export function buildAuthorizeUrl(state: string, challenge: string): string {
  const url = new URL(GOOGLE_AUTHORIZE_URL);
  url.searchParams.set('client_id', process.env.GOOGLE_CLIENT_ID ?? '');
  url.searchParams.set('redirect_uri', getGoogleRedirectUri());
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', 'openid email profile');
  url.searchParams.set('state', state);
  url.searchParams.set('code_challenge', challenge);
  url.searchParams.set('code_challenge_method', 'S256');
  // Let Ryan pick the Google account every time: his browser may be
  // signed into several, and only his Gmail is allowlisted.
  url.searchParams.set('prompt', 'select_account');
  return url.toString();
}

/**
 * Exchange the authorization code for an access token (PKCE verifier
 * included). Returns the access token, or null on any failure. The
 * token is used once for the userinfo call and never stored.
 */
export async function exchangeCodeForAccessToken(
  code: string,
  verifier: string,
): Promise<string | null> {
  try {
    const res = await fetch(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: process.env.GOOGLE_CLIENT_ID ?? '',
        client_secret: process.env.GOOGLE_CLIENT_SECRET ?? '',
        code,
        code_verifier: verifier,
        grant_type: 'authorization_code',
        redirect_uri: getGoogleRedirectUri(),
      }),
      cache: 'no-store',
      // Bound the wait: a hung upstream must fail the login, not hang
      // the serverless invocation (Google normally answers in <1s).
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { access_token?: unknown };
    return typeof json.access_token === 'string' ? json.access_token : null;
  } catch {
    return null;
  }
}

export interface GoogleUserInfo {
  email: string;
  emailVerified: boolean;
  /** Display name from the `profile` scope, or null when Google
   *  omits it. Used only for the account menu header — never for
   *  auth decisions. */
  name: string | null;
  /** Profile picture URL from the `profile` scope (Google serves
   *  these from lh3.googleusercontent.com), or null when Google
   *  omits it. The account menu falls back to an initial-letter
   *  circle when there is no picture. */
  picture: string | null;
}

/**
 * Fetch the signed-in user's profile from Google's userinfo
 * endpoint. Returns null on any failure (including a missing
 * email field). Only email + email_verified gate sign-in; name /
 * picture are display-only and may be null.
 */
export async function fetchGoogleUserInfo(
  accessToken: string,
): Promise<GoogleUserInfo | null> {
  try {
    const res = await fetch(GOOGLE_USERINFO_URL, {
      headers: { Authorization: `Bearer ${accessToken}` },
      cache: 'no-store',
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      email?: unknown;
      email_verified?: unknown;
      name?: unknown;
      picture?: unknown;
    };
    if (typeof json.email !== 'string') return null;
    return {
      email: json.email.trim().toLowerCase(),
      emailVerified: json.email_verified === true,
      name:
        typeof json.name === 'string' && json.name.trim() !== ''
          ? json.name.trim()
          : null,
      picture:
        typeof json.picture === 'string' && json.picture !== ''
          ? json.picture
          : null,
    };
  } catch {
    return null;
  }
}
