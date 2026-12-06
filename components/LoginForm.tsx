'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

/**
 * Login form (client): password login + optional Google sign-in.
 *
 * Password login is unchanged: POSTs JSON { password } to /api/auth.
 * On success the session cookie is set and we go to the terminal; on
 * failure a generic error is shown and the field is cleared. The
 * password never appears in the URL or in any log.
 *
 * Google sign-in (shown only when `googleEnabled`, i.e. the server
 * found GOOGLE_CLIENT_ID + GOOGLE_CLIENT_SECRET + ALLOWED_GOOGLE_EMAIL
 * set) is a plain link to /api/auth/google, which starts the OAuth
 * flow. `error` is a server-provided message for a failed Google
 * sign-in (from /login?error=...); it is shown once and cleared when
 * the user submits the password form. No environment variables are
 * referenced here.
 */
export default function LoginForm({
  googleEnabled,
  error: initialError,
}: {
  googleEnabled: boolean;
  error?: string;
}) {
  const router = useRouter();
  const [password, setPassword] = useState('');
  const [error, setError] = useState(initialError ?? '');
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || password.length === 0) return;
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      if (res.ok) {
        router.replace('/');
        router.refresh();
      } else {
        setError(
          res.status === 429
            ? '嘗試次數過多，請稍後再試。'
            : '密碼錯誤，請再試一次。',
        );
        setPassword('');
      }
    } catch {
      setError('連線失敗，請再試一次。');
      setPassword('');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-dvh items-center justify-center bg-[#000000] px-4">
      <div className="w-full max-w-xs rounded-lg border border-[#2a2e39] bg-[#000000] p-6">
        <h1 className="mb-1 text-lg font-semibold text-[#d1d4dc]">
          Trading Terminal
        </h1>
        <p className="mb-4 text-sm text-[#848e9c]">
          {googleEnabled ? '請登入繼續' : '請輸入密碼繼續'}
        </p>
        {googleEnabled && (
          <>
            <a
              href="/api/auth/google"
              className="mb-4 flex w-full items-center justify-center gap-2 rounded bg-white py-2 font-medium text-[#1f1f1f] hover:bg-[#f2f2f2]"
            >
              <svg
                width="18"
                height="18"
                viewBox="0 0 48 48"
                aria-hidden="true"
              >
                <path
                  fill="#FFC107"
                  d="M43.611,20.083H42V20H24v8h11.303C33.654,32.657,29.223,36,24,36c-6.627,0-12-5.373-12-12s5.373-12,12-12c3.059,0,5.842,1.154,7.961,3.039l5.657-5.657C34.046,6.053,29.268,4,24,4C12.955,4,4,12.955,4,24s8.955,20,20,20s20-8.955,20-20C44,22.659,43.862,21.35,43.611,20.083z"
                />
                <path
                  fill="#FF3D00"
                  d="M6.306,14.691l6.571,4.819C14.655,15.108,18.961,12,24,12c3.059,0,5.842,1.154,7.961,3.039l5.657-5.657C34.046,6.053,29.268,4,24,4C16.318,4,9.656,8.337,6.306,14.691z"
                />
                <path
                  fill="#4CAF50"
                  d="M24,44c5.166,0,9.86-1.977,13.409-5.192l-6.19-5.238C29.211,35.091,26.715,36,24,36c-5.202,0-9.619-3.317-11.283-7.946l-6.522,5.025C9.505,39.556,16.227,44,24,44z"
                />
                <path
                  fill="#1976D2"
                  d="M43.611,20.083H42V20H24v8h11.303c-0.792,2.237-2.231,4.166-4.087,5.571c0.001-0.001,0.002-0.001,0.003-0.002l6.19,5.238C36.971,39.205,44,34,44,24C44,22.659,43.862,21.35,43.611,20.083z"
                />
              </svg>
              使用 Google 帳號登入
            </a>
            <div className="mb-4 flex items-center gap-3">
              <span className="h-px flex-1 bg-[#2a2e39]" />
              <span className="text-xs text-[#848e9c]">或</span>
              <span className="h-px flex-1 bg-[#2a2e39]" />
            </div>
          </>
        )}
        <form onSubmit={onSubmit}>
          <label
            htmlFor="password"
            className="mb-1 block text-sm text-[#848e9c]"
          >
            密碼
          </label>
          <input
            id="password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            autoFocus
            className="mb-3 w-full rounded border border-[#2a2e39] bg-[#000000] px-3 py-2 text-[#d1d4dc] outline-none focus:border-[#f0b90b]"
          />
          {error && (
            <p role="alert" className="mb-3 text-sm text-[#f6465d]">
              {error}
            </p>
          )}
          <button
            type="submit"
            disabled={busy || password.length === 0}
            className="w-full rounded bg-[#f0b90b] py-2 font-medium text-[#0b0e11] disabled:opacity-50"
          >
            {busy ? '驗證中…' : '登入'}
          </button>
        </form>
      </div>
    </main>
  );
}
