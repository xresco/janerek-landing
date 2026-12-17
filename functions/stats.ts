// GET /stats: one private page with page views and link clicks for all our sites, from the shared web-stats D1
// database (binding STATS). Protected by a password (secret STATS_PASSWORD, set with
//   npx wrangler pages secret put STATS_PASSWORD --project-name janerek-landing
// ), entered once on a login page (POST /stats). The browser then keeps a cookie for a year: an HMAC of a fixed text
// keyed with the password, so changing the password signs every device out. /stats?signout clears it. Without the
// secret the page stays closed. ?days=7|30|90 picks the range.
// Visits, countries and devices are in Cloudflare Web Analytics; this page shows what that can't: clicks.

interface Env { STATS?: D1Database; STATS_PASSWORD?: string }
interface Row { site: string; day: string; kind: string; page: string; target: string; n: number }

const SITES = [
  { host: "babyvs.app", name: "Babyvs" },
  { host: "motorvs.com", name: "Motorvs" },
  { host: "janerek.com", name: "Janerek" },
  { host: "thetennisapp.com", name: "The Tennis App" },
  { host: "paprikapilates.nl", name: "Paprika Pilates" },
];
const RANGES = [7, 30, 90];

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const fmt = (n: number) => n.toLocaleString("en-GB");

function closed(status: number, text: string, extra: Record<string, string> = {}) {
  return new Response(text, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex", ...extra } });
}

const COOKIE = "stats_session";
const YEAR = 365 * 86400;

function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function sessionToken(password: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode("janerek.com/stats session v1"));
  return [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function cookieValue(request: Request): string {
  const m = (request.headers.get("cookie") || "").match(new RegExp(`(?:^|;\\s*)${COOKIE}=([0-9a-f]+)`));
  return m ? m[1] : "";
}

const page = (status: number, html: string, extra: Record<string, string> = {}) =>
  new Response(html, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex", ...extra } });

function loginPage(wrong: boolean) {
  return page(401, `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>Site stats: sign in</title>
<style>:root{color-scheme:light dark;--fg:#1f2328;--bg:#fff;--line:#d0d7de;--accent:#257de0}@media (prefers-color-scheme:dark){:root{--fg:#e6edf3;--bg:#0d1117;--line:#30363d;--accent:#338ced}}
body{font:16px/1.5 system-ui,sans-serif;color:var(--fg);background:var(--bg);margin:0;display:grid;place-items:center;min-height:100vh}
form{width:min(320px,90vw);display:flex;flex-direction:column;gap:12px}h1{font-size:20px;margin:0}
input{font:inherit;padding:10px 12px;border:1px solid var(--line);border-radius:8px;background:transparent;color:inherit}
button{font:inherit;font-weight:600;padding:10px;border:0;border-radius:8px;background:var(--accent);color:#fff;cursor:pointer}.err{color:#d1242f;margin:0}</style></head>
<body><form method="post" action="/stats"><h1>Site stats</h1>
<input type="text" name="username" value="stats" autocomplete="username" hidden>
<label for="pw">Password</label><input id="pw" type="password" name="password" autocomplete="current-password" required autofocus>
${wrong ? '<p class="err">Wrong password.</p>' : ""}<button type="submit">Sign in</button></form></body></html>`);
}

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  if (!env.STATS_PASSWORD) return closed(503, "Not set up yet: set the STATS_PASSWORD secret first.");
  let given = "";
  try { given = String((await request.formData()).get("password") || ""); } catch { /* not a form */ }
  if (!same(given, env.STATS_PASSWORD)) {
    await new Promise((r) => setTimeout(r, 1000)); // slows down guessing
    return loginPage(true);
  }
  const token = await sessionToken(env.STATS_PASSWORD);
  return new Response(null, { status: 303, headers: { location: "/stats", "cache-control": "no-store",
    "set-cookie": `${COOKIE}=${token}; Path=/stats; Max-Age=${YEAR}; HttpOnly; Secure; SameSite=Lax` } });
};

export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  if (!env.STATS_PASSWORD) return closed(503, "Not set up yet: set the STATS_PASSWORD secret first.");
  if (new URL(request.url).searchParams.has("signout")) {
    return new Response(null, { status: 303, headers: { location: "/stats", "cache-control": "no-store", "set-cookie": `${COOKIE}=; Path=/stats; Max-Age=0; HttpOnly; Secure; SameSite=Lax` } });
  }
  if (!same(cookieValue(request), await sessionToken(env.STATS_PASSWORD))) return loginPage(false);
  if (!env.STATS) return closed(500, "The STATS database binding is missing.");

  const asked = Number(new URL(request.url).searchParams.get("days"));
  const days = RANGES.includes(asked) ? asked : 30;
  const since = new Date(Date.now() - (days - 1) * 86400000).toISOString().slice(0, 10);
  const { results } = await env.STATS.prepare(
    "SELECT site, day, kind, page, target, SUM(n) AS n FROM clicks WHERE day >= ? GROUP BY site, day, kind, page, target",
  ).bind(since).all<Row>();

  const dayList: string[] = [];
  for (let i = days - 1; i >= 0; i--) dayList.push(new Date(Date.now() - i * 86400000).toISOString().slice(0, 10));

  const sections = SITES.map((s) => section(s, results.filter((r) => r.site === s.host), dayList)).join("\n");
  const overview = SITES.map((s) => {
    const rows = results.filter((r) => r.site === s.host);
    const v = sum(rows.filter((r) => r.kind === "view")), u = sum(rows.filter((r) => r.kind === "visitor")), st = sum(rows.filter((r) => r.kind === "store"));
    return `<tr><td><a href="#${s.host}">${esc(s.name)}</a></td><td class="num">${fmt(u)}</td><td class="num">${fmt(v)}</td><td class="num">${fmt(st)}</td><td class="num">${fmt(sum(rows) - v - u)}</td></tr>`;
  }).join("");

  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>Site stats</title><style>${CSS}</style></head><body><main>
<header><h1>Site stats</h1><nav aria-label="Range">${RANGES.map((r) => `<a href="?days=${r}"${r === days ? ' aria-current="page"' : ""}>${r} days</a>`).join("")}<a href="?signout">Sign out</a></nav></header>
<p class="note">Page views and link clicks counted by our own script on each site, ${esc(dayList[0])} to ${esc(dayList[dayList.length - 1])} (UTC), bots left out. Reloads are not counted as page views. Visitors are counted once a day each, so over several days someone who comes back on three days counts three times. Visits, countries and devices: <a href="https://dash.cloudflare.com/?to=/:account/web-analytics" rel="noopener">Cloudflare Web Analytics</a>.</p>
<section class="overview"><table><thead><tr><th>Site</th><th class="num">Visitors</th><th class="num">Page views</th><th class="num">Store clicks</th><th class="num">All clicks</th></tr></thead><tbody>${overview}</tbody></table></section>
${sections}
</main></body></html>`;
  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" } });
};

const sum = (rows: Row[]) => rows.reduce((a, r) => a + r.n, 0);

function top(rows: Row[], key: (r: Row) => string, limit = 10): [string, number][] {
  const m = new Map<string, number>();
  for (const r of rows) m.set(key(r), (m.get(key(r)) || 0) + r.n);
  return [...m].sort((a, b) => b[1] - a[1]).slice(0, limit);
}

function list(title: string, items: [string, number][], empty: string) {
  const body = items.length
    ? `<table><tbody>${items.map(([k, n]) => `<tr><td>${esc(k)}</td><td class="num">${fmt(n)}</td></tr>`).join("")}</tbody></table>`
    : `<p class="empty">${esc(empty)}</p>`;
  return `<div class="list"><h3>${esc(title)}</h3>${body}</div>`;
}

function chart(rows: Row[], dayList: string[], name: string) {
  const perDay = new Map(dayList.map((d) => [d, 0]));
  const visitorsPerDay = new Map<string, number>();
  for (const r of rows) if (r.kind === "view") perDay.set(r.day, (perDay.get(r.day) || 0) + r.n);
  for (const r of rows) if (r.kind === "visitor") visitorsPerDay.set(r.day, (visitorsPerDay.get(r.day) || 0) + r.n);
  const values = dayList.map((d) => perDay.get(d) || 0);
  const max = Math.max(...values);
  if (max === 0) return `<p class="empty">No page views in this range yet.</p>`;
  const W = 720, H = 160, top = 14, left = 34, bottom = 22, gap = 2;
  const bw = (W - left) / values.length;
  const y = (v: number) => H - bottom - (v / max) * (H - bottom - top);
  const label = (d: string) => new Date(d + "T00:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
  const bars = values.map((v, i) => {
    const x = left + i * bw + gap / 2, w = Math.max(1, bw - gap), yy = y(v), h = H - bottom - yy;
    const r = Math.min(4, w / 2, h);
    const path = h <= 0 ? "" : `M${x},${H - bottom}V${yy + r}Q${x},${yy} ${x + r},${yy}H${x + w - r}Q${x + w},${yy} ${x + w},${yy + r}V${H - bottom}Z`;
    return `<g class="bar"><rect class="hit" x="${left + i * bw}" y="${top}" width="${bw}" height="${H - bottom - top}"/>${path ? `<path d="${path}"/>` : ""}<title>${label(dayList[i])}: ${fmt(v)} page view${v === 1 ? "" : "s"}, ${fmt(visitorsPerDay.get(dayList[i]) || 0)} visitor${visitorsPerDay.get(dayList[i]) === 1 ? "" : "s"}</title></g>`;
  }).join("");
  const ticks = [0, Math.round(values.length / 2), values.length - 1].filter((v, i, a) => a.indexOf(v) === i)
    .map((i) => {
      const anchor = i === 0 ? "start" : i === values.length - 1 ? "end" : "middle";
      const x = anchor === "start" ? left + i * bw : anchor === "end" ? left + (i + 1) * bw : left + i * bw + bw / 2;
      return `<text class="tick" x="${x}" y="${H - 6}" text-anchor="${anchor}">${label(dayList[i])}</text>`;
    }).join("");
  return `<figure><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(name)}: page views per day, highest ${fmt(max)}">
<line class="grid" x1="${left}" x2="${W}" y1="${top}" y2="${top}"/><text class="tick" x="${left - 6}" y="${top + 4}" text-anchor="end">${fmt(max)}</text>
<line class="axis" x1="${left}" x2="${W}" y1="${H - bottom}" y2="${H - bottom}"/><text class="tick" x="${left - 6}" y="${H - bottom + 4}" text-anchor="end">0</text>
${bars}${ticks}</svg><figcaption>Page views per day. Hover a bar for the number.</figcaption></figure>`;
}

function section(site: { host: string; name: string }, rows: Row[], dayList: string[]) {
  const views = rows.filter((r) => r.kind === "view"), store = rows.filter((r) => r.kind === "store");
  const clicks = rows.filter((r) => r.kind !== "view" && r.kind !== "visitor" && r.kind !== "store");
  const storeBy = (t: string) => sum(store.filter((r) => r.target === t));
  const tiles = [["Visitors", sum(rows.filter((r) => r.kind === "visitor"))], ["Page views", sum(views)], ["App Store clicks", storeBy("app-store")], ["Google Play clicks", storeBy("google-play")], ["Other link clicks", sum(clicks)]]
    .map(([k, v]) => `<div class="tile"><span class="v">${fmt(v as number)}</span><span class="k">${k}</span></div>`).join("");
  if (!rows.length) {
    return `<section id="${site.host}"><h2>${esc(site.name)} <small>${esc(site.host)}</small></h2><p class="empty">Nothing counted in this range yet.</p></section>`;
  }
  const kindName: Record<string, string> = { page: "page", section: "section", language: "language", email: "email", external: "other site" };
  return `<section id="${site.host}"><h2>${esc(site.name)} <small>${esc(site.host)}</small></h2>
<div class="tiles">${tiles}</div>
${chart(rows, dayList, site.name)}
<div class="lists">
${list("Most viewed pages", top(views, (r) => r.page), "No page views yet.")}
${list("Where visitors came from", top(views.filter((r) => r.target !== "(this site)"), (r) => r.target), "No outside visits yet.")}
${list("Store buttons, by page", top(store, (r) => `${r.page} → ${r.target === "app-store" ? "App Store" : "Google Play"}`), "No store clicks yet.")}
${list("Most clicked links", top(clicks, (r) => `${r.target} (${kindName[r.kind] || r.kind})`), "No other clicks yet.")}
</div></section>`;
}

const CSS = `
:root{--bg:#f6f6f4;--surface:#fff;--text:#191919;--muted:#666;--line:#e4e4e0;--series:#257de0;--hover:#1b64be;color-scheme:light dark}
@media (prefers-color-scheme:dark){:root{--bg:#111;--surface:#191919;--text:#efefef;--muted:#9c9c9c;--line:#2e2e2e;--series:#338ced;--hover:#84b9f3}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:15px/1.45 system-ui,-apple-system,Segoe UI,sans-serif}
main{max-width:1000px;margin:0 auto;padding:24px 16px 64px}a{color:inherit}
header{display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between}h1{margin:0;font-size:24px}
nav a{display:inline-block;padding:6px 12px;border:1px solid var(--line);border-radius:999px;margin:0 6px 0 0;text-decoration:none;color:var(--muted);background:var(--surface)}
nav a[aria-current]{color:var(--text);border-color:var(--text)}
.note,.empty,figcaption,small,.k{color:var(--muted)}.note{font-size:13px}
section{background:var(--surface);border:1px solid var(--line);border-radius:12px;padding:18px;margin-top:18px}
h2{margin:0 0 12px;font-size:19px}small{font-size:13px;font-weight:400}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px}
.tile{border:1px solid var(--line);border-radius:10px;padding:10px 12px;display:flex;flex-direction:column}.v{font-size:24px;font-weight:650;font-variant-numeric:tabular-nums}.k{font-size:13px}
figure{margin:16px 0 0}svg{width:100%;height:auto;display:block}figcaption{font-size:12px;margin-top:4px}
.bar path{fill:var(--series)}.bar .hit{fill:transparent}.bar:hover path{fill:var(--hover)}.grid{stroke:var(--line);stroke-dasharray:3 3}.axis{stroke:var(--line)}
.tick{fill:var(--muted);font-size:11px}
.lists{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:18px;margin-top:16px}
h3{font-size:14px;margin:0 0 6px}table{width:100%;border-collapse:collapse;font-size:14px}
td,th{padding:5px 0;border-bottom:1px solid var(--line);text-align:left;vertical-align:top;overflow-wrap:anywhere}th{font-weight:600;color:var(--muted);font-size:13px}
.num{text-align:right;font-variant-numeric:tabular-nums;padding-left:12px;white-space:nowrap}`;
