/**
 * GET /api/version — the deployed build's version (git commit SHA
 * on Vercel, 'dev' locally). The client guard in
 * lib/build-version.ts compares it with the version inlined into
 * the running bundle and reloads once when they differ, so a
 * home-screen / suspended page resumed from memory cannot keep
 * running stale JS across deploys. Auth-gated like every /api/*
 * route (proxy.ts); no-store so the answer is never cached.
 */
export async function GET(request: Request): Promise<Response> {
  // Reading the query string keeps the handler request-time under
  // cacheComponents (no `dynamic` export — see AGENTS.md notes).
  void new URL(request.url).searchParams.get('t');
  return Response.json(
    { version: process.env.VERCEL_GIT_COMMIT_SHA ?? 'dev' },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
