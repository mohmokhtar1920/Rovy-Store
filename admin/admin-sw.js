/* ROVY Admin service worker (scope /admin/).
   Caches only the offline shell of icons. Never touches HTML, API, Supabase or auth requests. */
const V='rovy-admin-v1';
self.addEventListener('install',e=>{self.skipWaiting()});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!==V).map(x=>caches.delete(x)))).then(()=>self.clients.claim()))});
self.addEventListener('fetch',e=>{
  const r=e.request;
  if(r.method!=='GET')return;
  const u=new URL(r.url);
  if(u.origin!==self.location.origin)return;
  if(!/\/admin\/admin-(icon|touch)[^/]*\.png$/.test(u.pathname))return;
  e.respondWith(caches.match(r).then(c=>c||fetch(r).then(res=>{if(res&&res.ok){const cp=res.clone();caches.open(V).then(ch=>ch.put(r,cp));}return res;})));
});
