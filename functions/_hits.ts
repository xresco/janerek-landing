// POST /hit (copy of babyvs.app's website/worker/hits.js): adds 1 to today's total for (page, kind, target, language) in the web-stats D1 database: a page view
// (kind 'view', target = the site the visitor came from) or a link click. Shared by babyvs.app, motorvs.com,
// janerek.com, thetennisapp.com and paprikapilates.nl (each has a copy). Ignores bots, other sites' pages and
// anything malformed. Always answers 204, so a failed count never shows to anyone.
//
// Unique visitors per day (kind 'visitor'): for a page view, a code is made from a random value that changes every
// day, the site, the IP address and the browser's user agent (SHA-256, first 32 hex characters). The code is kept
// for that day only, to count each visitor once; the IP address itself is never stored. When a new day's value is
// made, the previous days' values and codes are deleted, so nobody can be followed from one day to the next.
/** The part of Cloudflare's D1 binding used here. */
export interface StatsDb {
  prepare(sql: string): {
    bind(...values: unknown[]): { first<T>(): Promise<T | null>; run(): Promise<{ meta?: { changes?: number } }> };
  };
}

const KINDS = new Set(['view', 'store', 'page', 'section', 'language', 'email', 'external']);
const BOT = /bot|crawl|spider|slurp|scan|preview|headless|lighthouse|curl|wget|python|java\/|go-http|okhttp|ktor|httpclient|node-fetch|axios/i;
const clean = (s: unknown, max: number): string | null => (typeof s === 'string' && s.length > 0 && s.length <= max && !/[\u0000-\u001f]/.test(s) ? s : null);
const hex = (bytes: Uint8Array): string => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
const ADD = `INSERT INTO clicks (day, site, page, kind, target, lang, n) VALUES (?, ?, ?, ?, ?, ?, 1)
             ON CONFLICT (day, site, page, kind, target, lang) DO UPDATE SET n = n + 1`;

async function dailySalt(db: StatsDb, day: string): Promise<string> {
  const found = await db.prepare('SELECT salt FROM salts WHERE day = ?').bind(day).first<{ salt: string }>();
  if (found) return found.salt;
  await db.prepare('INSERT OR IGNORE INTO salts (day, salt) VALUES (?, ?)').bind(day, hex(crypto.getRandomValues(new Uint8Array(16)))).run();
  await db.prepare('DELETE FROM salts WHERE day < ?').bind(day).run();
  await db.prepare('DELETE FROM visitors WHERE day < ?').bind(day).run();
  return (await db.prepare('SELECT salt FROM salts WHERE day = ?').bind(day).first<{ salt: string }>())!.salt;
}

async function countVisitor(request: Request, db: StatsDb, site: string, day: string): Promise<void> {
  const ip = request.headers.get('cf-connecting-ip');
  if (!ip) return;
  const salt = await dailySalt(db, day);
  const input = new TextEncoder().encode(`${salt}|${site}|${ip}|${request.headers.get('user-agent') || ''}`);
  const code = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', input))).slice(0, 32);
  const added = await db.prepare('INSERT OR IGNORE INTO visitors (day, site, code) VALUES (?, ?, ?)').bind(day, site, code).run();
  if (added.meta && added.meta.changes === 1) await db.prepare(ADD).bind(day, site, '*', 'visitor', '-', '-').run();
}

export async function recordClick(request: Request, db: StatsDb | undefined, site: string): Promise<Response> {
  const done = new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
  try {
    const origin = request.headers.get('origin');
    const fetchSite = request.headers.get('sec-fetch-site');
    if (origin ? new URL(origin).hostname.replace(/^www\./, '') !== site : fetchSite !== 'same-origin') return done;
    if (BOT.test(request.headers.get('user-agent') || '')) return done;
    if (Number(request.headers.get('content-length') || 0) > 1000) return done;
    const hit = JSON.parse(await request.text());
    const page = clean(hit.page, 200), kind = typeof hit.kind === 'string' && KINDS.has(hit.kind) ? hit.kind : null;
    const target = clean(hit.target, 200), lang = clean(hit.lang, 12) || '-';
    if (!page || !page.startsWith('/') || !kind || !target || !db) return done;
    const day = new Date().toISOString().slice(0, 10);
    await db.prepare(ADD).bind(day, site, page, kind, target, lang).run();
    if (kind === 'view') await countVisitor(request, db, site, day);
  } catch { /* an event that can't be counted is simply not counted */ }
  return done;
}
