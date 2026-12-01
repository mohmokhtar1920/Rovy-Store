// Serves product.html with a per-product canonical/og:url in the initial HTML for valid ?id=N,
// and a server-side noindex for test/demo products (so crawlers see it without running JS).
// Client-side logic (JSON-LD, stock display) is unchanged.
const ORIGIN = 'https://rovy-store.pages.dev';
const SB = 'https://bkjwfmjxmxgxgaxwrnsh.supabase.co/rest/v1/products';
const KEY = 'sb_publishable_3nR3DUDrxahFNVH1j62Uow_YPexuzwb';
const isTest = (p) => /تجريبي|\btest\b|\bdemo\b/i.test(String(p && p.name || '') + ' ' + String(p && p.name_en || ''));

async function isTestProduct(id) {
  try {
    const r = await fetch(SB + '?select=id,name,name_en&id=eq.' + id + '&limit=1', { headers: { apikey: KEY } });
    if (!r.ok) return null;
    const rows = await r.json();
    if (!Array.isArray(rows) || !rows.length) return null;
    return isTest(rows[0]);
  } catch (e) {
    return null; // unknown: leave the page as-is; the client-side check still applies
  }
}

export async function onRequest(context) {
  const { request, env } = context;
  if (request.method !== 'GET' && request.method !== 'HEAD') return env.ASSETS.fetch(request);
  const res = await env.ASSETS.fetch(request);
  const id = new URL(request.url).searchParams.get('id');
  const ct = res.headers.get('content-type') || '';
  if (!id || !/^[1-9]\d{0,9}$/.test(id) || res.status !== 200 || !ct.includes('text/html')) return res;
  const url = ORIGIN + '/product?id=' + id;
  const test = await isTestProduct(id);
  let rewriter = new HTMLRewriter()
    .on('link[rel="canonical"]', { element(e) { e.setAttribute('href', url); } })
    .on('meta[property="og:url"]', { element(e) { e.setAttribute('content', url); } });
  if (test === true) {
    rewriter = rewriter.on('head', { element(e) { e.append('<meta name="robots" content="noindex,nofollow">', { html: true }); } });
  }
  return rewriter.transform(res);
}
