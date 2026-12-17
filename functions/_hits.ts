// Page views and link clicks for our sites' shared web-stats D1 database (binding STATS, wrangler.toml).
// Same logic as babyvs.app's worker/hits.js and motorvs.com's functions/hit.js: daily totals per page, kind,
// target and language; nothing about the visitor is stored; bots, other sites and malformed requests are ignored.
const KINDS = new Set(['view', 'store', 'page', 'section', 'language', 'email', 'external']);
const BOT = /bot|crawl|spider|slurp|scan|preview|headless|lighthouse|curl|wget|python|java\/|go-http|okhttp|ktor|httpclient|node-fetch|axios/i;
const clean = (s: unknown, max: number): string | null => (typeof s === 'string' && s.length > 0 && s.length <= max && !/[\u0000-\u001f]/.test(s) ? s : null);

export async function recordClick(request: Request, db: D1Database | undefined, site: string): Promise<Response> {
  const done = new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
  try {
    const origin = request.headers.get('origin');
    const fetchSite = request.headers.get('sec-fetch-site');
    if (origin ? new URL(origin).hostname.replace(/^www\./, '') !== site : fetchSite !== 'same-origin') return done;
    if (BOT.test(request.headers.get('user-agent') || '')) return done;
    if (Number(request.headers.get('content-length') || 0) > 1000) return done;
    const hit = JSON.parse(await request.text()) as Record<string, unknown>;
    const page = clean(hit.page, 200), kind = typeof hit.kind === "string" && KINDS.has(hit.kind) ? hit.kind : null;
    const target = clean(hit.target, 200), lang = clean(hit.lang, 12) || '-';
    if (!page || !page.startsWith('/') || !kind || !target || !db) return done;
    const day = new Date().toISOString().slice(0, 10);
    await db.prepare(`INSERT INTO clicks (day, site, page, kind, target, lang, n) VALUES (?, ?, ?, ?, ?, ?, 1)
                      ON CONFLICT (day, site, page, kind, target, lang) DO UPDATE SET n = n + 1`)
      .bind(day, site, page, kind, target, lang).run();
  } catch { /* a click that can't be counted is simply not counted */ }
  return done;
}
