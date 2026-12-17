// Counts page views and link clicks on this site. No cookies, nothing stored on the device, no ID. Each event
// sends only the page, what happened and the language to /hit on this same site, which adds 1 to a daily total:
//   view  : the page was opened; target = the site the visitor came from ("(direct)" or "(this site)" if none)
//   click : a link was clicked; kind = store | page | section | language | email | external, target = where to
(() => {
  if (!navigator.sendBeacon) return;
  const send = (kind, target) => navigator.sendBeacon('/hit', new Blob([JSON.stringify(
    { page: location.pathname, kind, target, lang: document.documentElement.lang || '-' })], { type: 'text/plain' }));

  let from = '(direct)';
  try {
    if (document.referrer) {
      const r = new URL(document.referrer);
      from = r.origin === location.origin ? '(this site)' : r.hostname.replace(/^www\./, '');
    }
  } catch { /* keep (direct) */ }
  // A reload is not a new page view.
  const nav = performance.getEntriesByType && performance.getEntriesByType('navigation')[0];
  if (!nav || nav.type !== 'reload') send('view', from);

  const kindOf = (a, u) => {
    if (u.protocol === 'mailto:') return ['email', 'email'];
    if (u.protocol === 'tel:') return ['email', 'phone'];
    if (u.hostname === 'apps.apple.com') return ['store', 'app-store'];
    if (u.hostname === 'play.google.com') return ['store', 'google-play'];
    if (u.origin !== location.origin) return ['external', u.hostname.replace(/^www\./, '')];
    if (a.hasAttribute('hreflang')) return ['language', u.pathname];
    if (u.pathname === location.pathname && u.hash) return ['section', u.hash];
    return ['page', u.pathname];
  };
  document.addEventListener('click', (e) => {
    const a = e.target instanceof Element && e.target.closest('a[href]');
    if (!a) return;
    let u;
    try { u = new URL(a.getAttribute('href'), location.href); } catch { return; }
    send(...kindOf(a, u));
  }, { capture: true });
})();
