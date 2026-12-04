'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

/**
 * /login — single-password entry page for the site access gate.
 * POSTs JSON { password } to /api/auth. On success the session cookie
 * is set and we go to the terminal; on failure a generic error is shown
 * and the field is cleared. The password never appears in the URL or
 * in any log. No environment variables are referenced here.
 */
export default function LoginPage() {
  const router = useRouter();
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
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
      <form
        onSubmit={onSubmit}
        className="w-full max-w-xs rounded-lg border border-[#2a2e39] bg-[#000000] p-6"
      >
        <h1 className="mb-1 text-lg font-semibold text-[#d1d4dc]">
          Trading Terminal
        </h1>
        <p className="mb-4 text-sm text-[#848e9c]">請輸入密碼繼續</p>
        <label htmlFor="password" className="mb-1 block text-sm text-[#848e9c]">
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
    </main>
  );
}
