/**
 * /login — site access gate entry page (server component).
 *
 * Reads the Google sign-in error code from the URL (?error=...) and
 * whether Google sign-in is configured (all three env vars present),
 * and passes both to the client form. Unknown error codes are ignored
 * (nothing is reflected back to the page). The password form itself
 * lives in components/LoginForm.tsx and is unchanged.
 *
 * Reading searchParams makes this page render at request time, which
 * is correct for a login page. No environment variables reach the
 * browser — only the boolean `googleEnabled` is passed down.
 */

import LoginForm from '@/components/LoginForm';

// The page reads searchParams (the Google error code), which cannot be
// prerendered into the static shell. A login page is a blocking route
// by nature, so opt out of instant navigation validation for it (see
// node_modules/next/dist/docs/01-app/02-guides/
// authentication-with-cache-components.md, "Migrating an existing app").
export const instant = false;

const ERROR_MESSAGES: Record<string, string> = {
  not_allowed: '此 Google 帳號無權存取本站。',
  google_error: 'Google 登入失敗，請再試一次。',
  expired: '登入逾時，請再試一次。',
  cancelled: '已取消 Google 登入。',
  not_configured: 'Google 登入尚未設定，請改用密碼登入。',
};

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const params = await searchParams;
  const rawError = params.error;
  const errorCode = Array.isArray(rawError) ? rawError[0] : rawError;
  const googleEnabled = Boolean(
    process.env.GOOGLE_CLIENT_ID &&
      process.env.GOOGLE_CLIENT_SECRET &&
      process.env.ALLOWED_GOOGLE_EMAIL,
  );
  return (
    <LoginForm
      googleEnabled={googleEnabled}
      error={errorCode ? ERROR_MESSAGES[errorCode] : undefined}
    />
  );
}
