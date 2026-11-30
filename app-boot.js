/* ROVY STORE PWA: service worker registration + install prompt.
   The install banner only appears when the browser says the app is installable. */
(function () {
  'use strict';

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('/sw.js').catch(function () { /* offline-first is a bonus, never a blocker */ });
    });
  }

  var deferredPrompt = null;
  var banner = null;

  function isArabic() {
    try { return (localStorage.getItem('rovyLanguage') || document.documentElement.lang || 'ar') !== 'en'; } catch (e) { return true; }
  }

  function hideBanner() {
    if (banner && banner.parentNode) banner.parentNode.removeChild(banner);
    banner = null;
  }

  function showBanner() {
    if (banner || !deferredPrompt) return;
    if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) return;
    var ar = isArabic();
    banner = document.createElement('div');
    banner.id = 'rovy-install-banner';
    banner.setAttribute('role', 'dialog');
    banner.setAttribute('aria-label', ar ? 'تحميل تطبيق ROVY' : 'Install the ROVY app');
    banner.style.cssText = 'position:fixed;bottom:16px;left:16px;right:16px;z-index:9999;display:flex;align-items:center;gap:12px;background:#171717;color:#FBFAF7;padding:12px 16px;border-radius:12px;box-shadow:0 8px 24px rgba(0,0,0,.25);font-family:Cairo,Arial,sans-serif;direction:' + (ar ? 'rtl' : 'ltr') + ';max-width:480px;margin:0 auto;';
    banner.innerHTML =
      '<img src="pwa-icon-192.png" alt="" width="40" height="40" style="border-radius:9px;flex:none">' +
      '<div style="flex:1;min-width:0"><strong style="display:block;font-size:14px">' + (ar ? 'حمّل تطبيق ROVY' : 'Get the ROVY app') + '</strong>' +
      '<span style="font-size:12px;color:#c9c2b6">' + (ar ? 'تسوق أسرع من شاشتك الرئيسية' : 'Shop faster from your home screen') + '</span></div>' +
      '<button type="button" data-install style="flex:none;background:#C49A52;color:#171717;border:none;border-radius:8px;padding:9px 14px;font-weight:700;font-size:13px;cursor:pointer;font-family:inherit;min-height:40px">' + (ar ? 'تثبيت' : 'Install') + '</button>' +
      '<button type="button" data-dismiss aria-label="' + (ar ? 'إغلاق' : 'Dismiss') + '" style="flex:none;background:none;border:none;color:#c9c2b6;font-size:18px;cursor:pointer;padding:6px;min-height:40px">×</button>';
    document.body.appendChild(banner);
    banner.querySelector('[data-dismiss]').addEventListener('click', function () {
      hideBanner();
      try { localStorage.setItem('rovyInstallDismissed', String(Date.now())); } catch (e) {}
    });
    banner.querySelector('[data-install]').addEventListener('click', function () {
      if (!deferredPrompt) return;
      deferredPrompt.prompt();
      deferredPrompt.userChoice.finally(function () {
        deferredPrompt = null;
        hideBanner();
      });
    });
  }

  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    deferredPrompt = e;
    var dismissedAt = 0;
    try { dismissedAt = Number(localStorage.getItem('rovyInstallDismissed') || 0); } catch (err) {}
    // Respect a previous dismissal for a week.
    if (Date.now() - dismissedAt < 7 * 24 * 60 * 60 * 1000) return;
    showBanner();
  });

  window.addEventListener('appinstalled', function () {
    deferredPrompt = null;
    hideBanner();
  });
})();
