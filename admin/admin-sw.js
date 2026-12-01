/* ROVY Admin service worker (scope /admin/).
   Caches only the offline shell of icons. Never touches HTML, API, Supabase or auth requests.
   Also receives web push messages for new orders and opens the orders page on tap. */
const V='rovy-admin-v4';
self.addEventListener('install',e=>{self.skipWaiting()});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!==V).map(x=>caches.delete(x)))).then(()=>self.clients.claim()))});
self.addEventListener('fetch',e=>{
  const r=e.request;
  if(r.method!=='GET')return;
  const u=new URL(r.url);
  if(u.origin!==self.location.origin)return;
  if(!/\/admin\/admin-(icon|touch|badge)[^/]*\.png$/.test(u.pathname))return;
  e.respondWith(caches.match(r).then(c=>c||fetch(r).then(res=>{if(res&&res.ok){const cp=res.clone();caches.open(V).then(ch=>ch.put(r,cp));}return res;})));
});

/* ---------- web push (new orders) ---------- */

self.addEventListener('push',e=>{
  let data={};
  try{ data=e.data?e.data.json():{}; }catch(_){ try{ data={body:e.data?e.data.text():''}; }catch(__){ data={}; } }
  const title=data.title||'ROVY STORE';
  const options={
    body:data.body||'',
    icon:'/admin/admin-icon-192.png',
    badge:'/admin/admin-badge-96.png?v=2',
    dir:'rtl',
    lang:'ar',
    tag:data.tag||'rovy-order',
    renotify:true,
    data:{url:data.url||'/admin/?page=orders'},
    silent:false,
    vibrate:[200,100,200]
  };
  e.waitUntil((async()=>{
    await self.registration.showNotification(title,options);
    /* Details stay off the lock screen: pass them to an open admin tab instead. */
    if(data.order){
      try{
        const list=await self.clients.matchAll({type:'window',includeUncontrolled:true});
        for(const c of list){ try{ c.postMessage({type:'rovy-push-order',order:data.order,url:options.data.url}); }catch(_){} }
      }catch(_){}
    }
  })());
});

self.addEventListener('notificationclick',e=>{
  e.notification.close();
  const target=(e.notification.data&&e.notification.data.url)||'/admin/?page=orders';
  e.waitUntil((async()=>{
    const all=await self.clients.matchAll({type:'window',includeUncontrolled:true});
    for(const c of all){
      if(c.url.indexOf('/admin/')!==-1){
        try{ await c.focus(); c.postMessage({type:'rovy-push-open',url:target}); }catch(_){}
        return;
      }
    }
    if(self.clients.openWindow) await self.clients.openWindow(target);
  })());
});

/* The browser rotated the subscription: ask an open admin tab to re-register it. */
self.addEventListener('pushsubscriptionchange',e=>{
  e.waitUntil((async()=>{
    const all=await self.clients.matchAll({type:'window',includeUncontrolled:true});
    for(const c of all){ try{ c.postMessage({type:'rovy-push-resubscribe'}); }catch(_){} }
  })());
});
