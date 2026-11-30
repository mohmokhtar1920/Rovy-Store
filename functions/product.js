// Serves product.html with a per-product canonical/og:url in the initial HTML for valid ?id=N,
// instead of the shared no-id canonical. Client-side logic (noindex for test items, JSON-LD) is unchanged.
const ORIGIN = 'https://rovy-store.pages.dev';

export async function onRequest(context) {
  const { request, env } = context;
  if (request.method !== 'GET' && request.method !== 'HEAD') return env.ASSETS.fetch(request);
  const res = await env.ASSETS.fetch(request);
  const id = new URL(request.url).searchParams.get('id');
  const ct = res.headers.get('content-type') || '';
  if (!id || !/^[1-9]\d{0,9}$/.test(id) || res.status !== 200 || !ct.includes('text/html')) return res;
  const url = ORIGIN + '/product?id=' + id;
  return new HTMLRewriter()
    .on('link[rel="canonical"]', { element(e) { e.setAttribute('href', url); } })
    .on('meta[property="og:url"]', { element(e) { e.setAttribute('content', url); } })
    .transform(res);
}
