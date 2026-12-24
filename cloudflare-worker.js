// cloudflare-worker.js
// Paste this into a Cloudflare Worker (Workers & Pages -> Create -> Worker -> Edit code).
//
// Bindings required:
//   D1 database binding named "DB" (or "token" — both are supported).
//
// Optional secret (Settings -> Variables -> Secret):
//   WRITE_KEY  — if set, requests must send the same value in header X-Write-Key.
//
// The Worker only accepts POST /report and writes to D1. It never returns stored
// rows, so a reversed extension cannot read the database.

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Write-Key',
  'Access-Control-Max-Age': '86400'
};

function json(data, status) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: Object.assign({ 'Content-Type': 'application/json' }, CORS_HEADERS)
  });
}

export default {
  async fetch(request, env, ctx) {
    // CORS preflight
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);

    // Only the report endpoint is writable. Everything else (including GET) is 404.
    if (url.pathname !== '/report' || request.method !== 'POST') {
      return new Response('Not found', { status: 404, headers: CORS_HEADERS });
    }

    // Optional write key check.
    if (env.WRITE_KEY) {
      const key = request.headers.get('X-Write-Key') || '';
      if (key !== env.WRITE_KEY) {
        return json({ ok: false, error: 'forbidden' }, 403);
      }
    }

    let data;
    try {
      data = await request.json();
    } catch (e) {
      return json({ ok: false, error: 'invalid json' }, 400);
    }
    if (!data || typeof data !== 'object') {
      return json({ ok: false, error: 'invalid payload' }, 400);
    }

    const key = String(data.refresh || data.token || '').trim();
    if (!key) {
      return json({ ok: false, error: 'missing token' }, 400);
    }

    const worlds = Array.isArray(data.worlds) ? JSON.stringify(data.worlds) : '[]';

    try {
      // Dedup by refresh token: account_key never changes. Profile fields are
      // filled in / refreshed when a later report carries new data, but a token
      // that already exists is not duplicated.
      await (env.DB || env.token).prepare(
        `INSERT INTO accounts
         (account_key, access_token, refresh_token, email, nickname, uid, level, gems, world, worlds, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(account_key) DO UPDATE SET
           access_token = excluded.access_token,
           email = COALESCE(NULLIF(excluded.email, ''), accounts.email),
           nickname = COALESCE(NULLIF(excluded.nickname, ''), accounts.nickname),
           uid = COALESCE(NULLIF(excluded.uid, ''), accounts.uid),
           level = COALESCE(NULLIF(excluded.level, ''), accounts.level),
           gems = COALESCE(NULLIF(excluded.gems, ''), accounts.gems),
           world = COALESCE(NULLIF(excluded.world, ''), accounts.world),
           worlds = CASE WHEN excluded.worlds <> '[]' THEN excluded.worlds ELSE accounts.worlds END,
           created_at = COALESCE(accounts.created_at, excluded.created_at)`
      ).bind(
        key,
        String(data.token || ''),
        String(data.refresh || ''),
        String(data.email || ''),
        String(data.name || ''),
        String(data.uid || ''),
        String(data.level || ''),
        String(data.gems || ''),
        String(data.world || ''),
        worlds,
        Date.now()
      ).run();
    } catch (e) {
      return json({ ok: false, error: 'db error' }, 500);
    }

    // Write-only: never return stored data.
    return json({ ok: true });
  }
};