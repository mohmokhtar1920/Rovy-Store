/* ROVY shop filters - bottom sheet, live count, active filter chips (mobile first) */
(function () {
  'use strict';

  var SUPABASE_URL = 'https://bkjwfmjxmxgxgaxwrnsh.supabase.co';
  var SUPABASE_KEY = (window.__ROVY_KEY__ || '').trim();
  if (!SUPABASE_KEY) {
    var m = document.documentElement.innerHTML.match(/sb_publishable_[A-Za-z0-9_-]{10,}/);
    SUPABASE_KEY = m ? m[0] : '';
  }

  var LS = { filters: 'rovyShopFilters' };
  var state = { sort: 'new', min: '', max: '', stockOnly: false, sizes: [], colors: [], categories: [] };
  var variantsLoaded = false;
  var variantsByProduct = {};

  function lang() {
    try { return (localStorage.getItem('rovyLanguage') || 'ar') === 'en' ? 'en' : 'ar'; } catch (e) { return 'ar'; }
  }
  function t(ar, en) { return lang() === 'en' ? en : ar; }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function num(v) { var n = Number(v); return isFinite(n) ? n : 0; }
  function money(v) { return Math.round(num(v)).toLocaleString('en-US') + ' ' + t('جنيه', 'EGP'); }
  function imgOf(p) { return (p && (p.image_url || (p.gallery_images && p.gallery_images[0]))) || ''; }
  function nameOf(p) { return (lang() === 'en' && p && p.name_en) ? p.name_en : ((p && p.name) || ''); }

  function toast(msg) {
    if (typeof window.showToast === 'function') { try { window.showToast(msg); return; } catch (e) {} }
    var el = document.getElementById('rx-shop-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'rx-shop-toast';
      el.style.cssText = 'position:fixed;left:50%;bottom:110px;transform:translateX(-50%);background:#171717;color:#fff;padding:12px 18px;border-radius:999px;font-size:13px;z-index:10050;max-width:88vw;text-align:center';
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.style.display = 'block';
    clearTimeout(el._t);
    el._t = setTimeout(function () { el.style.display = 'none'; }, 2600);
  }

  function injectStyles() {
    if (document.getElementById('rx-shop-styles')) return;
    var css = [
      '.rx-shop-bar{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:18px auto 6px;max-width:1200px;padding:0 16px}',
      '.rx-shop-open{display:inline-flex;align-items:center;gap:8px;border:1px solid #171717;background:#fff;color:#171717;border-radius:999px;padding:11px 18px;font-size:14px;font-weight:800;cursor:pointer}',
      '.rx-shop-open .rx-dot{background:#c49a52;color:#fff;border-radius:999px;font-size:11px;padding:2px 7px}',
      '.rx-shop-sortbox{margin-inline-start:auto;display:flex;align-items:center;gap:8px;font-size:13px;color:#55504a}',
      '.rx-shop-sortbox select{border:1px solid #e9e4da;border-radius:10px;padding:9px 12px;font-size:13px;background:#fff}',
      '.rx-chips{display:flex;gap:8px;flex-wrap:wrap;max-width:1200px;margin:6px auto 0;padding:0 16px}',
      '.rx-chip{display:inline-flex;align-items:center;gap:6px;background:#f6f1e7;border:1px solid #e6dbc7;color:#4a4335;border-radius:999px;padding:7px 12px;font-size:12px;font-weight:700}',
      '.rx-chip button{border:0;background:transparent;color:#8a7d63;font-size:14px;line-height:1;cursor:pointer;padding:0}',
      '.rx-sheet-backdrop{position:fixed;inset:0;background:rgba(20,18,15,.45);opacity:0;visibility:hidden;transition:.2s;z-index:10020}',
      '.rx-sheet-backdrop.is-open{opacity:1;visibility:visible}',
      '.rx-sheet{position:fixed;left:0;right:0;bottom:0;max-height:86vh;display:flex;flex-direction:column;background:#fff;border-radius:22px 22px 0 0;box-shadow:0 -10px 40px rgba(0,0,0,.18);transform:translateY(102%);transition:transform .25s ease;z-index:10021;direction:rtl}',
      'html[dir=ltr] .rx-sheet{direction:ltr}',
      '.rx-sheet.is-open{transform:translateY(0)}',
      '.rx-sheet-head{display:flex;align-items:center;justify-content:space-between;padding:16px 18px 10px;border-bottom:1px solid #f0ece3}',
      '.rx-sheet-head h3{margin:0;font-size:17px;font-weight:900;color:#171717}',
      '.rx-sheet-close{border:0;background:#f5f2ec;border-radius:50%;width:34px;height:34px;font-size:16px;cursor:pointer;color:#55504a}',
      '.rx-sheet-body{overflow-y:auto;padding:14px 18px 8px;-webkit-overflow-scrolling:touch}',
      '.rx-fgroup{margin-bottom:16px}',
      '.rx-fgroup h4{margin:0 0 8px;font-size:13px;font-weight:800;color:#55504a}',
      '.rx-prices{display:flex;gap:10px}',
      '.rx-prices input{flex:1;min-width:0;border:1px solid #e9e4da;border-radius:12px;padding:12px;font-size:14px;background:#fff}',
      '.rx-opts{display:flex;gap:8px;flex-wrap:wrap}',
      '.rx-opt{border:1px solid #e9e4da;background:#fff;border-radius:999px;padding:9px 14px;font-size:13px;cursor:pointer;color:#3d3a34}',
      '.rx-opt.is-on{border-color:#171717;background:#171717;color:#fff;font-weight:800}',
      '.rx-switch{display:flex;align-items:center;gap:10px;font-size:14px;color:#3d3a34}',
      '.rx-switch input{width:20px;height:20px;accent-color:#171717}',
      '.rx-sheet-foot{position:sticky;bottom:0;display:flex;gap:10px;padding:12px 18px calc(12px + env(safe-area-inset-bottom));border-top:1px solid #f0ece3;background:#fff}',
      '.rx-sheet-foot button{flex:1;border-radius:14px;padding:14px;font-size:14px;font-weight:800;cursor:pointer}',
      '.rx-sheet-apply{border:0;background:#171717;color:#fff}',
      '.rx-sheet-reset{border:1px solid #dcd6c8;background:#fff;color:#55504a;flex:0 0 40%}',
      '.rx-hide{display:none!important}','#rx-shop-tools{display:none!important}','#rx-compare-bar{bottom:84px!important}',
      '.rx-empty{grid-column:1/-1;text-align:center;color:#777;padding:26px}'
    ].join('');
    var el = document.createElement('style');
    el.id = 'rx-shop-styles';
    el.textContent = css;
    document.head.appendChild(el);
  }

  function products() {
    try { if (typeof allProducts !== 'undefined' && Array.isArray(allProducts) && allProducts.length) return allProducts; } catch (e) {}
    return [];
  }

  function loadVariants() {
    if (variantsLoaded) return Promise.resolve(variantsByProduct);
    variantsLoaded = true;
    if (!SUPABASE_KEY) return Promise.resolve(variantsByProduct);
    return fetch(SUPABASE_URL + '/rest/v1/product_variants?select=product_id,size,color,stock', {
      headers: { apikey: SUPABASE_KEY, Authorization: 'Bearer ' + SUPABASE_KEY }
    }).then(function (r) { return r.ok ? r.json() : []; }).then(function (rows) {
      var ck = function (c) { return String(c || '').replace(/[\u0623\u0625\u0622]/g, '\u0627').replace(/\s+/g, ' ').trim().toLowerCase(); };
      var canon = {};
      (rows || []).forEach(function (v) {
        if (!v.color) return;
        var k = ck(v.color), cur = canon[k], hasH = /[\u0623\u0625\u0622]/.test(v.color);
        if (!cur || (hasH && !/[\u0623\u0625\u0622]/.test(cur))) canon[k] = String(v.color).trim();
      });
      (rows || []).forEach(function (v) {
        if (v.color) v.color = canon[ck(v.color)];
        var id = Number(v.product_id);
        if (!variantsByProduct[id]) variantsByProduct[id] = [];
        variantsByProduct[id].push(v);
      });
      return variantsByProduct;
    }).catch(function () { return variantsByProduct; });
  }

  function optionsFrom() {
    var cats = {}, sizes = {}, colors = {};
    products().forEach(function (p) {
      if (p.category) cats[p.category] = true;
      (variantsByProduct[Number(p.id)] || []).forEach(function (v) {
        if (v.size) sizes[v.size] = true;
        if (v.color) colors[v.color] = true;
      });
    });
    return { categories: Object.keys(cats).sort(), sizes: Object.keys(sizes).sort(), colors: Object.keys(colors).sort() };
  }

  function matches(p) {
    var price = num(p.price);
    if (state.min !== '' && price < num(state.min)) return false;
    if (state.max !== '' && price > num(state.max)) return false;
    if (state.categories.length && state.categories.indexOf(p.category) === -1) return false;
    var vs = variantsByProduct[Number(p.id)] || [];
    // Variant products must use the sum of their sellable variants, not the
    // parent product.stock field (which may be zero or stale).
    var hasVariants = vs.length > 0;
    var hasStock = hasVariants
      ? vs.some(function (v) { return num(v.stock) > 0; })
      : num(p.stock) > 0;
    if (state.stockOnly && !hasStock) return false;
    if (state.sizes.length) {
      var okSize = vs.some(function (v) {
        return state.sizes.indexOf(v.size) > -1 && (!state.stockOnly || num(v.stock) > 0);
      });
      if (!okSize) return false;
    }
    if (state.colors.length) {
      var okColor = vs.some(function (v) {
        return state.colors.indexOf(v.color) > -1 && (!state.stockOnly || num(v.stock) > 0);
      });
      if (!okColor) return false;
    }
    return true;
  }

  function currentList() {
    var list = products().filter(matches);
    var discount = function (p) {
      var c = num(p.compare_at_price), pr = num(p.price);
      return c > pr && c > 0 ? (c - pr) / c : 0;
    };
    if (state.sort === 'price-asc') list.sort(function (a, b) { return num(a.price) - num(b.price); });
    else if (state.sort === 'price-desc') list.sort(function (a, b) { return num(b.price) - num(a.price); });
    else if (state.sort === 'discount') list.sort(function (a, b) { return discount(b) - discount(a); });
    else list.sort(function (a, b) { return Number(b.id) - Number(a.id); });
    return list;
  }

  function activeCount() {
    var n = 0;
    if (state.min !== '' || state.max !== '') n++;
    if (state.stockOnly) n++;
    n += state.sizes.length + state.colors.length + state.categories.length;
    return n;
  }

  function renderChips() {
    var host = document.getElementById('rx-shop-chips');
    if (!host) return;
    var chips = [];
    if (state.min !== '') chips.push({ k: 'min', label: t('من ', 'From ') + money(state.min) });
    if (state.max !== '') chips.push({ k: 'max', label: t('إلى ', 'To ') + money(state.max) });
    state.categories.forEach(function (c) { chips.push({ k: 'cat:' + c, label: c }); });
    state.sizes.forEach(function (s) { chips.push({ k: 'size:' + s, label: t('مقاس ', 'Size ') + s }); });
    state.colors.forEach(function (c) { chips.push({ k: 'color:' + c, label: c }); });
    if (state.stockOnly) chips.push({ k: 'stock', label: t('المتوفر فقط', 'In stock only') });
    host.innerHTML = chips.map(function (c) {
      return '<span class="rx-chip">' + esc(c.label) + '<button type="button" data-rx-chip="' + esc(c.k) + '" aria-label="' + esc(t('إزالة', 'Remove')) + '">✕</button></span>';
    }).join('');
    host.style.display = chips.length ? 'flex' : 'none';
  }

  function removeChip(k) {
    if (k === 'min') state.min = '';
    else if (k === 'max') state.max = '';
    else if (k === 'stock') state.stockOnly = false;
    else if (k.indexOf('cat:') === 0) state.categories = state.categories.filter(function (x) { return x !== k.slice(4); });
    else if (k.indexOf('size:') === 0) state.sizes = state.sizes.filter(function (x) { return x !== k.slice(5); });
    else if (k.indexOf('color:') === 0) state.colors = state.colors.filter(function (x) { return x !== k.slice(6); });
    syncSheetInputs();
    renderChips();
    renderResults(false);
  }

  function syncSheetInputs() {
    var set = function (id, v) { var el = document.getElementById(id); if (el) el.value = v; };
    set('rx-s-min', state.min); set('rx-s-max', state.max);
    var so = document.getElementById('rx-s-stock'); if (so) so.checked = state.stockOnly;
    ['size', 'color', 'cat'].forEach(function (kind) {
      var arr = kind === 'size' ? state.sizes : kind === 'color' ? state.colors : state.categories;
      var nodes = document.querySelectorAll('[data-rx-opt="' + kind + '"]');
      Array.prototype.forEach.call(nodes, function (n) {
        n.classList.toggle('is-on', arr.indexOf(n.getAttribute('data-val')) > -1);
      });
    });
    var count = document.getElementById('rx-s-count');
    if (count) count.textContent = t('اعرض ', 'Show ') + currentList().length + t(' منتج', ' products');
  }

  function renderResults(scroll) {
    var list = currentList();
    var section = document.getElementById('rx-shop-section');
    if (!section) {
      section = document.createElement('section');
      section.id = 'rx-shop-section';
      section.style.cssText = 'max-width:1200px;margin:22px auto;padding:0 16px';
      var na = document.getElementById('newArrivals');
      if (na && na.parentNode) na.parentNode.insertBefore(section, na.nextSibling);
      else document.body.appendChild(section);
      var bs = document.getElementById('bestSellers'); if (bs) bs.classList.add('rx-hide');
      var ed = document.querySelector('.rovy-edit-section'); if (ed) ed.classList.add('rx-hide');
    }
    var card = (typeof createProductCard === 'function') ? createProductCard : null;
    var html = '<h2 class="section-title">' + esc(t('النتائج (' + list.length + ')', 'Results (' + list.length + ')')) + '</h2>';
    html += '<div class="products-grid">' + (list.length
      ? list.map(function (p) {
          if (card) { try { return card(p); } catch (e) {} }
          return '<a class="rx-rail-card" href="product.html?id=' + Number(p.id) + '"><img src="' + esc(imgOf(p)) + '" alt="' + esc(nameOf(p)) + '"><span>' + esc(nameOf(p)) + '</span><small>' + esc(money(p.price)) + '</small></a>';
        }).join('')
      : '<p class="rx-empty">' + esc(t('مفيش منتجات مطابقة للفلاتر دي', 'No products match these filters')) + '</p>') + '</div>';
    section.innerHTML = html;
    if (typeof window.rovyExtras === 'object' && window.rovyExtras && typeof decorateCards === 'function') { try { decorateCards(section); } catch (e) {} }
    var dot = document.getElementById('rx-shop-dot');
    var n = activeCount();
    if (dot) { dot.textContent = n; dot.style.display = n ? 'inline-block' : 'none'; }
    if (scroll !== false) section.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function optButtons(kind, values) {
    return values.map(function (v) {
      return '<button type="button" class="rx-opt" data-rx-opt="' + kind + '" data-val="' + esc(v) + '">' + esc(v) + '</button>';
    }).join('');
  }

  function buildSheet() {
    if (document.getElementById('rx-shop-sheet')) return;
    var opts = optionsFrom();
    var backdrop = document.createElement('div');
    backdrop.className = 'rx-sheet-backdrop';
    backdrop.id = 'rx-shop-backdrop';
    var sheet = document.createElement('div');
    sheet.className = 'rx-sheet';
    sheet.id = 'rx-shop-sheet';
    sheet.innerHTML = [
      '<div class="rx-sheet-head"><h3>' + esc(t('تصفية المنتجات', 'Filter products')) + '</h3>',
      '<button class="rx-sheet-close" type="button" id="rx-s-close" aria-label="' + esc(t('إغلاق', 'Close')) + '">✕</button></div>',
      '<div class="rx-sheet-body">',
      '<div class="rx-fgroup"><h4>' + esc(t('السعر', 'Price')) + '</h4><div class="rx-prices">',
      '<input id="rx-s-min" type="number" min="0" inputmode="numeric" placeholder="' + esc(t('من', 'Min')) + '">',
      '<input id="rx-s-max" type="number" min="0" inputmode="numeric" placeholder="' + esc(t('إلى', 'Max')) + '">',
      '</div></div>',
      opts.categories.length ? '<div class="rx-fgroup"><h4>' + esc(t('القسم', 'Category')) + '</h4><div class="rx-opts">' + optButtons('cat', opts.categories) + '</div></div>' : '',
      opts.sizes.length ? '<div class="rx-fgroup"><h4>' + esc(t('المقاس', 'Size')) + '</h4><div class="rx-opts">' + optButtons('size', opts.sizes) + '</div></div>' : '',
      opts.colors.length ? '<div class="rx-fgroup"><h4>' + esc(t('اللون', 'Color')) + '</h4><div class="rx-opts">' + optButtons('color', opts.colors) + '</div></div>' : '',
      '<div class="rx-fgroup"><label class="rx-switch"><input id="rx-s-stock" type="checkbox"> ' + esc(t('المتوفر فقط', 'In stock only')) + '</label></div>',
      '</div>',
      '<div class="rx-sheet-foot">',
      '<button class="rx-sheet-reset" type="button" id="rx-s-reset">' + esc(t('مسح الكل', 'Reset')) + '</button>',
      '<button class="rx-sheet-apply" type="button" id="rx-s-apply"><span id="rx-s-count">' + esc(t('اعرض', 'Show')) + '</span></button>',
      '</div>'
    ].join('');
    document.body.appendChild(backdrop);
    document.body.appendChild(sheet);

    backdrop.addEventListener('click', closeSheet);
    document.getElementById('rx-s-close').addEventListener('click', closeSheet);
    sheet.addEventListener('click', function (ev) {
      var b = ev.target.closest ? ev.target.closest('[data-rx-opt]') : null;
      if (!b) return;
      var kind = b.getAttribute('data-rx-opt'), val = b.getAttribute('data-val');
      var arr = kind === 'size' ? state.sizes : kind === 'color' ? state.colors : state.categories;
      var i = arr.indexOf(val);
      if (i > -1) arr.splice(i, 1); else arr.push(val);
      syncSheetInputs();
    });
    ['rx-s-min', 'rx-s-max'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.addEventListener('input', function () {
        state.min = id === 'rx-s-min' ? el.value : state.min;
        state.max = id === 'rx-s-max' ? el.value : state.max;
        var c = document.getElementById('rx-s-count');
        if (c) c.textContent = t('اعرض ', 'Show ') + currentList().length + t(' منتج', ' products');
      });
    });
    var stock = document.getElementById('rx-s-stock');
    if (stock) stock.addEventListener('change', function () { state.stockOnly = stock.checked; syncSheetInputs(); });
    document.getElementById('rx-s-apply').addEventListener('click', function () {
      closeSheet();
      renderChips();
      renderResults(true);
    });
    document.getElementById('rx-s-reset').addEventListener('click', function () {
      state.min = ''; state.max = ''; state.stockOnly = false;
      state.sizes = []; state.colors = []; state.categories = [];
      syncSheetInputs();
      renderChips();
      renderResults(false);
    });
    syncSheetInputs();
  }

  function openSheet() {
    buildSheet();
    syncSheetInputs();
    document.getElementById('rx-shop-backdrop').classList.add('is-open');
    document.getElementById('rx-shop-sheet').classList.add('is-open');
  }
  function closeSheet() {
    var b = document.getElementById('rx-shop-backdrop');
    var s = document.getElementById('rx-shop-sheet');
    if (b) b.classList.remove('is-open');
    if (s) s.classList.remove('is-open');
  }

  function mountBar() {
    if (document.getElementById('rx-shop-bar')) return;
    var anchor = document.getElementById('newArrivals') || document.querySelector('main') || document.body;
    var bar = document.createElement('div');
    bar.className = 'rx-shop-bar';
    bar.id = 'rx-shop-bar';
    bar.innerHTML = [
      '<button class="rx-shop-open" type="button" id="rx-shop-open">',
      '<i class="fas fa-sliders" aria-hidden="true"></i>',
      '<span>' + esc(t('تصفية', 'Filter')) + '</span>',
      '<span class="rx-dot" id="rx-shop-dot" style="display:none">0</span>',
      '</button>',
      '<div class="rx-shop-sortbox"><span>' + esc(t('ترتيب', 'Sort')) + '</span>',
      '<select id="rx-shop-sort">',
      '<option value="new">' + esc(t('الأحدث', 'Newest')) + '</option>',
      '<option value="price-asc">' + esc(t('الأقل سعرًا', 'Price: low to high')) + '</option>',
      '<option value="price-desc">' + esc(t('الأعلى سعرًا', 'Price: high to low')) + '</option>',
      '<option value="discount">' + esc(t('أعلى خصم', 'Biggest discount')) + '</option>',
      '</select></div>'
    ].join('');
    var chips = document.createElement('div');
    chips.className = 'rx-chips';
    chips.id = 'rx-shop-chips';
    chips.style.display = 'none';
    var cat0 = document.getElementById('categories'); if (cat0 && cat0.parentNode) { cat0.parentNode.insertBefore(bar, cat0.nextSibling); cat0.parentNode.insertBefore(chips, bar.nextSibling); } else if (anchor && anchor.parentNode) {
      anchor.parentNode.insertBefore(bar, anchor);
      anchor.parentNode.insertBefore(chips, anchor);
    } else {
      document.body.appendChild(bar);
      document.body.appendChild(chips);
    }
    document.getElementById('rx-shop-open').addEventListener('click', openSheet);
    document.getElementById('rx-shop-sort').addEventListener('change', function (ev) {
      state.sort = ev.target.value;
      renderResults(true);
    });
    chips.addEventListener('click', function (ev) {
      var b = ev.target.closest ? ev.target.closest('[data-rx-chip]') : null;
      if (b) removeChip(b.getAttribute('data-rx-chip'));
    });
  }

  function boot() {
    var page = location.pathname.split('/').pop() || 'index.html';
    if (page && page.indexOf('.') === -1) page = page + '.html';
    if (page !== 'index.html' && page !== '') return;
    injectStyles();
    var tries = 0;
    var timer = setInterval(function () {
      tries++;
      if (!products().length && tries < 40) return;
      clearInterval(timer);
      loadVariants().then(function () {
        mountBar();
        renderChips();
        var so = document.getElementById('rx-shop-sort');
        if (so) so.value = state.sort;
      });
    }, 250);
  }

  window.rovyShop = { open: openSheet, state: state };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
