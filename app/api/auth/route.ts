/**
 * POST /api/auth — single-password login.
 *
 * Body: JSON { password: string }. On success sets the session cookie:
 *   ptt_session = `${expiry}.${hmacHex}`, httpOnly, Secure,
 *   SameSite=Strict, Path=/, Max-Age 30 days, where
 *   expiry  = unix seconds, now + 30 days
 *   hmacHex = HMAC-SHA256(SESSION_SECRET, expiry as a decimal string)
 * The same format is verified by proxy.ts (which duplicates the
 * tiny verify helper on purpose — see its header comment).
 *
 * Password and signature comparisons are constant-time: both sides are
 * SHA-256 hashed first, then compared with crypto.timingSafeEqual.
 *
 * Rate limit (in-memory, per server instance): 5 failed attempts from
 * one IP lock that IP for 15 minutes; further attempts while locked get
 * 429 with a Retry-After header. On Vercel serverless each instance
 * counts separately — this is a light deterrent, not a shared store.
 * IP is the first entry of x-forwarded-for, else x-real-ip, else
 * 'unknown'. Error messages are generic on purpose (wrong password,
 * missing env and malformed body are indistinguishable to the caller);
 * the 429 is the only exception, so the user knows to wait.
 *
 * Fail closed: if SITE_PASSWORD or SESSION_SECRET is not set, login
 * always fails. Secrets are read only from process.env on the server.
 */

import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';

const COOKIE_NAME = 'ptt_session';
const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
const MAX_FAILURES = 5;
const LOCK_MS = 15 * 60 * 1000;

type Attempt = { failures: number; lockedUntil: number };

// The store lives on globalThis, not at module scope: `next dev`
// (Turbopack) re-evaluates route modules between requests, which would
// reset a module-level Map and silently disable the limiter in dev.
// globalThis is per-process and survives re-evaluation. The store is
// still per server instance (see the rate-limit note in the header).
const globalStore = globalThis as unknown as {
  __pttAuthAttempts?: Map<string, Attempt>;
};
if (!globalStore.__pttAuthAttempts) {
  globalStore.__pttAuthAttempts = new Map<string, Attempt>();
}
const attempts: Map<string, Attempt> = globalStore.__pttAuthAttempts;

function clientIp(request: NextRequest): string {
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0]?.trim() || 'unknown';
  return request.headers.get('x-real-ip')?.trim() || 'unknown';
}

function constantTimeEqual(a: string, b: string): boolean {
  const da = createHash('sha256').update(a, 'utf8').digest();
  const db = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(da, db);
}

/** Seconds of lock remaining for this IP, 0 when not locked. */
function lockRemainingSeconds(ip: string): number {
  const rec = attempts.get(ip);
  // lockedUntil === 0 means "never locked": keep the failure count, do
  // NOT delete the record (deleting here would reset the counter on
  // every request and the lock would never trigger).
  if (!rec || rec.lockedUntil === 0) return 0;
  const remaining = rec.lockedUntil - Date.now();
  if (remaining > 0) return Math.ceil(remaining / 1000);
  // Lock expired: forget the record so the next failure starts fresh.
  attempts.delete(ip);
  return 0;
}

function recordFailure(ip: string): void {
  const rec = attempts.get(ip) ?? { failures: 0, lockedUntil: 0 };
  rec.failures += 1;
  if (rec.failures >= MAX_FAILURES) rec.lockedUntil = Date.now() + LOCK_MS;
  attempts.set(ip, rec);
}

export async function POST(request: NextRequest) {
  const ip = clientIp(request);

  const lockedFor = lockRemainingSeconds(ip);
  if (lockedFor > 0) {
    const res = NextResponse.json({ error: 'too many attempts' }, { status: 429 });
    res.headers.set('Retry-After', String(lockedFor));
    return res;
  }

  let password: unknown;
  try {
    const body: unknown = await request.json();
    password =
      body !== null && typeof body === 'object'
        ? (body as Record<string, unknown>).password
        : undefined;
  } catch {
    password = undefined;
  }

  const sitePassword = process.env.SITE_PASSWORD;
  const secret = process.env.SESSION_SECRET;

  // Fail closed when the env vars are missing; the caller cannot tell
  // a missing env apart from a wrong password.
  const ok =
    typeof password === 'string' &&
    password.length > 0 &&
    !!sitePassword &&
    !!secret &&
    constantTimeEqual(password, sitePassword);

  if (!ok) {
    recordFailure(ip);
    return NextResponse.json({ error: 'invalid credentials' }, { status: 401 });
  }

  attempts.delete(ip);

  const expiry = Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS;
  const sig = createHmac('sha256', secret).update(String(expiry)).digest('hex');
  const res = NextResponse.json({ ok: true });
  res.cookies.set(COOKIE_NAME, `${expiry}.${sig}`, {
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    path: '/',
    maxAge: SESSION_TTL_SECONDS,
  });
  return res;
}
