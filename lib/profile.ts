/**
 * lib/profile.ts — the signed-in user's display profile, client-side.
 *
 * Source of truth is GET /api/auth/me, which verifies the session
 * cookie and returns the Google profile stored at sign-in
 * (email / name / picture) or, for password sign-in, the allowlisted
 * email with no name/picture. The client never fabricates a profile
 * URL or name — no picture means the initial-letter fallback.
 *
 * The fetch is module-cached: the avatar renders in both the desktop
 * Toolbar and the mobile top bar, but the endpoint is hit at most
 * once per page load.
 */

export interface UserProfile {
  email: string;
  name: string | null;
  picture: string | null;
}

let profilePromise: Promise<UserProfile | null> | null = null;

/** Fetch the profile once per page load (shared by every avatar). */
export function fetchUserProfile(): Promise<UserProfile | null> {
  if (profilePromise === null) {
    profilePromise = (async () => {
      try {
        const res = await fetch('/api/auth/me', { cache: 'no-store' });
        if (!res.ok) return null;
        const json = (await res.json()) as {
          email?: unknown;
          name?: unknown;
          picture?: unknown;
        };
        if (typeof json.email !== 'string' || json.email === '')
          return null;
        return {
          email: json.email,
          name: typeof json.name === 'string' ? json.name : null,
          picture: typeof json.picture === 'string' ? json.picture : null,
        };
      } catch {
        return null;
      }
    })();
  }
  return profilePromise;
}

/** First letter of the email, uppercased, for the fallback circle. */
export function avatarInitial(email: string): string {
  const c = email.trim().charAt(0);
  return c ? c.toUpperCase() : '?';
}

/** Deterministic fallback-circle colour, picked from the email so
 *  the same account always gets the same colour (TV-style). */
const AVATAR_COLORS = [
  '#7c3aed', // purple (TV's default account colour)
  '#0d9488', // teal
  '#2563eb', // blue
  '#e11d48', // rose
  '#d97706', // amber
  '#16a34a', // green
];

export function avatarColorForEmail(email: string): string {
  let h = 0;
  for (let i = 0; i < email.length; i += 1) {
    h = (h * 31 + email.charCodeAt(i)) >>> 0;
  }
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
}
