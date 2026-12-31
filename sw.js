// Jaringan dulu supaya pembaruan langsung terpakai, salinan lokal saat offline atau sinyal buruk.
const CACHE = 'laci-1';
const FILES = ['./', 'app.js', 'tema.js', 'vault.js', 'sinkron.js', 'style.css', 'huruf.woff', 'manifest.webmanifest', 'rubah.svg', 'rubah-gerak.svg', 'rubah-tugas.svg', 'rubah-catatan.svg', 'rubah-komik.svg', 'rubah-password.svg', 'langit.svg', 'panda-hari-ini.svg', 'panda-tugas.svg', 'panda-catatan.svg', 'panda-komik.svg', 'panda-password.svg', 'daun.svg', 'bambu.svg', 'icon-512.png', 'icon-180.png'];
self.addEventListener('install', e => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))));
});
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

let slowUntil = 0; // sekali jaringan macet, file berikutnya langsung dari salinan, bukan menunggu 4 detik lagi
async function load(e) {
  try {
    if (Date.now() < slowUntil) throw new Error('jaringan lambat');
    const r = await fetch(e.request, { cache: 'no-cache', signal: AbortSignal.timeout(4000) });
    if (!r.ok) throw new Error(r.status);
    const full = new Response(await r.blob(), { headers: r.headers }); // isi harus lengkap sebelum dipakai
    const copy = full.clone();
    e.waitUntil(caches.open(CACHE).then(c => c.put(e.request, copy)).catch(console.error));
    return full;
  } catch (err) {
    if (err.name === 'TimeoutError') slowUntil = Date.now() + 15_000;
    return await caches.match(e.request) ?? Response.error();
  }
}
// Halaman yang dibagikan diteruskan lewat # supaya isinya tidak pernah dikirim ke server.
async function share(e) {
  const form = await e.request.formData();
  const kept = ['title', 'text', 'url'].map(k => [k, String(form.get(k) ?? '').slice(0, 2000)]);
  return Response.redirect(`./#bagikan?${new URLSearchParams(kept)}`, 303);
}
self.addEventListener('fetch', e => {
  if (e.request.method === 'POST' && new URL(e.request.url).pathname === new URL('bagikan', location).pathname) return e.respondWith(share(e));
  if (e.request.method === 'GET' && new URL(e.request.url).origin === location.origin) e.respondWith(load(e));
});
