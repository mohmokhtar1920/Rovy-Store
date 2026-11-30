// Dynamic sitemap: static pages + active non-test products, any stock (test/demo items excluded).
const ORIGIN = 'https://rovy-store.pages.dev';
const SB = 'https://bkjwfmjxmxgxgaxwrnsh.supabase.co/rest/v1/products';
const KEY = 'sb_publishable_3nR3DUDrxahFNVH1j62Uow_YPexuzwb';
const PAGES = [['/', 'daily', '1.0'], ['/about', 'monthly', '0.4'], ['/contact', 'monthly', '0.5'], ['/faq', 'monthly', '0.5'], ['/privacy', 'yearly', '0.3'], ['/return-policy', 'monthly', '0.4'], ['/size-guide', 'monthly', '0.4'], ['/terms', 'yearly', '0.3']];
const isTest = (p) => /تجريبي|\btest\b|\bdemo\b/i.test(String(p.name || '') + ' ' + String(p.name_en || ''));

async function build(method) {
  const urls = PAGES.map(([p, f, pr]) => ({ loc: ORIGIN + p, f, pr }));
  try {
    const r = await fetch(SB + '?select=id,name,name_en&is_active=eq.true&order=id', { headers: { apikey: KEY } });
    if (r.ok) {
      for (const p of await r.json()) {
        if (!Number.isInteger(p.id) || p.id < 1 || isTest(p)) continue;
        urls.push({ loc: ORIGIN + '/product?id=' + p.id, f: 'weekly', pr: '0.7' });
      }
    }
  } catch (e) { /* fall back to static pages only */ }
  const body = '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    urls.map((u) => ' <url><loc>' + u.loc + '</loc><changefreq>' + u.f + '</changefreq><priority>' + u.pr + '</priority></url>').join('\n') + '\n</urlset>\n';
  return new Response(method === 'HEAD' ? null : body, { headers: { 'content-type': 'application/xml; charset=utf-8', 'cache-control': 'public, max-age=3600' } });
}

// Handle GET and HEAD with the same headers (HEAD previously fell through to a stale cached asset).
export async function onRequestGet() { return build('GET'); }
export async function onRequestHead() { return build('HEAD'); }
