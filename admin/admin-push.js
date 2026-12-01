/* ROVY Admin — order push notifications.
   Adds a small bell to the admin top bar so the store owner, manager and
   customer service can receive a notification on their phone or laptop when a
   new order arrives. Self-contained: it reuses the admin page's Supabase client
   (window.rovyAdmin) and never touches the rest of the dashboard. */
(function () {
  'use strict';

  /* Public VAPID key. Safe to ship: it is the public half of the key pair.
     scripts/push-setup.mjs writes it here. */
  var VAPID_PUBLIC_KEY = 'BDsKuPV9BkPAQfmI_Dckl3hz8gC19Jhu3k3UDjBeldRupSHdaas1YHr3LUiM6X_4TFcHHhObdRuiXs9xzR95UBc';

  var ROLES = ['owner', 'manager', 'customer_service'];
  var FN_PATH = '/functions/v1/order-push-notifications';
  var SUPABASE_URL_FALLBACK = 'https://bkjwfmjxmxgxgaxwrnsh.supabase.co';
  var SUPABASE_KEY_FALLBACK = 'sb_publishable_3nR3DUDrxahFNVH1j62Uow_YPexuzwb';

  var bridge = null, client = null, staff = null, button = null, panel = null;
  var busy = false;

  function $(sel, root) { return (root || document).querySelector(sel); }

  function el(tag, css, text) {
    var node = document.createElement(tag);
    if (css) node.style.cssText = css;
    if (text != null) node.textContent = text;
    return node;
  }

  /* ---------- environment ---------- */

  function platform() {
    var ua = navigator.userAgent || '';
    if (/iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) return 'ios';
    if (/Android/i.test(ua)) return 'android';
    return 'desktop';
  }

  function iosVersion() {
    var m = (navigator.userAgent || '').match(/OS (\d+)[_.](\d+)/);
    if (!m) return null;
    return { major: Number(m[1]), minor: Number(m[2]) };
  }

  function iosVersionTooOld() {
    var v = iosVersion();
    if (!v) return false;
    return v.major < 16 || (v.major === 16 && v.minor < 4);
  }

  function isStandalone() {
    try {
      return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
    } catch (e) { return false; }
  }

  function isSafari() {
    var ua = navigator.userAgent || '';
    return /Safari/.test(ua) && !/Chrome|Chromium|CriOS|Edg|OPR|Firefox|FxiOS/.test(ua);
  }

  function pushSupported() {
    return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  }

  function notificationState() {
    try { return Notification.permission; } catch (e) { return 'denied'; }
  }

  /* ---------- keys ---------- */

  function urlBase64ToUint8Array(base64) {
    var pad = '='.repeat((4 - (base64.length % 4)) % 4);
    var raw = atob((base64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
    var out = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }

  function keyToBase64Url(buffer) {
    var bytes = new Uint8Array(buffer), s = '';
    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  /* ---------- data ---------- */

  function rpc(name, args) {
    return client.rpc(name, args).then(function (res) {
      if (res.error) throw new Error(res.error.message || 'rpc failed');
      return res.data;
    });
  }

  function functionUrl() {
    var base = (client && client.supabaseUrl) || SUPABASE_URL_FALLBACK;
    return base + FN_PATH;
  }

  function anonKey() {
    return (client && client.supabaseKey) || SUPABASE_KEY_FALLBACK;
  }

  function register(subscription) {
    return rpc('staff_register_push_subscription', {
      p_endpoint: subscription.endpoint,
      p_p256dh: keyToBase64Url(subscription.getKey('p256dh')),
      p_auth: keyToBase64Url(subscription.getKey('auth')),
      p_user_agent: (navigator.userAgent || '').slice(0, 300),
      p_platform: platform()
    });
  }

  function currentSubscription() {
    return navigator.serviceWorker.ready
      .then(function (reg) { return reg.pushManager.getSubscription(); })
      .catch(function () { return null; });
  }

  function subscribe() {
    return navigator.serviceWorker.ready.then(function (reg) {
      return reg.pushManager.getSubscription().then(function (existing) {
        if (existing) return existing;
        return reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY)
        });
      });
    });
  }

  /* ---------- ui ---------- */

  var CSS = {
    button: 'display:inline-flex;align-items:center;gap:7px;background:#2b2a26;color:#f4efe4;border:1px solid #4a463d;border-radius:10px;padding:8px 12px;font-weight:700;font-size:13px;font-family:inherit;min-height:40px;cursor:pointer',
    buttonOn: 'border-color:#c49a52;color:#f0d9ae',
    panel: 'position:fixed;top:78px;left:12px;z-index:9998;max-width:calc(100% - 24px);box-sizing:border-box;background:#fff;border:1px solid #e9e4da;border-radius:16px;box-shadow:0 18px 50px rgba(0,0,0,.18);padding:18px;font-family:Cairo,sans-serif;direction:rtl;text-align:right;color:#171717',
    title: 'margin:0 0 6px;font-size:16px;font-weight:800',
    text: 'margin:0 0 12px;font-size:13px;line-height:1.8;color:#5c574e',
    hint: 'margin:8px 0 0;font-size:12px;line-height:1.8;color:#77736c;background:#fbf8f2;border:1px solid #efe8db;border-radius:10px;padding:10px',
    primary: 'width:100%;background:#c49a52;color:#171717;border:0;border-radius:10px;padding:11px 14px;font-weight:800;font-size:14px;font-family:inherit;cursor:pointer;min-height:44px',
    secondary: 'width:100%;margin-top:8px;background:#f1ede5;color:#171717;border:0;border-radius:10px;padding:11px 14px;font-weight:700;font-size:14px;font-family:inherit;cursor:pointer;min-height:44px',
    close: 'position:absolute;top:10px;left:10px;background:none;border:0;font-size:20px;line-height:1;color:#9b968c;cursor:pointer;padding:6px'
  };

  /* Inline bell: emoji glyphs are missing on some Android/desktop fonts. */
  var BELL_SVG = '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex:none"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/></svg>';

  function buildButton() {
    var b = el('button', CSS.button);
    b.type = 'button';
    b.id = 'rovyPushBtn';
    b.setAttribute('aria-haspopup', 'dialog');
    b.innerHTML = BELL_SVG + '<span>الإشعارات</span>';
    b.addEventListener('click', function (e) {
      e.preventDefault();
      togglePanel();
    });
    return b;
  }

  function refreshButton() {
    if (!button) return;
    currentSubscription().then(function (sub) {
      var on = notificationState() === 'granted' && !!sub;
      button.style.cssText = CSS.button + ';' + (on ? CSS.buttonOn : '');
      var label = button.querySelector('span:last-child');
      if (label) label.textContent = on ? 'الإشعارات مفعّلة' : 'الإشعارات';
    });
  }

  function closePanel() {
    if (panel && panel.parentNode) panel.parentNode.removeChild(panel);
    panel = null;
  }

  function togglePanel() {
    if (panel && panel.isConnected) { closePanel(); return; }
    panel = null;
    openPanel();
  }

  function renderPanel(container, state, message) {
    container.innerHTML = '';
    var close = el('button', CSS.close, '×');
    close.type = 'button';
    close.setAttribute('aria-label', 'إغلاق');
    close.addEventListener('click', closePanel);
    container.appendChild(close);

    container.appendChild(el('h3', CSS.title, 'إشعارات الطلبات الجديدة'));
    container.appendChild(el('p', CSS.text, message || ''));

    if (state === 'on') {
      var test = el('button', CSS.primary, 'إرسال إشعار تجريبي');
      test.type = 'button';
      test.disabled = busy;
      test.addEventListener('click', function () { sendTest(test); });
      container.appendChild(test);

      var off = el('button', CSS.secondary, 'إيقاف الإشعارات على الجهاز ده');
      off.type = 'button';
      off.disabled = busy;
      off.addEventListener('click', function () { disable(off); });
      container.appendChild(off);
    } else if (state === 'off') {
      var enable = el('button', CSS.primary, 'تفعيل الإشعارات على الجهاز ده');
      enable.type = 'button';
      enable.disabled = busy;
      enable.addEventListener('click', function () { enable_(enable); });
      container.appendChild(enable);
    }

    if (state === 'ios-install') {
      container.appendChild(el('p', CSS.hint,
        'على الآيفون الإشعارات بتشتغل من التطبيق المثبّت بس: افتح الموقع في Safari (مش الوضع الخاص)، دوس زرار المشاركة، ثم «إضافة إلى الشاشة الرئيسية»، وبعدها افتح التطبيق من الشاشة الرئيسية وسجّل الدخول واضغط «تفعيل الإشعارات».'));
    }
    if (state === 'ios-old') {
      container.appendChild(el('p', CSS.hint, 'الجهاز ده إصدار iOS أقدم من 16.4، ومش بيدعم إشعارات المواقع. حدّث النظام أو استخدم جهاز أحدث.'));
    }
    if (state === 'mac-safari') {
      container.appendChild(el('p', CSS.hint, 'في Safari على الماك، ضيف الموقع للـ Dock من قائمة File ← Add to Dock، وافتح لوحة الإدارة من التطبيق الجديد.'));
    }
    if (state === 'denied') {
      container.appendChild(el('p', CSS.hint, 'الإشعارات مرفوضة لهذا الموقع من إعدادات المتصفح. افتح إعدادات الموقع في المتصفح واسمح بالإشعارات، ثم أعد تحميل الصفحة.'));
    }
    if (state === 'unsupported') {
      container.appendChild(el('p', CSS.hint, 'المتصفح ده مش بيدعم إشعارات المواقع. استخدم Chrome أو Edge أو Safari 16.4+.'));
    }
  }

  function statusFor() {
    if (!pushSupported()) {
      if (platform() === 'ios') return iosVersionTooOld() ? 'ios-old' : 'ios-install';
      if (isSafari()) return 'mac-safari';
      return 'unsupported';
    }
    if (platform() === 'ios' && !isStandalone()) return 'ios-install';
    if (notificationState() === 'denied') return 'denied';
    return 'off';
  }

  function openPanel() {
    closePanel();
    panel = el('div', CSS.panel);
    /* Width from the visible viewport so the panel never runs off a phone screen. */
    panel.style.width = Math.min(380, Math.max(240, (window.innerWidth || 360) - 24)) + 'px';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'إشعارات الطلبات الجديدة');
    document.body.appendChild(panel);

    var state = statusFor();
    if (state !== 'off') {
      renderPanel(panel, state, state === 'denied' || state === 'unsupported' || state === 'ios-old' || state === 'mac-safari'
        ? 'محتاجين نسمح بالإشعارات الأول.'
        : 'الإشعارات محتاجة خطوة صغيرة على الجهاز ده.');
      return;
    }

    renderPanel(panel, 'checking', 'بنراجع حالة الإشعارات…');
    currentSubscription().then(function (sub) {
      if (!panel) return;
      if (notificationState() === 'granted' && sub) {
        renderPanel(panel, 'on', 'الإشعارات مفعّلة على الجهاز ده. أول ما يجي طلب جديد هيوصلك إشعار حتى والتطبيق مقفول.');
      } else {
        renderPanel(panel, 'off', 'فعّل الإشعارات على الجهاز ده عشان يوصلك تنبيه بكل طلب جديد.');
      }
    }).catch(function () {
      if (panel) renderPanel(panel, 'off', 'فعّل الإشعارات على الجهاز ده عشان يوصلك تنبيه بكل طلب جديد.');
    });
  }

  /* ---------- actions ---------- */

  function fail(node, text) {
    if (node) { node.disabled = false; }
    if (panel) renderPanel(panel, statusFor() === 'off' ? 'off' : statusFor(), text);
  }

  function enable_(node) {
    if (busy) return;
    busy = true;
    if (node) { node.disabled = true; node.textContent = 'جاري التفعيل…'; }

    if (!VAPID_PUBLIC_KEY || VAPID_PUBLIC_KEY.indexOf('REPLACE_WITH') === 0) {
      busy = false;
      fail(node, 'إعداد الإشعارات لسه مش مكتمل على السيرفر. كلّم المسؤول.');
      return;
    }

    /* Ask for permission inside the tap itself: iOS only shows the prompt
       when the request starts from the user's gesture. */
    var permissionRequest;
    try { permissionRequest = Notification.requestPermission(); } catch (e) { permissionRequest = Promise.resolve('denied'); }

    permissionRequest
      .then(function (permission) {
        if (permission !== 'granted') throw new Error('لم يتم السماح بالإشعارات.');
        return subscribe();
      })
      .then(function (subscription) { return register(subscription).then(function () { return subscription; }); })
      .then(function () {
        busy = false;
        refreshButton();
        if (panel) renderPanel(panel, 'on', 'تم تفعيل الإشعارات على الجهاز ده.');
      })
      .catch(function (error) {
        busy = false;
        refreshButton();
        fail(node, (error && error.message) ? error.message : 'تعذر تفعيل الإشعارات.');
      });
  }

  function disable(node) {
    if (busy) return;
    busy = true;
    if (node) { node.disabled = true; node.textContent = 'جاري الإيقاف…'; }

    currentSubscription().then(function (sub) {
      if (!sub) return null;
      var endpoint = sub.endpoint;
      return sub.unsubscribe().then(function () {
        return rpc('staff_remove_push_subscription', { p_endpoint: endpoint });
      });
    }).then(function () {
      busy = false;
      refreshButton();
      if (panel) renderPanel(panel, 'off', 'تم إيقاف الإشعارات على الجهاز ده.');
    }).catch(function (error) {
      busy = false;
      refreshButton();
      fail(node, (error && error.message) ? error.message : 'تعذر إيقاف الإشعارات.');
    });
  }

  function sendTest(node) {
    if (busy) return;
    busy = true;
    if (node) { node.disabled = true; node.textContent = 'جاري الإرسال…'; }

    client.auth.getSession().then(function (res) {
      var session = res && res.data ? res.data.session : null;
      if (!session) throw new Error('سجّل الدخول تاني.');
      return fetch(functionUrl(), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: anonKey(),
          Authorization: 'Bearer ' + session.access_token
        },
        body: JSON.stringify({ event: 'test' })
      }).then(function (response) {
        return response.json().catch(function () { return {}; }).then(function (data) {
          if (!response.ok || !data.ok) throw new Error(data.message || data.error || 'تعذر إرسال الإشعار التجريبي.');
          return data;
        });
      });
    }).then(function (data) {
      busy = false;
      if (node) { node.disabled = false; node.textContent = 'إرسال إشعار تجريبي'; }
      var sent = Number(data.sent || 0);
      if (panel) renderPanel(panel, 'on', sent > 0 ? 'تم إرسال الإشعار التجريبي. استنى ثانية على الموبايل.' : 'مفيش جهاز مسجل للإشعارات على الحساب ده.');
    }).catch(function (error) {
      busy = false;
      if (node) { node.disabled = false; node.textContent = 'إرسال إشعار تجريبي'; }
      fail(node, (error && error.message) ? error.message : 'تعذر إرسال الإشعار التجريبي.');
    });
  }

  /* ---------- deep link from a tapped notification ---------- */

  function openOrdersPage() {
    var params = new URLSearchParams(location.search);
    if (params.get('page') !== 'orders') return;
    var tries = 0;
    var timer = setInterval(function () {
      var nav = document.querySelector('[data-page="orders"]');
      var app = document.getElementById('appView');
      if (nav && app && !app.classList.contains('hidden')) {
        clearInterval(timer);
        if (!nav.classList.contains('active')) nav.click();
        var orderId = params.get('order');
        if (orderId) {
          setTimeout(function () {
            var row = document.querySelector('[data-order-id="' + orderId + '"], tr[data-id="' + orderId + '"]');
            if (row && row.scrollIntoView) row.scrollIntoView({ block: 'center' });
          }, 600);
        }
      } else if (++tries > 40) {
        clearInterval(timer);
      }
    }, 500);
  }

  /* ---------- in-app banner for a new order ---------- */

  var BANNER_CSS = 'position:fixed;top:84px;left:50%;transform:translateX(-50%);z-index:9999;max-width:calc(100% - 24px);box-sizing:border-box;display:flex;align-items:center;gap:12px;background:#171717;color:#f4efe4;border:1px solid #c49a52;border-radius:14px;padding:12px 14px;box-shadow:0 14px 40px rgba(0,0,0,.28);font-family:Cairo,sans-serif;direction:rtl;text-align:right;font-size:13px;line-height:1.6';

  function showOrderBanner(order, url) {
    if (!staff || ROLES.indexOf(staff.role) === -1) return;
    var app = document.getElementById('appView');
    if (app && app.classList.contains('hidden')) return;

    var existing = document.getElementById('rovyPushBanner');
    if (existing && existing.parentNode) existing.parentNode.removeChild(existing);

    var bar = el('div', BANNER_CSS);
    bar.id = 'rovyPushBanner';
    bar.setAttribute('role', 'status');

    var text = el('div', 'flex:1;min-width:0');
    var head = el('strong', 'display:block;font-size:14px;color:#f0d9ae', 'طلب جديد #' + (order.id || ''));
    text.appendChild(head);
    var rest = [order.customer, order.total, order.governorate].filter(Boolean).join(' · ');
    if (rest) text.appendChild(el('span', 'color:#c9c2b6', rest));
    bar.appendChild(text);

    var open = el('button', 'flex:none;background:#c49a52;color:#171717;border:0;border-radius:9px;padding:9px 14px;font-weight:800;font-size:13px;font-family:inherit;cursor:pointer;min-height:38px', 'عرض الطلب');
    open.type = 'button';
    open.addEventListener('click', function () {
      var nav = document.querySelector('[data-page="orders"]');
      if (nav) nav.click();
      closeBanner();
    });
    bar.appendChild(open);

    var close = el('button', 'flex:none;background:none;border:0;color:#9b968c;font-size:18px;line-height:1;cursor:pointer;padding:6px', '×');
    close.type = 'button';
    close.setAttribute('aria-label', 'إغلاق');
    close.addEventListener('click', closeBanner);
    bar.appendChild(close);

    document.body.appendChild(bar);
    clearTimeout(showOrderBanner.timer);
    showOrderBanner.timer = setTimeout(closeBanner, 25000);
  }

  function closeBanner() {
    clearTimeout(showOrderBanner.timer);
    var bar = document.getElementById('rovyPushBanner');
    if (bar && bar.parentNode) bar.parentNode.removeChild(bar);
  }

  /* ---------- boot ---------- */

  function mount() {
    if (button || !staff || ROLES.indexOf(staff.role) === -1) return;
    var userbox = document.querySelector('.userbox');
    if (!userbox) return;
    button = buildButton();
    userbox.insertBefore(button, userbox.firstChild);
    refreshButton();
    openOrdersPage();
  }

  function waitForStaff(tries) {
    bridge = window.rovyAdmin;
    if (!bridge || !bridge.client) {
      if ((tries || 0) < 120) return setTimeout(function () { waitForStaff((tries || 0) + 1); }, 500);
      return;
    }
    client = bridge.client;
    staff = bridge.getStaff ? bridge.getStaff() : null;
    if (staff && ROLES.indexOf(staff.role) !== -1) { mount(); return; }
    if ((tries || 0) < 120) return setTimeout(function () { waitForStaff((tries || 0) + 1); }, 500);
  }

  function bindServiceWorkerMessages() {
    if (!('serviceWorker' in navigator)) return;
    navigator.serviceWorker.addEventListener('message', function (event) {
      var data = event.data || {};
      if (data.type === 'rovy-push-resubscribe') {
        if (notificationState() === 'granted') {
          subscribe().then(register).then(refreshButton).catch(function () {});
        }
      }
      if (data.type === 'rovy-push-open') {
        var nav = document.querySelector('[data-page="orders"]');
        if (nav) nav.click();
        closePanel();
      }
      if (data.type === 'rovy-push-order') {
        showOrderBanner(data.order || {}, data.url);
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { bindServiceWorkerMessages(); waitForStaff(0); });
  } else {
    bindServiceWorkerMessages();
    waitForStaff(0);
  }

  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && panel) closePanel();
  });
})();
