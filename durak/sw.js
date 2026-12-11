// Offline-Speicher: App-Dateien und Schriften werden gemerkt, Spielserver-Anfragen nie.
const CACHE='durak-v2-12';
const CORE=['./','index.html','engine.js?v=3','supabase.js','591.supabase.js','manifest.json','icon-192.png','icon-512.png',...['card-place-1','card-place-2','card-place-3','card-place-4','card-slide-1','card-slide-2','card-slide-3','card-slide-4','card-shove-1','card-shove-2','card-fan-1','card-shuffle'].map(n=>'sounds/'+n+'.mp3')];
self.addEventListener('install',e=>{e.waitUntil(caches.open(CACHE).then(c=>c.addAll(CORE)).then(()=>self.skipWaiting()))});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim()))});
self.addEventListener('fetch',e=>{
  const u=new URL(e.request.url);
  if(e.request.method!=='GET')return;
  const own=u.origin===location.origin,font=/fonts\.(googleapis|gstatic)\.com$/.test(u.hostname);
  if(!own&&!font)return;
  // erst Netz (damit Updates sofort da sind), bei Funkloch aus dem Speicher
  e.respondWith(fetch(e.request,own?{cache:'no-cache'}:undefined).then(r=>{if(r.ok||r.type==='opaque'){const cp=r.clone();caches.open(CACHE).then(c=>c.put(e.request,cp))}return r})
    .catch(()=>caches.match(e.request,{ignoreSearch:true}).then(r=>r||(e.request.mode==='navigate'?caches.match('index.html'):undefined))));
});
