import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

let handler;
globalThis.Deno = { serve: h => { handler = h; }, env: { get: n => ({ SUPABASE_URL: 'https://server', GEMINI_API_KEY: 'kunci-rahasia' })[n] } };
await import('data:text/javascript,' + encodeURIComponent(readFileSync(new URL('supabase/functions/baca-judul/index.ts', import.meta.url), 'utf8')));

const JPEG = '/9j/4AAQ';
async function ask({ quota = Response.json(true), gemini, body = { image: JPEG }, method = 'POST' } = {}) {
  const calls = [], real = globalThis.fetch, log = console.error;
  console.error = () => {};
  globalThis.fetch = async (url, options) => { calls.push({ url, ...options }); return url.startsWith('https://server') ? quota : (Array.isArray(gemini) ? gemini[calls.length - 2] : gemini?.clone()) ?? Response.json({ steps: [{ type: 'thought' }, { type: 'model_output', content: [{ type: 'text', text: '{"title":" One\\n Piece "}' }] }] }); };
  try {
    const r = await handler(new Request('https://fungsi', { method, headers: { authorization: 'Bearer token', apikey: 'umum' }, body: method === 'POST' ? JSON.stringify(body) : undefined }));
    return { status: r.status, text: await r.text(), calls, origin: r.headers.get('access-control-allow-origin') };
  } finally { globalThis.fetch = real; console.error = log; }
}

test('judul dibaca dan dirapikan, foto tidak disimpan Gemini, dan login pemanggil diteruskan ke database', async () => {
  const { status, text, calls, origin } = await ask();
  assert.deepEqual([status, JSON.parse(text), origin], [200, { title: 'One Piece' }, '*']);
  assert.equal(calls[0].headers.authorization, 'Bearer token');
  const sent = JSON.parse(calls[1].body);
  assert.equal(sent.store, false); assert.equal(sent.input[1].data, JPEG);
});
async function link(url, pages, quota = Response.json({ id: 'aku' })) {
  const calls = [], real = globalThis.fetch, log = console.error; console.error = () => {};
  globalThis.fetch = async u => { calls.push(u); return u.startsWith('https://server') ? quota : pages[u] ?? new Response('', { status: 404 }); };
  try { const r = await handler(new Request('https://fungsi', { method: 'POST', body: JSON.stringify({ url }) })); return { status: r.status, body: await r.json(), calls }; }
  finally { globalThis.fetch = real; console.error = log; }
}
const page = html => new Response(html, { headers: { 'content-type': 'text/html' } }), picture = (type = 'image/jpeg', size = 3) => new Response(new Uint8Array(size), { headers: { 'content-type': type } });
const moved = to => new Response(null, { status: 302, headers: { location: to } });
test('tautan: judul dirapikan dan gambar sampul diambil, juga sesudah dialihkan dan dari alamat relatif', async () => {
  const { status, body, calls } = await link('https://komiku.id/a', { 'https://komiku.id/a': moved('/b'), 'https://komiku.id/b': page('<title>x</title><meta property="og:title" content="Komik Sword &amp; Dog&#039;s Iron-Blood - Komiku"/><meta content=\'/s.jpg?a=1&amp;b=2\' property=\'og:image\'>'), 'https://komiku.id/s.jpg?a=1&b=2': picture() });
  assert.deepEqual([status, body], [200, { title: "Sword & Dog's Iron-Blood", image: 'AAAA' }]);
  assert.equal(calls.length, 4);
});
test('tautan: judul yang memang memakai garis atau kata itu tidak terpotong', async () => {
  for (const [title, want] of [['Fate - Zero', 'Fate - Zero'], ['Baca Manhwa Solo Leveling Bahasa Indonesia | Situs', 'Solo Leveling'], ['Komik', 'Komik'], ['Bacarrat', 'Bacarrat']]) {
    const { body } = await link('https://situs.com/a', { 'https://situs.com/a': page(`<title>${title}</title>`) });
    assert.deepEqual(body, { title: want, image: '' });
  }
});
test('tautan: alamat di dalam jaringan server tidak pernah dibuka, juga lewat pengalihan atau gambar', async () => {
  for (const bad of ['http://127.0.0.1/', 'http://2130706433/', 'http://[::1]/', 'http://localhost/', 'http://localhost./', 'http://meta.internal/', 'http://meta.internal./', 'https://situs.com:8080/', 'file:///etc/passwd', 'ftp://situs.com/', 'bukan'])
    assert.deepEqual((({ status, calls }) => [status, calls.length])(await link(bad, {})), [422, 1], bad);
  assert.deepEqual((({ status, calls }) => [status, calls.length])(await link('https://situs.com/', { 'https://situs.com/': moved('http://169.254.169.254/') })), [422, 2]);
  const { body, calls } = await link('https://situs.com/', { 'https://situs.com/': page('<title>A</title><meta property="og:image" content="http://10.0.0.1/x.png">') });
  assert.deepEqual([body, calls.length], [{ title: 'A', image: '' }, 2]);
});
test('tautan: tanpa login tidak ada yang dibuka, halaman yang menolak dan gambar aneh gagal dengan rapi', async () => {
  assert.deepEqual((({ status, calls }) => [status, calls.length])(await link('https://situs.com/', {}, new Response('', { status: 401 }))), [401, 1]);
  assert.equal((await link('https://situs.com/', { 'https://situs.com/': new Response('', { status: 403 }) })).status, 422);
  for (const image of [picture('image/svg+xml'), picture('text/html'), picture('image/png', 4_000_001)]) assert.deepEqual((await link('https://situs.com/', { 'https://situs.com/': page('<title>A</title><meta name="twitter:image" content="/x">'), 'https://situs.com/x': image })).body, { title: 'A', image: '' });
});
test('tanpa login, jatah habis, atau bukan foto: tidak ada yang dikirim ke Gemini', async () => {
  for (const [options, want] of [[{ quota: new Response('', { status: 401 }) }, 401], [{ quota: new Response('', { status: 500 }) }, 502], [{ quota: Response.json(false) }, 429],
    [{ body: { image: 'bukan foto' } }, 400], [{ body: { image: JPEG + 'A'.repeat(1_500_000) } }, 400], [{ body: {} }, 400], [{ body: null }, 400]]) {
    const { status, calls } = await ask(options);
    assert.deepEqual([status, calls.length], [want, 1]);
  }
  assert.deepEqual((({ status, calls }) => [status, calls.length])(await ask({ method: 'OPTIONS' })), [204, 0]);
});
test('model pertama penuh: pindah ke cadangan, dan berhenti begitu ada yang menjawab', async () => {
  const { status, text, calls } = await ask({ gemini: [new Response('penuh', { status: 503 })] });
  assert.deepEqual([status, JSON.parse(text).title, calls.length], [200, 'One Piece', 3]);
  assert.notEqual(JSON.parse(calls[1].body).model, JSON.parse(calls[2].body).model);
});
test('Gemini penuh, menolak, atau menjawab aneh: gagal dengan rapi dan kuncinya tidak bocor', async () => {
  for (const [gemini, want] of [[new Response('kunci-rahasia', { status: 429 }), 429], [new Response('kunci-rahasia', { status: 403 }), 502], [Response.json({}), 502], [Response.json({ steps: [{ type: 'model_output', content: [{ type: 'text', text: 'halo' }] }] }), 502]]) {
    const { status, text } = await ask({ gemini });
    assert.equal(status, want); assert.ok(!text.includes('rahasia'));
  }
});
