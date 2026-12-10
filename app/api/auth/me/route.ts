/**
 * GET /api/auth/me — the signed-in user's display profile.
 *
 * Returns { email, name, picture } for the account menu's avatar.
 * The profile comes from the `ptt_profile` cookie set by the Google
 * sign-in callback (base64url JSON of the userinfo name/picture);
 * password sign-in never sets that cookie, so those sessions get
 * the allowlisted email with no name/picture, and the avatar falls
 * back to the email's initial letter.
 *
 * Auth: the session cookie is verified with the same HMAC check as
 * proxy.ts (tiny helper duplicated on purpose, same convention as
 * POST /api/auth and proxy.ts). No valid session -> 401. The
 * profile cookie itself is display-only: a malformed or
 * non-Google picture URL is dropped, never trusted blindly.
 *
 * No `dynamic` export: with `cacheComponents` enabled, a handler
 * that reads request search params runs at request time by default
 * (same as the klines route) — the search-param read below is that
 * marker; the handler must never be statically cached, since the
 * profile depends on the request's cookies.
 */

import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { getAllowedGoogleEmail } from '@/lib/google-auth';

const SESSION_COOKIE = 'ptt_session';
const PROFILE_COOKIE = 'ptt_profile';

function constantTimeEqual(a: string, b: string): boolean {
  const da = createHash('sha256').update(a, 'utf8').digest();
  const db = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(da, db);
}

function isSessionValid(request: NextRequest): boolean {
  const secret = process.env.SESSION_SECRET;
  if (!secret) return false;
  const raw = request.cookies.get(SESSION_COOKIE)?.value;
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
  const expected = createHmac('sha256', secret)
    .update(expiryStr)
    .digest('hex');
  return constantTimeEqual(sig, expected);
}

interface StoredProfile {
  email: string;
  name: string | null;
  picture: string | null;
}

/** Only Google's own avatar host is trusted as a picture URL. */
function isGooglePictureUrl(value: string): boolean {
  try {
    const u = new URL(value);
    return (
      u.protocol === 'https:' &&
      u.hostname.endsWith('.googleusercontent.com')
    );
  } catch {
    return false;
  }
}

/** Decode + validate the profile cookie; null when absent or bad. */
function readStoredProfile(request: NextRequest): StoredProfile | null {
  const raw = request.cookies.get(PROFILE_COOKIE)?.value;
  if (!raw) return null;
  try {
    const json = JSON.parse(
      Buffer.from(raw, 'base64url').toString('utf8'),
    ) as {
      email?: unknown;
      name?: unknown;
      picture?: unknown;
    };
    if (typeof json.email !== 'string' || json.email === '') return null;
    const picture =
      typeof json.picture === 'string' && isGooglePictureUrl(json.picture)
        ? json.picture
        : null;
    return {
      email: json.email,
      name: typeof json.name === 'string' ? json.name : null,
      picture,
    };
  } catch {
    return null;
  }
}

export async function GET(request: NextRequest) {
  // Request-time marker (see header comment): keeps this handler
  // dynamic under cacheComponents.
  void request.nextUrl.searchParams;
  if (!isSessionValid(request)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  const stored = readStoredProfile(request);
  if (stored !== null) return NextResponse.json(stored);
  // No Google profile (password sign-in): the allowlisted email is
  // the only identity the server knows — no name, no picture.
  return NextResponse.json({
    email: getAllowedGoogleEmail(),
    name: null,
    picture: null,
  } satisfies StoredProfile);
}
