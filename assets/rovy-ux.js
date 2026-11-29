/* ROVY mobile UX layer: sticky bottom tab bar (phones only). Additive, no checkout code touched. */
(function () {
  'use strict';
  if (window.__rovyUx) return; window.__rovyUx = 1;
  var isEn = (document.documentElement.lang || '').toLowerCase().indexOf('en') === 0 || document.documentElement.dir === 'ltr';
  function t(ar, en) { return isEn ? en : ar; }
  var css = [
    '.rv-tabs{display:none}',
    '@media(max-width:768px){',
    '.rv-tabs{display:grid;grid-template-columns:repeat(5,1fr);position:fixed;left:0;right:0;bottom:0;z-index:9990;background:#fff;border-top:1px solid #e8e0d4;box-shadow:0 -6px 20px rgba(0,0,0,.07);padding:6px 4px calc(6px + env(safe-area-inset-bottom));direction:rtl}',
    '.rv-tab{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;min-height:48px;background:none;border:0;color:#6b6258;font:inherit;font-size:11px;font-weight:800;text-decoration:none;cursor:pointer;position:relative;-webkit-tap-highlight-color:transparent}',
    '.rv-tab i{font-size:19px}',
    '.rv-tab.is-on{color:#171717}',
    '.rv-tab.is-on i{color:#b58a61}',
    '.rv-badge{position:absolute;top:2px;left:50%;margin-left:6px;min-width:17px;height:17px;border-radius:9px;background:#b58a61;color:#fff;font-size:10px;line-height:17px;text-align:center;padding:0 4px;display:none}',
    'body.rv-has-tabs{padding-bottom:calc(64px + env(safe-area-inset-bottom))}',
    'body.rv-has-tabs .whatsapp-float{bottom:calc(74px + env(safe-area-inset-bottom))!important}',
    'body.rv-has-tabs #rx-compare-bar{bottom:calc(76px + env(safe-area-inset-bottom))!important}',
    'body:has(.cart-sidebar.open) .rv-tabs,body:has(#rx-wish-panel.is-open) .rv-tabs,body:has(.rx-shop-sheet.is-open) .rv-tabs,body:has(#rx-shop-sheet.is-open) .rv-tabs{display:none}',
    '}'
  ].join('\n');
  function el(tag, attrs, html) { var e = document.createElement(tag); for (var k in attrs) e.setAttribute(k, attrs[k]); if (html) e.innerHTML = html; return e; }
  function cartCount() { var c = document.getElementById('cartCount'); return c ? (parseInt(c.textContent, 10) || 0) : 0; }
  function wishCount() { var c = document.getElementById('rx-wish-count'); return c ? (parseInt(c.textContent, 10) || 0) : 0; }
  function mount() {
    if (document.getElementById('rv-tabs')) return;
    if (!/(^|\/)(index\.html)?$/.test(location.pathname) && !/\/Rovy-Store\/?$/.test(location.pathname)) return;
    if (!document.getElementById('cartSidebar')) return;
    var st = el('style', { id: 'rv-ux-styles' }); st.textContent = css; document.head.appendChild(st);
    var bar = el('nav', { id: 'rv-tabs', class: 'rv-tabs', 'aria-label': t('التنقل', 'Navigation') });
    var acc = document.getElementById('accountLink');
    var items = [
      { id: 'home', icon: 'fa-house', label: t('الرئيسية', 'Home'), act: function () { window.scrollTo({ top: 0, behavior: 'smooth' }); } },
      { id: 'cats', icon: 'fa-table-cells-large', label: t('الأقسام', 'Categories'), act: function () { var c = document.getElementById('categories'); if (c) c.scrollIntoView({ behavior: 'smooth', block: 'start' }); } },
      { id: 'wish', icon: 'fa-heart', label: t('المفضلة', 'Wishlist'), badge: wishCount, act: function () { if (window.rovyExtras && window.rovyExtras.openWishlist) window.rovyExtras.openWishlist(); else { var b = document.getElementById('rx-wish-btn'); if (b) b.click(); } } },
      { id: 'cart', icon: 'fa-bag-shopping', label: t('السلة', 'Cart'), badge: cartCount, act: function () { if (typeof window.toggleCart === 'function') window.toggleCart(); } },
      { id: 'acct', icon: 'fa-user', label: t('حسابي', 'Account'), href: acc ? acc.getAttribute('href') : 'auth.html' }
    ];
    items.forEach(function (it) {
      var n = it.href ? el('a', { class: 'rv-tab', href: it.href }) : el('button', { class: 'rv-tab', type: 'button' });
      n.setAttribute('data-tab', it.id);
      n.innerHTML = '<i class="fas ' + it.icon + '" aria-hidden="true"></i><span>' + it.label + '</span>' + (it.badge ? '<span class="rv-badge"></span>' : '');
      if (it.act) n.addEventListener('click', function () { it.act(); });
      n._it = it; bar.appendChild(n);
    });
    document.body.appendChild(bar);
    document.body.classList.add('rv-has-tabs');
    function refresh() {
      bar.querySelectorAll('.rv-tab').forEach(function (n) {
        var it = n._it; if (!it.badge) return;
        var b = n.querySelector('.rv-badge'), v = it.badge();
        b.textContent = v > 99 ? '99+' : v; b.style.display = v ? 'block' : 'none';
      });
      var cats = document.getElementById('categories'), homeOn = true;
      if (cats) { var r = cats.getBoundingClientRect(); homeOn = r.top > innerHeight * .5; var catOn = r.top <= innerHeight * .5 && r.bottom > 120; }
      bar.querySelector('[data-tab=home]').classList.toggle('is-on', homeOn);
      bar.querySelector('[data-tab=cats]').classList.toggle('is-on', !!catOn);
    }
    refresh();
    addEventListener('scroll', function () { clearTimeout(refresh._t); refresh._t = setTimeout(refresh, 80); }, { passive: true });
    setInterval(refresh, 1500);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();
})();
