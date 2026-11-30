/* ROVY STORE — storefront extras
 * Additive layer: wishlist, compare, recently viewed, filters/sort,
 * complementary products, low-stock badges, back-in-stock requests,
 * free-shipping progress. Nothing here changes existing page logic.
 */
(function () {
  'use strict';

  var LS = {
    wishlist: 'rovyWishlist',
    compare: 'rovyCompare',
    recent: 'rovyRecent'
  };
  var MAX_COMPARE = 4;
  var MAX_RECENT = 8;

  function lang() {
    try { return localStorage.getItem('rovyLanguage') === 'en' ? 'en' : 'ar'; } catch (e) { return 'ar'; }
  }
  function t(ar, en) { return lang() === 'en' ? en : ar; }
  function num(v) { var n = Number(v); return Number.isFinite(n) ? n : 0; }
  function money(v) { return num(v).toLocaleString('en-US') + (lang() === 'en' ? ' EGP' : ' جنيه'); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }
  function read(key) {
    try {
      var v = JSON.parse(localStorage.getItem(key) || '[]');
      return Array.isArray(v) ? v : [];
    } catch (e) { return []; }
  }
  function write(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) {}
    emit(key);
  }
  function emit(key) {
    try { document.dispatchEvent(new CustomEvent('rovy:store-changed', { detail: { key: key } })); } catch (e) {}
  }
  function ids(key) { return read(key).map(function (x) { return Number(x && x.id != null ? x.id : x); }).filter(function (n) { return Number.isSafeInteger(n) && n > 0; }); }

  /* ---------- supabase access (page exposes a client; fall back to REST) ---------- */
  function sb() {
    try { if (typeof supabaseClient !== 'undefined' && supabaseClient) return supabaseClient; } catch (e) {}
    return null;
  }
  function restUrl() {
    try { if (typeof SUPABASE_URL !== 'undefined' && SUPABASE_URL) return String(SUPABASE_URL).replace(/\/$/, ''); } catch (e) {}
    return 'https://bkjwfmjxmxgxgaxwrnsh.supabase.co';
  }
  function anonKey() {
    try { if (typeof SUPABASE_ANON_KEY !== 'undefined' && SUPABASE_ANON_KEY) return String(SUPABASE_ANON_KEY); } catch (e) {}
    return '';
  }
  function rest(path, opts) {
    opts = opts || {};
    var headers = { apikey: anonKey(), 'Content-Type': 'application/json' };
    if (anonKey() && String(anonKey()).indexOf('sb_') !== 0) headers.Authorization = 'Bearer ' + anonKey();
    else if (anonKey()) headers.Authorization = 'Bearer ' + anonKey();
    return fetch(restUrl() + path, {
      method: opts.method || 'GET',
      headers: headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined
    });
  }
  /* ---------- account sync (wishlist) ---------- */
  var AUTH_STORAGE_KEY = 'sb-bkjwfmjxmxgxgaxwrnsh-auth-token';
  function session() {
    try {
      var s = JSON.parse(localStorage.getItem(AUTH_STORAGE_KEY) || 'null');
      if (!s || !s.access_token || !s.user || !s.user.id) return null;
      var exp = Number(s.expires_at) || 0;
      if (exp && exp * 1000 < Date.now() + 30000) return null;
      return { token: s.access_token, uid: s.user.id, email: s.user.email || '' };
    } catch (e) { return null; }
  }
  function restAuth(path, opts, sess) {
    opts = opts || {};
    var headers = { apikey: anonKey(), 'Content-Type': 'application/json', Authorization: 'Bearer ' + sess.token };
    if (opts.prefer) headers.Prefer = opts.prefer;
    return fetch(restUrl() + path, {
      method: opts.method || 'GET',
      headers: headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined
    });
  }
  function syncWishlistFromAccount() {
    var sess = session();
    if (!sess) return;
    restAuth('/rest/v1/wishlist_items?select=product_id', {}, sess)
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (rows) {
        if (!rows) return;
        var remote = rows.map(function (x) { return Number(x.product_id); }).filter(function (n) { return Number.isSafeInteger(n) && n > 0; });
        var local = read(LS.wishlist).map(function (x) { return typeof x === 'object' ? x : { id: Number(x) }; });
        var localIds = local.map(function (x) { return Number(x.id); });
        var merged = local.slice();
        remote.forEach(function (id) { if (localIds.indexOf(id) === -1) merged.push({ id: id }); });
        if (merged.length !== local.length) write(LS.wishlist, merged);
        var toUpload = localIds.filter(function (id) { return remote.indexOf(id) === -1; })
          .map(function (id) { return { user_id: sess.uid, product_id: id }; });
        if (toUpload.length) {
          restAuth('/rest/v1/wishlist_items', { method: 'POST', body: toUpload, prefer: 'resolution=ignore-duplicates,return=minimal' }, sess).catch(function () {});
        }
        updateWishCount();
        renderWishPanel();
      })
      .catch(function () {});
  }
  function pushWishChange(id, on) {
    var sess = session();
    if (!sess) return;
    if (on) {
      restAuth('/rest/v1/wishlist_items', { method: 'POST', body: [{ user_id: sess.uid, product_id: Number(id) }], prefer: 'resolution=ignore-duplicates,return=minimal' }, sess).catch(function () {});
    } else {
      restAuth('/rest/v1/wishlist_items?user_id=eq.' + encodeURIComponent(sess.uid) + '&product_id=eq.' + Number(id), { method: 'DELETE' }, sess).catch(function () {});
    }
  }

  var productCache = {};
  function fetchProductsByIds(list) {
    var missing = list.filter(function (id) { return !productCache[id]; });
    if (!missing.length) return Promise.resolve(list.map(function (id) { return productCache[id]; }).filter(Boolean));
    var filter = 'in.(' + missing.join(',') + ')';
    return rest('/rest/v1/products?select=id,name,name_en,price,compare_at_price,image_url,category,stock,is_active&id=' + filter)
      .then(function (r) { return r.ok ? r.json() : []; })
      .then(function (rows) {
        (rows || []).forEach(function (p) { productCache[Number(p.id)] = p; });
        return missing.map(function (id) { return productCache[id]; }).filter(Boolean);
      })
      .catch(function () { return []; });
  }

  /* ---------- styles ---------- */
  function injectStyles() {
    if (document.getElementById('rovy-extras-styles')) return;
    var css = [
      '.rx-tools{display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between;margin:0 0 18px;padding:14px 16px;background:#fff;border:1px solid var(--rovy-line,#e9e4da);border-radius:16px;box-shadow:0 5px 20px rgba(0,0,0,.035)}',
      '.rx-tools-group{display:flex;flex-wrap:wrap;gap:8px;align-items:center}',
      '.rx-tools label{font-size:13px;color:#77736c}',
      '.rx-tools select,.rx-tools input{font-size:13px;padding:8px 10px;border:1px solid #e9e4da;border-radius:10px;background:#fff;color:#171717;min-width:110px}',
      '.rx-tools input[type=number]{min-width:88px}',
      '.rx-btn{font-size:13px;padding:8px 14px;border-radius:10px;border:1px solid #e9e4da;background:#fff;color:#171717;cursor:pointer}',
      '.rx-btn:hover{border-color:var(--rovy-gold,#c49a52)}',
      '.rx-btn-primary{background:#171717;color:#fff;border-color:#171717}',
      '.rx-card-actions{position:absolute;top:10px;left:10px;display:flex;flex-direction:column;gap:6px;z-index:3}',
      'html[dir=rtl] .rx-card-actions{left:auto;right:10px}',
      '.rovy-product-card{position:relative}',
      '.rx-icon-btn{width:34px;height:34px;border-radius:50%;border:1px solid rgba(23,23,23,.12);background:rgba(255,255,255,.94);display:flex;align-items:center;justify-content:center;font-size:14px;color:#171717;cursor:pointer;box-shadow:0 3px 10px rgba(0,0,0,.08)}',
      '.rx-icon-btn:hover{border-color:var(--rovy-gold,#c49a52);color:var(--rovy-gold,#c49a52)}',
      '.rx-icon-btn.is-on{background:var(--rovy-gold,#c49a52);border-color:var(--rovy-gold,#c49a52);color:#fff}',
      '.rx-stock-badge{position:absolute;bottom:10px;left:10px;z-index:3;font-size:11px;font-weight:700;padding:4px 9px;border-radius:999px;background:#fff4e0;color:#8a5a12;border:1px solid #f0d9ac}',
      'html[dir=rtl] .rx-stock-badge{left:auto;right:10px}',
      '.rx-panel{position:fixed;inset:0;z-index:9998;display:none}',
      '.rx-panel.is-open{display:block}',
      '.rx-panel-overlay{position:absolute;inset:0;background:rgba(23,23,23,.45)}',
      '.rx-panel-card{position:absolute;top:0;bottom:0;right:0;width:min(420px,92vw);background:#fbfaf7;display:flex;flex-direction:column;box-shadow:-12px 0 40px rgba(0,0,0,.18)}',
      'html[dir=rtl] .rx-panel-card{right:auto;left:0}',
      '.rx-panel-head{display:flex;align-items:center;justify-content:space-between;padding:18px 20px;border-bottom:1px solid #e9e4da;background:#fff}',
      '.rx-panel-head h3{margin:0;font-size:17px}',
      '.rx-panel-body{flex:1;overflow:auto;padding:14px 16px}',
      '.rx-item{display:flex;gap:12px;padding:12px 0;border-bottom:1px solid #ece7dd}',
      '.rx-sync-note{font-size:12px;color:#77736c;margin:0 0 10px;display:flex;gap:6px;align-items:center}',
      '.rx-bis-consent{display:flex;gap:8px;align-items:flex-start;font-size:12px;color:#555;margin-top:10px;line-height:1.6}',
      '.rx-bis-consent input{margin-top:3px}',
      '.rx-share-row{display:flex;gap:8px;margin-top:10px;flex-wrap:wrap}',
      '.rx-size-guide-link{display:inline-flex;gap:6px;align-items:center;font-size:13px;color:#555;margin-top:8px;text-decoration:none;border-bottom:1px dashed #999}',
      '.rx-item img{width:64px;height:78px;object-fit:cover;border-radius:10px;background:#eee}',
      '.rx-item-main{flex:1;min-width:0}',
      '.rx-item-title{font-size:14px;font-weight:700;margin:0 0 4px;color:#171717}',
      '.rx-item-price{font-size:13px;color:#77736c;margin:0 0 8px}',
      '.rx-item-actions{display:flex;gap:8px;flex-wrap:wrap}',
      '.rx-mini{font-size:12px;padding:6px 10px;border-radius:8px;border:1px solid #e9e4da;background:#fff;cursor:pointer}',
      '.rx-mini:hover{border-color:var(--rovy-gold,#c49a52)}',
      '.rx-empty{color:#77736c;font-size:14px;text-align:center;padding:30px 10px}',
      '.rx-compare-bar{position:fixed;left:50%;transform:translateX(-50%);bottom:18px;z-index:9997;display:none;align-items:center;gap:12px;background:#171717;color:#fff;padding:12px 16px;border-radius:999px;box-shadow:0 12px 30px rgba(0,0,0,.25);font-size:13px}',
      '.rx-compare-bar.is-on{display:flex}',
      '.rx-compare-bar button{border:0;border-radius:999px;padding:8px 14px;font-size:13px;cursor:pointer}',
      '.rx-compare-go{background:var(--rovy-gold,#c49a52);color:#fff}',
      '.rx-compare-clear{background:rgba(255,255,255,.14);color:#fff}',
      '.rx-modal{position:fixed;inset:0;z-index:9999;display:none;align-items:center;justify-content:center;padding:18px}',
      '.rx-modal.is-open{display:flex}',
      '.rx-modal-card{position:relative;background:#fff;border-radius:18px;max-width:920px;width:100%;max-height:86vh;overflow:auto;padding:22px}',
      '.rx-modal-close{position:absolute;top:12px;left:12px;border:0;background:#f1ede4;border-radius:50%;width:32px;height:32px;cursor:pointer;font-size:16px}',
      'html[dir=ltr] .rx-modal-close{left:auto;right:12px}',
      '.rx-table{width:100%;border-collapse:collapse;font-size:13px}',
      '.rx-table th,.rx-table td{padding:10px 8px;border-bottom:1px solid #ece7dd;text-align:start;vertical-align:top}',
      '.rx-table th{font-size:12px;color:#77736c;font-weight:600}',
      '.rx-table img{width:70px;height:86px;object-fit:cover;border-radius:10px}',
      '.rx-rail{margin:34px auto;max-width:1200px;padding:0 16px}',
      '.rx-rail h2{font-size:20px;margin:0 0 14px}',
      '.rx-rail-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:16px}',
      '.rx-rail-card{background:#fff;border:1px solid #e9e4da;border-radius:14px;overflow:hidden;text-decoration:none;color:inherit;display:block}',
      '.rx-rail-card img{width:100%;height:190px;object-fit:cover;display:block;background:#f1ede4}',
      '.rx-rail-card span{display:block;padding:10px 12px;font-size:13px;font-weight:600}',
      '.rx-rail-card small{display:block;padding:0 12px 12px;color:#77736c;font-size:12px}',
      '.rx-ship{margin:0 0 12px;padding:10px 12px;border-radius:12px;background:#fff6e8;border:1px solid #f2ddb6;font-size:12.5px;color:#7a5514}',
      '.rx-ship b{color:#5d3f0c}',
      '.rx-alert{margin-top:14px;padding:14px;border:1px dashed #d9d2c4;border-radius:14px;background:#fff}',
      '.rx-alert p{margin:0 0 10px;font-size:13px;color:#55504a}',
      '.rx-alert-row{display:flex;gap:8px;flex-wrap:wrap}',
      '.rx-alert input{flex:1;min-width:180px;padding:10px 12px;border:1px solid #e9e4da;border-radius:10px;font-size:13px}',
      '.rx-alert button{padding:10px 16px;border-radius:10px;border:0;background:#171717;color:#fff;font-size:13px;cursor:pointer}',
      '.rx-hide{display:none!important}',
      '@media(max-width:640px){.rx-tools{padding:12px}.rx-tools select,.rx-tools input{min-width:0;width:100%}.rx-tools-group{width:100%}.rx-rail-card img{height:150px}}'
    ].join('\n');
    var style = document.createElement('style');
    style.id = 'rovy-extras-styles';
    style.textContent = css;
    document.head.appendChild(style);
  }

  /* ---------- product snapshots for panels/rails ---------- */
  function snapshot(p) {
    return {
      id: Number(p.id),
      name: p.name || '',
      name_en: p.name_en || '',
      price: num(p.price),
      compare_at_price: p.compare_at_price == null ? null : num(p.compare_at_price),
      image_url: p.image_url || '',
      category: p.category || '',
      stock: num(p.stock)
    };
  }
  function nameOf(p) { return (lang() === 'en' && p.name_en) ? p.name_en : (p.name || ''); }
  function imgOf(p) { return p.image_url || 'https://via.placeholder.com/300x380?text=ROVY'; }

  /* ---------- wishlist ---------- */
  function isWished(id) { return ids(LS.wishlist).indexOf(Number(id)) > -1; }
  function toggleWish(id, data) {
    var list = read(LS.wishlist).map(function (x) { return typeof x === 'object' ? x : { id: Number(x) }; });
    var idx = list.findIndex(function (x) { return Number(x.id) === Number(id); });
    if (idx > -1) list.splice(idx, 1);
    else list.unshift(data ? snapshot(data) : { id: Number(id) });
    write(LS.wishlist, list);
    pushWishChange(id, idx === -1);
    return idx === -1;
  }

  /* ---------- compare ---------- */
  function inCompare(id) { return ids(LS.compare).indexOf(Number(id)) > -1; }
  function toggleCompare(id, data) {
    var list = read(LS.compare).map(function (x) { return typeof x === 'object' ? x : { id: Number(x) }; });
    var idx = list.findIndex(function (x) { return Number(x.id) === Number(id); });
    if (idx > -1) { list.splice(idx, 1); write(LS.compare, list); return false; }
    if (list.length >= MAX_COMPARE) { toast(t('يمكنك مقارنة ' + MAX_COMPARE + ' منتجات كحد أقصى', 'You can compare up to ' + MAX_COMPARE + ' products')); return null; }
    list.push(data ? snapshot(data) : { id: Number(id) });
    write(LS.compare, list);
    return true;
  }

  /* ---------- recently viewed ---------- */
  function pushRecent(p) {
    var list = read(LS.recent).map(function (x) { return typeof x === 'object' ? x : { id: Number(x) }; });
    list = list.filter(function (x) { return Number(x.id) !== Number(p.id); });
    list.unshift(snapshot(p));
    write(LS.recent, list.slice(0, MAX_RECENT));
  }

  function toast(msg) {
    try {
      if (typeof showToast === 'function') { showToast(msg, 'success', 'ROVY'); return; }
    } catch (e) {}
    var box = document.getElementById('rx-toast');
    if (!box) {
      box = document.createElement('div');
      box.id = 'rx-toast';
      box.style.cssText = 'position:fixed;left:50%;transform:translateX(-50%);bottom:80px;background:#171717;color:#fff;padding:12px 18px;border-radius:12px;font-size:13px;z-index:10000;box-shadow:0 10px 30px rgba(0,0,0,.25)';
      document.body.appendChild(box);
    }
    box.textContent = msg;
    box.style.opacity = '1';
    clearTimeout(box._t);
    box._t = setTimeout(function () { box.style.opacity = '0'; }, 2600);
  }

  /* ---------- add to cart (uses page's own function when available) ---------- */
  function addById(id) {
    try { if (typeof addToCart === 'function') { addToCart(Number(id)); return true; } } catch (e) {}
    try {
      var raw = JSON.parse(localStorage.getItem('rovyCart') || '[]');
      var list = Array.isArray(raw) ? raw : [];
      var existing = list.find(function (x) { return Number(x.id) === Number(id); });
      if (existing) existing.quantity = Number(existing.quantity || 1) + 1;
      else list.push({ id: Number(id), quantity: 1 });
      localStorage.setItem('rovyCart', JSON.stringify(list));
      if (typeof updateCart === 'function') updateCart();
      else window.location.reload();
      return true;
    } catch (e) { return false; }
  }

  /* ---------- card decoration ---------- */
  function decorateCards(root) {
    var cards = (root || document).querySelectorAll('.rovy-product-card');
    Array.prototype.forEach.call(cards, function (card) {
      if (card.dataset.rxReady === '1') return;
      var link = card.querySelector('a[href*="product.html?id="], a[href*="/product?id="]');
      if (!link) return;
      var m = /id=(\d+)/.exec(link.getAttribute('href') || '');
      if (!m) return;
      var id = Number(m[1]);
      card.dataset.rxReady = '1';
      card.dataset.rxId = String(id);

      var actions = document.createElement('div');
      actions.className = 'rx-card-actions';
      var wish = document.createElement('button');
      wish.type = 'button';
      wish.className = 'rx-icon-btn' + (isWished(id) ? ' is-on' : '');
      wish.setAttribute('aria-label', t('أضف إلى المفضلة', 'Add to wishlist'));
      wish.innerHTML = '<i class="fa' + (isWished(id) ? 's' : 'r') + ' fa-heart" aria-hidden="true"></i>';
      wish.addEventListener('click', function (ev) {
        ev.preventDefault(); ev.stopPropagation();
        var on = toggleWish(id);
        wish.classList.toggle('is-on', on);
        wish.innerHTML = '<i class="fa' + (on ? 's' : 'r') + ' fa-heart" aria-hidden="true"></i>';
        toast(on ? t('تمت الإضافة إلى المفضلة', 'Added to wishlist') : t('تم الحذف من المفضلة', 'Removed from wishlist'));
        renderWishPanel();
      });
      var cmp = document.createElement('button');
      cmp.type = 'button';
      cmp.className = 'rx-icon-btn' + (inCompare(id) ? ' is-on' : '');
      cmp.setAttribute('aria-label', t('أضف إلى المقارنة', 'Add to compare'));
      cmp.innerHTML = '<i class="fas fa-code-compare" aria-hidden="true"></i>';
      cmp.addEventListener('click', function (ev) {
        ev.preventDefault(); ev.stopPropagation();
        var on = toggleCompare(id);
        if (on === null) return;
        cmp.classList.toggle('is-on', on);
        updateCompareBar();
        toast(on ? t('تمت الإضافة إلى المقارنة', 'Added to compare') : t('تم الحذف من المقارنة', 'Removed from compare'));
      });
      actions.appendChild(wish);
      actions.appendChild(cmp);
      card.appendChild(actions);

      var stock = card.querySelector('.rovy-card-stock');
      if (!stock) {
        var id2 = id;
        var cached = productCache[id2];
        var paintStock = function (p) {
          if (!p) return;
          var s = num(p.stock);
          if (s > 0 && s <= 5 && !card.querySelector('.rx-stock-badge')) {
            var badge = document.createElement('span');
            badge.className = 'rx-stock-badge';
            badge.textContent = t('باقي ' + s + ' فقط', 'Only ' + s + ' left');
            card.appendChild(badge);
          }
        };
        if (cached) paintStock(cached);
        else fetchProductsByIds([id2]).then(function (rows) { if (rows && rows[0]) paintStock(rows[0]); });
      }
    });
  }

  /* ---------- wishlist panel ---------- */
  function ensureWishPanel() {
    if (document.getElementById('rx-wish-panel')) return;
    var panel = document.createElement('div');
    panel.className = 'rx-panel';
    panel.id = 'rx-wish-panel';
    panel.innerHTML = [
      '<div class="rx-panel-overlay" data-rx-close="1"></div>',
      '<aside class="rx-panel-card" role="dialog" aria-modal="true" aria-label="' + esc(t('المفضلة', 'Wishlist')) + '">',
      '  <div class="rx-panel-head"><h3>' + esc(t('المفضلة', 'Wishlist')) + '</h3><button class="rx-mini" data-rx-close="1">' + esc(t('إغلاق', 'Close')) + '</button></div>',
      '  <div class="rx-panel-body" id="rx-wish-body"></div>',
      '</aside>'
    ].join('');
    document.body.appendChild(panel);
    panel.addEventListener('click', function (ev) {
      if (ev.target.getAttribute('data-rx-close')) panel.classList.remove('is-open');
    });
  }
  function renderWishPanel() {
    ensureWishPanel();
    var body = document.getElementById('rx-wish-body');
    if (!body) return;
    var list = read(LS.wishlist).map(function (x) { return typeof x === 'object' ? x : { id: Number(x) }; });
    var syncNote = session()
      ? '<p class="rx-sync-note"><i class="fas fa-cloud-arrow-down" aria-hidden="true"></i> ' + esc(t('محفوظة في حسابك ومتزامنة على كل أجهزتك', 'Saved to your account and synced across your devices')) + '</p>'
      : '<p class="rx-sync-note"><i class="fas fa-user" aria-hidden="true"></i> ' + esc(t('سجل الدخول عشان مفضلتك تتحفظ في حسابك وتشتغل على أي جهاز', 'Sign in so your wishlist is saved to your account on any device')) + '</p>';
    if (!list.length) {
      body.innerHTML = syncNote + '<p class="rx-empty">' + esc(t('قائمة المفضلة فاضية. اضغط القلب على أي منتج لحفظه هنا.', 'Your wishlist is empty. Tap the heart on any product to save it here.')) + '</p>';
      return;
    }
    body.innerHTML = syncNote + list.map(function (p) {
      return [
        '<div class="rx-item">',
        '<img src="' + esc(imgOf(p)) + '" alt="' + esc(nameOf(p)) + '" loading="lazy">',
        '<div class="rx-item-main">',
        '<p class="rx-item-title">' + esc(nameOf(p)) + '</p>',
        '<p class="rx-item-price">' + esc(money(p.price)) + '</p>',
        '<div class="rx-item-actions">',
        '<button class="rx-mini" data-rx-add="' + Number(p.id) + '">' + esc(t('أضف للسلة', 'Add to cart')) + '</button>',
        '<a class="rx-mini" style="text-decoration:none;color:inherit" href="/product?id=' + Number(p.id) + '">' + esc(t('التفاصيل', 'Details')) + '</a>',
        '<button class="rx-mini" data-rx-remove="' + Number(p.id) + '">' + esc(t('حذف', 'Remove')) + '</button>',
        '</div></div></div>'
      ].join('');
    }).join('');
  }
  document.addEventListener('click', function (ev) {
    var add = ev.target.closest('[data-rx-add]');
    if (add) { addById(add.getAttribute('data-rx-add')); return; }
    var rem = ev.target.closest('[data-rx-remove]');
    if (rem) { toggleWish(rem.getAttribute('data-rx-remove')); renderWishPanel(); return; }
  });

  function mountWishButton() {
    var header = document.querySelector('.header-icons');
    if (!header || document.getElementById('rx-wish-btn')) return;
    var btn = document.createElement('button');
    btn.id = 'rx-wish-btn';
    btn.className = 'icon-btn';
    btn.setAttribute('aria-label', t('المفضلة', 'Wishlist'));
    btn.style.position = 'relative';
    btn.innerHTML = '<i class="fas fa-heart"></i><span class="cart-count" id="rx-wish-count">0</span>';
    btn.addEventListener('click', function () {
      ensureWishPanel();
      renderWishPanel();
      document.getElementById('rx-wish-panel').classList.add('is-open');
    });
    var cartBtn = Array.prototype.find.call(header.querySelectorAll('button'), function (b) {
      return b.getAttribute('onclick') && b.getAttribute('onclick').indexOf('toggleCart') > -1;
    });
    if (cartBtn) header.insertBefore(btn, cartBtn);
    else header.appendChild(btn);
    updateWishCount();
  }
  function updateWishCount() {
    var el = document.getElementById('rx-wish-count');
    if (!el) return;
    var n = ids(LS.wishlist).length;
    el.textContent = String(n);
    el.style.display = n ? 'flex' : 'none';
  }

  /* ---------- compare bar + modal ---------- */
  function updateCompareBar() {
    var bar = document.getElementById('rx-compare-bar');
    if (!bar) return;
    var n = ids(LS.compare).length;
    bar.classList.toggle('is-on', n > 0);
    var label = bar.querySelector('[data-rx-compare-label]');
    if (label) label.textContent = t('مقارنة (' + n + ')', 'Compare (' + n + ')');
  }
  function ensureCompareBar() {
    if (document.getElementById('rx-compare-bar')) return;
    var bar = document.createElement('div');
    bar.id = 'rx-compare-bar';
    bar.className = 'rx-compare-bar';
    bar.innerHTML = '<span data-rx-compare-label></span><button class="rx-compare-go" type="button">' + esc(t('اعرض المقارنة', 'Show compare')) + '</button><button class="rx-compare-clear" type="button">' + esc(t('مسح', 'Clear')) + '</button>';
    document.body.appendChild(bar);
    bar.querySelector('.rx-compare-go').addEventListener('click', openCompare);
    bar.querySelector('.rx-compare-clear').addEventListener('click', function () { write(LS.compare, []); updateCompareBar(); refreshCardStates(); });
  }
  function refreshCardStates() {
    Array.prototype.forEach.call(document.querySelectorAll('.rovy-product-card[data-rx-id]'), function (card) {
      var id = Number(card.dataset.rxId);
      var btns = card.querySelectorAll('.rx-icon-btn');
      if (btns[0]) { var w = isWished(id); btns[0].classList.toggle('is-on', w); btns[0].innerHTML = '<i class="fa' + (w ? 's' : 'r') + ' fa-heart" aria-hidden="true"></i>'; }
      if (btns[1]) btns[1].classList.toggle('is-on', inCompare(id));
    });
    updateWishCount();
    updateCompareBar();
  }
  function openCompare() {
    var list = read(LS.compare).map(function (x) { return typeof x === 'object' ? x : { id: Number(x) }; });
    if (!list.length) { toast(t('مفيش منتجات في المقارنة', 'Nothing to compare yet')); return; }
    var modal = document.getElementById('rx-compare-modal');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'rx-compare-modal';
      modal.className = 'rx-modal';
      modal.innerHTML = '<div class="rx-modal-card" role="dialog" aria-modal="true"><button class="rx-modal-close" type="button" aria-label="' + esc(t('إغلاق', 'Close')) + '">✕</button><div id="rx-compare-body"></div></div>';
      document.body.appendChild(modal);
      modal.addEventListener('click', function (ev) {
        if (ev.target === modal || ev.target.classList.contains('rx-modal-close')) modal.classList.remove('is-open');
      });
    }
    var body = document.getElementById('rx-compare-body');
    body.innerHTML = '<p class="rx-empty">' + esc(t('جاري التحميل...', 'Loading...')) + '</p>';
    modal.classList.add('is-open');
    var snapshotList = list.slice();
    fetchProductsByIds(snapshotList.map(function (x) { return Number(x.id); })).then(function (rows) {
      var merged = snapshotList.map(function (s) {
        var live = rows.find(function (r) { return Number(r.id) === Number(s.id); });
        return live ? snapshot(live) : s;
      });
      var head = merged.map(function (p) {
        return '<th><img src="' + esc(imgOf(p)) + '" alt="' + esc(nameOf(p)) + '"><div style="margin-top:8px;font-weight:700;color:#171717">' + esc(nameOf(p)) + '</div></th>';
      }).join('');
      var row = function (label, fn) {
        return '<tr><th>' + esc(label) + '</th>' + merged.map(function (p) { return '<td>' + fn(p) + '</td>'; }).join('') + '</tr>';
      };
      var html = [
        '<table class="rx-table"><thead><tr><th></th>', head, '</tr></thead><tbody>',
        row(t('السعر', 'Price'), function (p) { return esc(money(p.price)); }),
        row(t('قبل الخصم', 'Was'), function (p) { return p.compare_at_price ? '<s>' + esc(money(p.compare_at_price)) + '</s>' : '—'; }),
        row(t('القسم', 'Category'), function (p) { return esc(p.category || '—'); }),
        row(t('المخزون', 'Stock'), function (p) { return p.stock > 0 ? esc(t('متوفر', 'In stock')) : esc(t('نفد', 'Sold out')); }),
        row('', function (p) { return '<button class="rx-mini" data-rx-add="' + Number(p.id) + '">' + esc(t('أضف للسلة', 'Add to cart')) + '</button>'; }),
        '</tbody></table>'
      ].join('');
      body.innerHTML = html;
    });
  }

  /* ---------- filters / sort (index page) ---------- */
  function ensureShopTools() {
    var anchor = document.getElementById('newArrivals');
    if (!anchor || document.getElementById('rx-shop-tools')) return;
    var tools = document.createElement('div');
    tools.id = 'rx-shop-tools';
    tools.className = 'rx-tools';
    tools.innerHTML = [
      '<div class="rx-tools-group">',
      '<label for="rx-sort">' + esc(t('ترتيب', 'Sort')) + '</label>',
      '<select id="rx-sort">',
      '<option value="new">' + esc(t('الأحدث', 'Newest')) + '</option>',
      '<option value="price-asc">' + esc(t('السعر: الأقل أولاً', 'Price: low to high')) + '</option>',
      '<option value="price-desc">' + esc(t('السعر: الأعلى أولاً', 'Price: high to low')) + '</option>',
      '<option value="discount">' + esc(t('أعلى خصم', 'Biggest discount')) + '</option>',
      '</select>',
      '<label for="rx-min">' + esc(t('من', 'Min')) + '</label>',
      '<input id="rx-min" type="number" min="0" inputmode="numeric" placeholder="0">',
      '<label for="rx-max">' + esc(t('إلى', 'Max')) + '</label>',
      '<input id="rx-max" type="number" min="0" inputmode="numeric" placeholder="—">',
      '<label style="display:flex;gap:6px;align-items:center"><input id="rx-stock-only" type="checkbox" style="width:auto;min-width:0"> ' + esc(t('المتوفر فقط', 'In stock only')) + '</label>',
      '</div>',
      '<div class="rx-tools-group">',
      '<button class="rx-btn rx-btn-primary" id="rx-apply" type="button">' + esc(t('اعرض النتائج', 'Show results')) + '</button>',
      '<button class="rx-btn" id="rx-reset" type="button">' + esc(t('إلغاء', 'Reset')) + '</button>',
      '</div>'
    ].join('');
    anchor.parentNode.insertBefore(tools, anchor);
    document.getElementById('rx-apply').addEventListener('click', function () { renderShop(true); });
    document.getElementById('rx-reset').addEventListener('click', function () {
      var s = document.getElementById('rx-sort'); if (s) s.value = 'new';
      var mn = document.getElementById('rx-min'); if (mn) mn.value = '';
      var mx = document.getElementById('rx-max'); if (mx) mx.value = '';
      var so = document.getElementById('rx-stock-only'); if (so) so.checked = false;
      var sec = document.getElementById('rx-shop-section'); if (sec) sec.remove();
      var na = document.getElementById('newArrivals'); if (na) na.classList.remove('rx-hide');
      var bs = document.getElementById('bestSellers'); if (bs) bs.classList.remove('rx-hide');
      var ed = document.querySelector('.rovy-edit-section'); if (ed) ed.classList.remove('rx-hide');
    });
  }
  function allProductsSafe() {
    try { if (typeof allProducts !== 'undefined' && Array.isArray(allProducts)) return allProducts; } catch (e) {}
    return [];
  }
  function renderShop(scroll) {
    var products = allProductsSafe();
    if (!products.length) { toast(t('المنتجات لسه بتتحمل، جرب تاني بعد لحظة', 'Products are still loading, try again in a moment')); return; }
    var sort = (document.getElementById('rx-sort') || {}).value || 'new';
    var min = num((document.getElementById('rx-min') || {}).value) || 0;
    var maxRaw = (document.getElementById('rx-max') || {}).value;
    var max = maxRaw === '' || maxRaw == null ? Infinity : num(maxRaw);
    var stockOnly = !!(document.getElementById('rx-stock-only') || {}).checked;
    var list = products.filter(function (p) {
      var price = num(p.price);
      if (price < min) return false;
      if (max !== Infinity && price > max) return false;
      if (stockOnly && num(p.stock) <= 0) return false;
      return true;
    });
    var discount = function (p) {
      var c = num(p.compare_at_price), pr = num(p.price);
      return c > pr && c > 0 ? (c - pr) / c : 0;
    };
    if (sort === 'price-asc') list.sort(function (a, b) { return num(a.price) - num(b.price); });
    else if (sort === 'price-desc') list.sort(function (a, b) { return num(b.price) - num(a.price); });
    else if (sort === 'discount') list.sort(function (a, b) { return discount(b) - discount(a); });
    else list.sort(function (a, b) { return Number(b.id) - Number(a.id); });

    var section = document.getElementById('rx-shop-section');
    if (!section) {
      section = document.createElement('section');
      section.id = 'rx-shop-section';
      section.style.cssText = 'max-width:1200px;margin:26px auto;padding:0 16px';
      var na = document.getElementById('newArrivals');
      na.parentNode.insertBefore(section, na.nextSibling);
      var bs = document.getElementById('bestSellers'); if (bs) bs.classList.add('rx-hide');
      var ed = document.querySelector('.rovy-edit-section'); if (ed) ed.classList.add('rx-hide');
    }
    var card = (typeof createProductCard === 'function') ? createProductCard : null;
    var html = '<h2 class="section-title">' + esc(t('النتائج (' + list.length + ')', 'Results (' + list.length + ')')) + '</h2>';
    html += '<div class="products-grid">' + (list.length
      ? list.map(function (p) {
          if (card) { try { return card(p); } catch (e) {} }
          return '<a class="rx-rail-card" href="/product?id=' + Number(p.id) + '"><img src="' + esc(imgOf(p)) + '" alt="' + esc(nameOf(p)) + '"><span>' + esc(nameOf(p)) + '</span><small>' + esc(money(p.price)) + '</small></a>';
        }).join('')
      : '<p style="grid-column:1/-1;text-align:center;color:#777;padding:24px">' + esc(t('مفيش منتجات مطابقة للفلاتر دي', 'No products match these filters')) + '</p>') + '</div>';
    section.innerHTML = html;
    decorateCards(section);
    if (scroll !== false) section.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  /* ---------- rails: recently viewed + complementary ---------- */
  function railHtml(title, list) {
    return '<h2>' + esc(title) + '</h2><div class="rx-rail-grid">' + list.map(function (p) {
      return '<a class="rx-rail-card" href="/product?id=' + Number(p.id) + '"><img src="' + esc(imgOf(p)) + '" alt="' + esc(nameOf(p)) + '" loading="lazy"><span>' + esc(nameOf(p)) + '</span><small>' + esc(money(p.price)) + '</small></a>';
    }).join('') + '</div>';
  }
  function mountRecentRail() {
    if (document.getElementById('rx-recent-rail')) return;
    var list = read(LS.recent).map(function (x) { return typeof x === 'object' ? x : { id: Number(x) }; });
    var onProduct = /product\.html$/.test(location.pathname);
    var currentId = null;
    if (onProduct) { var m = /[?&]id=(\d+)/.exec(location.search); if (m) currentId = Number(m[1]); }
    list = list.filter(function (p) { return Number(p.id) !== currentId; }).slice(0, MAX_RECENT);
    if (!list.length) return;
    fetchProductsByIds(list.map(function (p) { return Number(p.id); })).then(function (rows) {
      var merged = list.map(function (s) {
        var live = rows.find(function (r) { return Number(r.id) === Number(s.id); });
        return live ? snapshot(live) : s;
      }).filter(function (p) { return p && p.id; });
      if (!merged.length) return;
      var rail = document.createElement('section');
      rail.id = 'rx-recent-rail';
      rail.className = 'rx-rail';
      rail.innerHTML = railHtml(t('شوهد مؤخراً', 'Recently viewed'), merged);
      var anchor = document.getElementById('relatedSection') || document.querySelector('footer');
      if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(rail, anchor);
      else document.body.appendChild(rail);
    });
  }
  function mountComplementary(current, variants) {
    if (!current || document.getElementById('rx-complement-rail')) return;
    var price = num(current.price);
    rest('/rest/v1/products?select=id,name,name_en,price,compare_at_price,image_url,category,stock&is_active=eq.true&id=neq.' + Number(current.id) + '&limit=24')
      .then(function (r) { return r.ok ? r.json() : []; })
      .then(function (rows) {
        var pool = (rows || []).filter(function (p) { return num(p.stock) > 0; });
        if (!pool.length) return;
        var other = pool.filter(function (p) { return p.category !== current.category; });
        var base = other.length ? other : pool;
        base.sort(function (a, b) { return Math.abs(num(a.price) - price) - Math.abs(num(b.price) - price); });
        var picks = base.slice(0, 4);
        var rail = document.createElement('section');
        rail.id = 'rx-complement-rail';
        rail.className = 'rx-rail';
        rail.innerHTML = railHtml(t('كمّل الإطلالة', 'Complete the look'), picks.map(snapshot));
        var anchor = document.getElementById('relatedSection') || document.querySelector('footer');
        if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(rail, anchor);
        else document.body.appendChild(rail);
      })
      .catch(function () {});
  }

  /* ---------- product page extras: wishlist/compare buttons, stock, back-in-stock ---------- */
  function mountProductExtras() {
    var m = /[?&]id=(\d+)/.exec(location.search);
    if (!m) return;
    var id = Number(m[1]);
    var tries = 0;
    var timer = setInterval(function () {
      tries++;
      var cur = null;
      try { if (typeof currentProduct !== 'undefined' && currentProduct) cur = currentProduct; } catch (e) {}
      if (!cur && tries === 8) { rest('/rest/v1/products?id=eq.' + id + '&select=*').then(function (r) { return r.json(); }).then(function (rows) { window.__rxProd = rows && rows[0]; }).catch(function () {}); } if (!cur && window.__rxProd) cur = window.__rxProd; if (!cur && tries < 40) return;
      if (tries >= 40) clearInterval(timer);
      if (!cur) return;
      if (!window.__rxOnce) pushRecent(cur);
      if (!window.__rxOnce) mountComplementary(cur);
      if (!window.__rxOnce) { mountRecentRail(); window.__rxOnce = 1; }

      var host = document.getElementById('addToCartBtn');
      if (host && !document.getElementById('rx-product-actions')) {
        var wrap = document.createElement('div');
        wrap.id = 'rx-product-actions';
        wrap.style.cssText = 'display:flex;gap:10px;margin:12px 0 0;flex-wrap:wrap';
        var wishBtn = document.createElement('button');
        wishBtn.type = 'button';
        wishBtn.className = 'rx-btn';
        var paintWish = function () {
          var on = isWished(id);
          wishBtn.innerHTML = '<i class="fa' + (on ? 's' : 'r') + ' fa-heart" aria-hidden="true"></i> ' + esc(on ? t('في المفضلة', 'In wishlist') : t('أضف للمفضلة', 'Add to wishlist'));
          wishBtn.style.borderColor = on ? 'var(--rovy-gold,#c49a52)' : '';
        };
        paintWish();
        wishBtn.addEventListener('click', function () { toggleWish(id, cur); paintWish(); renderWishPanel(); updateWishCount(); toast(t('تم تحديث المفضلة', 'Wishlist updated')); });
        var cmpBtn = document.createElement('button');
        cmpBtn.type = 'button';
        cmpBtn.className = 'rx-btn';
        var paintCmp = function () {
          var on = inCompare(id);
          cmpBtn.innerHTML = '<i class="fas fa-code-compare" aria-hidden="true"></i> ' + esc(on ? t('في المقارنة', 'In compare') : t('أضف للمقارنة', 'Add to compare'));
          cmpBtn.style.borderColor = on ? 'var(--rovy-gold,#c49a52)' : '';
        };
        paintCmp();
        cmpBtn.addEventListener('click', function () { var on = toggleCompare(id, cur); if (on === null) return; paintCmp(); updateCompareBar(); });
        wrap.appendChild(wishBtn);
        wrap.appendChild(cmpBtn);
        host.parentNode.insertBefore(wrap, host.nextSibling);
      }

      mountProductMeta(cur);

      var stock = num(cur.stock);
      if (stock > 0 && stock <= 5) {
        var note = document.getElementById('stockNotice');
        if (note) {
          var badge = document.createElement('p');
          badge.className = 'rx-ship';
          badge.style.margin = '10px 0 0';
          badge.textContent = t('باقي ' + stock + ' قطع فقط في المخزون', 'Only ' + stock + ' left in stock');
          note.parentNode.insertBefore(badge, note.nextSibling);
        }
      }
      if (stock <= 0) mountBackInStock(cur);
    }, 250);
  }

  function mountProductMeta(cur) {
    if (document.getElementById('rx-delivery-eta')) return;
    var anchor = document.getElementById('rx-product-actions') || document.getElementById('addToCartBtn');
    if (!anchor || !anchor.parentNode) return;
    var eta = document.createElement('p');
    eta.id = 'rx-delivery-eta';
    eta.className = 'rx-ship';
    eta.style.margin = '10px 0 0';
    eta.innerHTML = '<i class="fas fa-truck" aria-hidden="true"></i> ' + esc(t('التسليم المتوقع: من 2 إلى 5 أيام عمل داخل القاهرة والجيزة، ومن 3 إلى 7 أيام عمل للمحافظات الأخرى', 'Estimated delivery: 2-5 business days in Cairo & Giza, 3-7 business days in other governorates'));
    anchor.parentNode.insertBefore(eta, anchor.nextSibling);
    var sg = document.createElement('a');
    sg.id = 'rx-size-guide-link';
    sg.className = 'rx-size-guide-link';
    sg.href = 'size-guide.html';
    sg.innerHTML = '<i class="fas fa-ruler-combined" aria-hidden="true"></i> ' + esc(t('دليل المقاسات', 'Size guide'));
    eta.parentNode.insertBefore(sg, eta.nextSibling);
    var url = location.origin + location.pathname + '?id=' + Number(cur.id);
    var name = nameOf(cur);
    var row = document.createElement('div');
    row.className = 'rx-share-row';
    row.innerHTML = [
      '<a class="rx-btn" target="_blank" rel="noopener" href="https://wa.me/?text=' + encodeURIComponent(name + ' | ROVY STORE ' + url) + '"><i class="fab fa-whatsapp" aria-hidden="true"></i> ' + esc(t('شارك على واتساب', 'Share on WhatsApp')) + '</a>',
      '<button type="button" class="rx-btn" id="rx-share-copy"><i class="fas fa-link" aria-hidden="true"></i> ' + esc(t('انسخ اللينك', 'Copy link')) + '</button>'
    ].join('');
    sg.parentNode.insertBefore(row, sg.nextSibling);
    var copyBtn = document.getElementById('rx-share-copy');
    copyBtn.addEventListener('click', function () {
      var done = function () { copyBtn.innerHTML = '<i class="fas fa-check" aria-hidden="true"></i> ' + esc(t('اتنسخ', 'Copied')); setTimeout(function () { copyBtn.innerHTML = '<i class="fas fa-link" aria-hidden="true"></i> ' + esc(t('انسخ اللينك', 'Copy link')); }, 1800); };
      if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(url).then(done, done); }
      else { var ta = document.createElement('textarea'); ta.value = url; document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); } catch (e) {} ta.remove(); done(); }
    });
    try {
      var setOg = function (prop, val) { var m = document.querySelector('meta[property="' + prop + '"]'); if (m && val) m.content = val; };
      setOg('og:title', name + ' | ROVY STORE');
      setOg('og:description', t('شوف ' + name + ' من ROVY STORE مع الدفع عند الاستلام.', 'See ' + name + ' at ROVY STORE with cash on delivery.'));
      if (cur.image_url) setOg('og:image', cur.image_url);
      document.title = name + ' | ROVY STORE';
      var ld = {
        '@context': 'https://schema.org',
        '@type': 'Product',
        name: name,
        brand: { '@type': 'Brand', name: 'ROVY STORE' },
        offers: {
          '@type': 'Offer',
          url: url,
          priceCurrency: 'EGP',
          price: num(cur.price),
          availability: num(cur.stock) > 0 ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock'
        }
      };
      if (cur.image_url) ld.image = [cur.image_url];
      try { var rs = window.rovyReviewStats; if (rs && rs.reviewCount > 0 && rs.ratingValue > 0) { ld.aggregateRating = { '@type': 'AggregateRating', ratingValue: rs.ratingValue, reviewCount: rs.reviewCount, bestRating: 5, worstRating: 1 }; } } catch (e) {}
      if (/تجريبي|\btest\b|\bdemo\b/i.test(String(cur.name || '') + ' ' + String(cur.name_en || ''))) return;
      if (!document.getElementById('rovy-product-jsonld')) {
      var s1 = document.createElement('script');
      s1.type = 'application/ld+json';
      s1.id = 'rx-jsonld-product';
      s1.textContent = JSON.stringify(ld);
      document.head.appendChild(s1);
      }
      var crumbs = { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [
        { '@type': 'ListItem', position: 1, name: t('الرئيسية', 'Home'), item: location.origin + '/' },
        { '@type': 'ListItem', position: 2, name: name, item: url }
      ] };
      var s2 = document.createElement('script');
      s2.type = 'application/ld+json';
      s2.id = 'rx-jsonld-breadcrumb';
      s2.textContent = JSON.stringify(crumbs);
      document.head.appendChild(s2);
    } catch (e) {}
  }

  function mountBackInStock(product) {
    if (document.getElementById('rx-back-in-stock')) return;
    var host = document.getElementById('productContainer');
    if (!host) return;
    var box = document.createElement('div');
    box.id = 'rx-back-in-stock';
    box.className = 'rx-alert';
    box.innerHTML = [
      '<p>' + esc(t('المنتج ده نافد حالياً. سيب إيميلك ونبلغك أول ما يرجع.', 'This item is sold out. Leave your email and we will tell you when it is back.')) + '</p>',
      '<div class="rx-alert-row">',
      '<input type="email" id="rx-bis-email" placeholder="' + esc(t('بريدك الإلكتروني', 'Your email')) + '" autocomplete="email">',
      '<button type="button" id="rx-bis-send">' + esc(t('بلغني', 'Notify me')) + '</button>',
      '</div>',
      '<label class="rx-bis-consent"><input type="checkbox" id="rx-bis-consent"> <span>' + esc(t('أوافق على استقبال إيميل من ROVY STORE أول ما المنتج يرجع، ورسائل عروض مرتبطة بيه. شوف ', 'I agree to get an email from ROVY STORE when this item is back, plus related offer emails. See the ')) + '<a href="privacy.html" style="color:inherit;text-decoration:underline">' + esc(t('سياسة الخصوصية', 'privacy policy')) + '</a>.</span></label>',
      '<p id="rx-bis-msg" style="margin:8px 0 0;font-size:12px"></p>'
    ].join('');
    host.appendChild(box);
    var bisSess = session();
    if (bisSess && bisSess.email) { var bisInput0 = document.getElementById('rx-bis-email'); if (bisInput0 && !bisInput0.value) bisInput0.value = bisSess.email; }
    document.getElementById('rx-bis-send').addEventListener('click', function () {
      var input = document.getElementById('rx-bis-email');
      var msg = document.getElementById('rx-bis-msg');
      var email = (input.value || '').trim().toLowerCase();
      if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(email)) {
        msg.style.color = '#b3261e';
        msg.textContent = t('اكتب بريد صحيح', 'Enter a valid email');
        return;
      }
      var consentBox = document.getElementById('rx-bis-consent');
      if (consentBox && !consentBox.checked) {
        msg.style.color = '#b3261e';
        msg.textContent = t('لازم توافق على استقبال الإيميل الأول', 'Please agree to receive the email first');
        return;
      }
      var btn = document.getElementById('rx-bis-send');
      btn.disabled = true;
      rest('/rest/v1/stock_alerts', {
        method: 'POST',
        body: [{ product_id: Number(product.id), email: email, source: 'product_page', consent_marketing: true }]
      }).then(function (r) {
        btn.disabled = false;
        if (r.ok || r.status === 409) {
          msg.style.color = '#2e7d32';
          msg.textContent = t('تم التسجيل. هنبلغك أول ما المنتج يرجع.', 'Saved. We will email you when it is back.');
          input.value = '';
        } else {
          msg.style.color = '#b3261e';
          msg.textContent = t('مقدرناش نسجل الطلب، جرب تاني أو كلمنا على واتساب.', 'Could not save it. Please try again or message us on WhatsApp.');
        }
      }).catch(function () {
        btn.disabled = false;
        msg.style.color = '#b3261e';
        msg.textContent = t('مقدرناش نسجل الطلب، جرب تاني.', 'Could not save it, please try again.');
      });
    });
  }

  /* ---------- free shipping progress in cart ---------- */
  var shipPromo = null;
  var catPromos = [];
  function loadShippingPromo() {
    rest('/rest/v1/rpc/public_list_active_promotions', { method: 'POST', body: {} })
      .then(function (r) { return r.ok ? r.json() : []; })
      .then(function (rows) {
        var list = Array.isArray(rows) ? rows : [];
        catPromos = list.filter(function (p) { return p && p.target_category && (p.promotion_type === 'free_shipping' || p.promotion_type === 'buy_x_get_y'); });
        var freeShip = list.filter(function (p) { return p && p.promotion_type === 'free_shipping' && !p.target_category; });
        if (!freeShip.length) { if (catPromos.length) renderShipHint(); return; }
        freeShip.sort(function (a, b) { return num(b.min_order_amount) - num(a.min_order_amount); });
        shipPromo = freeShip[0];
        renderShipHint();
      })
      .catch(function () {});
  }
  function cartTotal() {
    var el = document.getElementById('totalPrice') || document.getElementById('productCartTotal');
    if (!el) return 0;
    var txt = String(el.textContent || '').replace(/[^\d.]/g, '');
    return num(txt);
  }
  var CAT_AR = { Men: 'الرجالي', Women: 'الحريمي', Sports: 'الرياضة', Kids: 'الأطفال' };
  function catLabel(c) { return t('قسم ' + (CAT_AR[c] || c), c + ' items'); }
  function cartItemsList() { try { return JSON.parse(localStorage.getItem('rovyCart') || '[]') || []; } catch (e) { return []; } }
  function qtyInCategory(list, cat) {
    var c = String(cat || '').toLowerCase();
    return list.reduce(function (s, i) {
      var ic = String(i.category || '').toLowerCase();
      return s + ((ic === c || ic.indexOf(c + '/') === 0) ? num(i.quantity || 1) : 0);
    }, 0);
  }
  function renderShipHint() {
    var cart = document.getElementById('cartItems') || document.getElementById('productCartItems');
    if (!cart || (!shipPromo && !catPromos.length)) return;
    var host = document.getElementById('rx-ship-hint');
    if (!host) {
      host = document.createElement('div');
      host.id = 'rx-ship-hint';
      host.className = 'rx-ship';
      cart.parentNode.insertBefore(host, cart);
    }
    var parts = [];
    var list = cartItemsList();
    if (shipPromo) {
      var total = cartTotal();
      var minAmount = num(shipPromo.min_order_amount);
      var minQty = num(shipPromo.min_quantity);
      var items = list.reduce(function (s, i) { return s + num(i.quantity || 1); }, 0);
      if (minAmount > 0) {
        parts.push(total >= minAmount
          ? t('مبروك، التوصيل مجاني على الطلب ده 🎉', 'You have free delivery on this order 🎉')
          : t('باقي ' + money(minAmount - total) + ' وتحصل على توصيل مجاني', 'Add ' + money(minAmount - total) + ' more for free delivery'));
      }
      if (minQty > 0) {
        parts.push(items >= minQty
          ? t('عدد القطع مؤهل للتوصيل المجاني 🎉', 'Your item count qualifies for free delivery 🎉')
          : t('أضف ' + (minQty - items) + ' قطعة إضافية وتحصل على توصيل مجاني', 'Add ' + (minQty - items) + ' more item(s) for free delivery'));
      }
    }
    if (list.length) {
      catPromos.forEach(function (p) {
        var q = qtyInCategory(list, p.target_category);
        if (!q) return;
        var label = catLabel(p.target_category);
        if (p.promotion_type === 'free_shipping') {
          var need = num(p.min_quantity) || 3;
          parts.push(q >= need
            ? t('توصيل مجاني متاح على ' + label + ' 🎉 (التأكيد في صفحة إتمام الطلب)', 'Free delivery applies to ' + label + ' 🎉 (confirmed at checkout)')
            : t('أضف ' + (need - q) + ' قطعة من ' + label + ' وتحصل على توصيل مجاني', 'Add ' + (need - q) + ' more ' + label + ' for free delivery'));
        } else {
          var buy = num(p.buy_quantity) || 2, free = num(p.free_quantity) || 1;
          if (q >= buy + free) {
            parts.push(t('عرض اشترِ ' + buy + ' واحصل على ' + free + ' مجانًا متاح على ' + label + ' 🎉 (الخصم بيظهر في صفحة إتمام الطلب)', 'Buy ' + buy + ' get ' + free + ' free applies to ' + label + ' 🎉 (discount shown at checkout)'));
          } else {
            var more = (buy + free) - q;
            parts.push(t('أضف ' + more + ' قطعة من ' + label + ' وواحدة منهم تبقى مجانًا (اشترِ ' + buy + ' واحصل على ' + free + ')', 'Add ' + more + ' more ' + label + ' and ' + free + ' is free (buy ' + buy + ' get ' + free + ')'));
          }
        }
      });
    }
    if (!parts.length) { host.style.display = 'none'; return; }
    host.style.display = '';
    host.innerHTML = parts.map(function (s) { return '<div>' + esc(s) + '</div>'; }).join('');
  }

  /* ---------- boot ---------- */
  function boot() {
    injectStyles();
    syncWishlistFromAccount();
    var page = location.pathname.split('/').pop() || 'index.html'; if (page && page.indexOf('.') === -1) page = page + '.html';
    if (page === 'index.html' || page === '') {
      mountWishButton();
      ensureCompareBar();
      ensureShopTools();
      mountRecentRail();
      decorateCards(document);
      var grids = ['newProductsGrid', 'bestProductsGrid'];
      grids.forEach(function (id) {
        var el = document.getElementById(id);
        if (!el) return;
        new MutationObserver(function () { decorateCards(el); }).observe(el, { childList: true });
      });
      var cats = document.getElementById('homeCategories');
      if (cats) new MutationObserver(function () { setTimeout(function () { renderShop(false); }, 30); }).observe(cats, { childList: true });
      loadShippingPromo();
      var cartItems = document.getElementById('cartItems');
      if (cartItems) new MutationObserver(function () { renderShipHint(); }).observe(cartItems, { childList: true });
      var total = document.getElementById('totalPrice');
      if (total) new MutationObserver(function () { renderShipHint(); }).observe(total, { childList: true, characterData: true, subtree: true });
    } else if (page === 'product.html') {
      mountWishButton();
      ensureCompareBar();
      mountProductExtras();
      var rel = document.getElementById('relatedGrid');
      if (rel) new MutationObserver(function () { decorateCards(rel); }).observe(rel, { childList: true }); var pcart = document.getElementById('productCartItems'); if (pcart) new MutationObserver(function () { renderShipHint(); }).observe(pcart, { childList: true }); var ptot = document.getElementById('productCartTotal'); if (ptot) new MutationObserver(function () { renderShipHint(); }).observe(ptot, { childList: true, characterData: true, subtree: true });
      loadShippingPromo();
    } else {
      mountWishButton();
      ensureCompareBar();
      decorateCards(document);
    }
    document.addEventListener('rovy:store-changed', function () {
      updateWishCount();
      updateCompareBar();
    });
    var langBtn = document.getElementById('langBtn') || document.getElementById('productLangBtn');
    if (langBtn) langBtn.addEventListener('click', function () { setTimeout(function () { renderWishPanel(); updateCompareBar(); renderShipHint(); }, 250); });
    window.rovyExtras = {
      wishlist: function () { return ids(LS.wishlist); },
      compare: function () { return ids(LS.compare); },
      recent: function () { return ids(LS.recent); },
      openWishlist: function () { ensureWishPanel(); renderWishPanel(); document.getElementById('rx-wish-panel').classList.add('is-open'); },
      openCompare: openCompare
    };
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
