const V='dvid-v0.2.2';
const APP=['./','index.html','app.js','style.css','logo.svg','manifest.webmanifest','icons/icon-192.png','icons/icon-512.png','icons/maskable-512.png','engine/lib/precache.json'];
self.addEventListener('install',e=>{
 e.waitUntil((async()=>{
  const cache=await caches.open(V);
  await cache.addAll(APP);
  const prec=await (await fetch('engine/lib/precache.json')).json();
  const files=(prec.precache||[]).map(x=>'engine/'+x.path);
  await cache.addAll(files);
  await self.skipWaiting();
 })());
});
self.addEventListener('activate',e=>{
 e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!==V).map(x=>caches.delete(x)))).then(()=>self.clients.claim()));
});
self.addEventListener('fetch',e=>{
 if(e.request.method!=='GET')return;
 e.respondWith((async()=>{
  const hit=await caches.match(e.request,{ignoreSearch:true});
  if(hit)return hit;
  try{
   const res=await fetch(e.request);
   const url=new URL(e.request.url);
   if(res.ok&&url.origin===location.origin&&url.pathname.includes('/engine/vendor/')){
    const c=await caches.open(V);
    c.put(e.request,res.clone());
   }
   return res;
  }catch(err){
   // offline and not cached
   throw err;
  }
 })());
});
