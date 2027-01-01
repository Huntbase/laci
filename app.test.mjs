// Menguji Laci di Chrome sungguhan dengan profil sementara. Data Laci milik pengguna tidak tersentuh.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, extname, join } from 'node:path';
import { openVault } from './vault.js';

const MASTER = 'kunci uji yang panjang';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const CHROME = [process.env.CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(p => p && existsSync(p));
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- Chrome lewat DevTools Protocol ----------
let chrome, socket, profile, nextId = 0;
const waiting = new Map(), listeners = new Map();
const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
  waiting.set(++nextId, { resolve, reject, method });
  socket.send(JSON.stringify({ id: nextId, method, params, sessionId }));
});

before(async () => {
  assert.ok(CHROME, 'Chrome atau Edge tidak ditemukan. Isi variabel CHROME dengan lokasinya.');
  profile = mkdtempSync(join(tmpdir(), 'laci-uji-'));
  // Tab di belakang kadang macet di dalam Chrome saat komputer sibuk (Chrome 160, sekitar 1 dari 10), setelah kode Laci selesai. Tiga pilihan ini mencegahnya.
  const awake = ['--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows'];
  // Profil baru mengunduh ekstensi yang terdaftar di PC dan komponen Chrome, lalu sisanya tertinggal di folder Temp.
  chrome = spawn(CHROME, ['--headless=new', '--disable-extensions', '--disable-component-update', '--disable-background-networking', ...awake, '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const url = await new Promise((resolve, reject) => {
    let log = '';
    chrome.stderr.on('data', d => { log += d; const m = log.match(/ws:\/\/\S+/); if (m) resolve(m[0]); });
    chrome.on('exit', () => reject(new Error(log)));
  });
  socket = new WebSocket(url);
  socket.onmessage = ({ data }) => {
    const m = JSON.parse(data), call = waiting.get(m.id);
    if (!call) return listeners.get(m.sessionId)?.(m);
    waiting.delete(m.id);
    if (m.error) call.reject(new Error(`${call.method}: ${m.error.message}`)); else call.resolve(m.result);
  };
  await new Promise(r => { socket.onopen = r; });
});
after(async () => {
  const gone = new Promise(r => chrome.on('exit', r));
  await send('Browser.close');
  await gone;
  rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

// ---------- alat uji di dalam halaman ----------
function pageTools() {
  const seen = e => e.checkVisibility();
  const wait = async (check, what) => {
    for (const end = performance.now() + 15000; performance.now() < end; await new Promise(r => setTimeout(r, 20))) { const v = await check(); if (v) return v; }
    throw new Error(`Tidak terjadi: ${what ?? check}. Layar: ${document.body.innerText.slice(0, 600)}`);
  };
  const root = () => [...document.querySelectorAll('dialog[open]')].at(-1) ?? document;
  const T = globalThis.T = {
    wait,
    copied: [],
    sees: text => wait(() => document.body.innerText.includes(text), `teks "${text}"`),
    click: async text => {
      (await wait(() => {
      const all = [...root().querySelectorAll('button,summary,input[type=checkbox]')].filter(b => !b.disabled && !b.closest('dialog:not([open]), .ghost, .warm') && [b.innerText.trim(), b.textContent.trim(), b.getAttribute('aria-label')].includes(text)), found = all.find(seen);
      if (!found) all[0]?.closest('.setting:not([open])')?.querySelector('summary').click(); // seperti orang: buka barisnya dulu di Pengaturan
      return found;
    }, `tombol "${text}"`)).click();
      // Pertanyaan ya atau tidak selalu dijawab ya, seperti orang yang yakin.
      for (let yes; (yes = document.querySelector('.ask[open] .main')); await new Promise(r => setTimeout(r, 30))) yes.click();
    },
    // Butir di halaman lain dicari seperti orang mencarinya: buka halaman berikutnya, lalu kembali ke yang pertama.
    find: title => wait(() => {
      const found = [...document.querySelectorAll('.open')].find(b => b.querySelector('.title').textContent === title);
      if (!found && !document.querySelector('dialog[open]')) (document.querySelector('.pager [data-k=next]:enabled') ?? document.querySelector('.pager [data-k=p0]'))?.click();
      return found;
    }, `item "${title}"`),
    // Catatan terbuka untuk dibaca dulu; formulirnya di balik tombol Ubah.
    open: async title => { (await T.find(title)).click(); if (document.querySelector('dialog[open] .reader')) await T.click('Ubah'); },
    fill: async values => {
      for (const [name, value] of Object.entries(values)) {
        const e = await wait(() => root().querySelector(`[name="${name}"]`), `kolom ${name}`);
        e.value = value;
        e.dispatchEvent(new Event('input', { bubbles: true }));
      }
    },
    closed: () => wait(() => !document.querySelector('dialog[open]'), 'dialog tertutup'),
    add: async (page, button, values) => { await T.click(page); await T.click(button); await T.fill(values); await T.click('Simpan'); await T.closed(); },
    create: async master => { await T.click('Password'); await T.click('Buat kunci'); await T.fill({ fresh: master, again: master }); await T.click('Buat master password'); await T.click('Tambah password'); await T.click('Batal'); },
    unlock: async master => { await T.click('Password'); await T.fill({ old: master }); await T.click('Buka'); },
    file: async (text, old) => {
      await T.click('Pengaturan'); await T.click('Gabungkan backup');
      const files = new DataTransfer(), input = await wait(() => root().querySelector('[name=file]'), 'kolom file');
      files.items.add(new File([text], 'backup.json')); input.files = files.files;
      await T.fill({ old }); await T.click('Gabungkan');
    },
    stored: () => JSON.parse(localStorage['laci-open'] ?? '{"items":[]}').items.filter(i => !i.trashed), // tanpa isi tempat sampah
    // Mengisi kuota sungguhan sampai tidak ada satu huruf pun yang muat.
    full: () => { let pad = ''; for (let n = 2 ** 22; n >= 1; n = Math.floor(n / 2)) for (;;) try { localStorage.pad = pad + 'x'.repeat(n); pad += 'x'.repeat(n); } catch { break; } },
    later: ms => { const real = Date.now.bind(Date); Date.now = () => real() + ms; },
  };
  // Jam palsu: selisihnya disimpan di window.name supaya bertahan saat halaman dimuat ulang.
  const Real = Date, shift = () => Number(window.name) || 0;
  globalThis.Date = class extends Real {
    constructor(...a) { if (a.length) super(...a); else super(Real.now() + shift()); }
    static now() { return Real.now() + shift(); }
  };
  // Persiapan halaman lain saat senggang menggandakan isi layar sebentar, jadi hanya dinyalakan di tesnya sendiri.
  if (location.protocol === 'http:') globalThis.requestIdleCallback = localStorage['uji-senggang'] ? run => setTimeout(run, 50) : () => {}; // tab di belakang tidak pernah senggang
  // Meniru sinyal antar tab yang tidak sampai.
  addEventListener('storage', e => { if (T.deaf) e.stopImmediatePropagation(); });
  // Papan klip sungguhan milik pengguna, jadi diganti catatan.
  if (navigator.clipboard) navigator.clipboard.writeText = async text => { T.copied.push(text); };
}

// ---------- server, browser terpisah, tab ----------
async function serve(t) {
  const state = { mode: 'ok', log: [] };
  const server = createServer((req, res) => {
    state.log.push(`${req.method} ${req.url}`);
    if (state.mode === 'hang') return;
    if (/^\/(auth|rest|functions)\//.test(req.url)) return cloud(state, req, res);
    const path = new URL(req.url, 'http://x').pathname, name = path.endsWith('/') ? 'index.html' : basename(path), file = join(import.meta.dirname, name);
    if (state.mode === 'error' || !existsSync(file)) return res.writeHead(state.mode === 'error' ? 503 : 404).end('galat');
    res.writeHead(200, { 'content-type': TYPES[extname(name)] ?? 'text/plain' }).end(state.account && ['sinkron.js', 'index.html'].includes(name)
      ? readFileSync(file, 'utf8').replace(/URL_ = '[^']*'/, `URL_ = '${state.url.slice(0, -1)}'`).replace(/ connect-src [^;"]+;/, '').replace("img-src 'self'", "connect-src 'self'; img-src 'self'") : readFileSync(file));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  state.url = `http://localhost:${server.address().port}/`;
  state.stop = () => { server.close(); server.closeAllConnections(); };
  t.after(state.stop);
  return state;
}
// Meniru Supabase: login, sesi yang berakhir, dan baris yang hanya bisa ditulis jika nomor versinya cocok.
async function cloud(state, req, res) {
  let text = ''; for await (const part of req) text += part;
  const url = new URL(req.url, 'http://x'), body = text && JSON.parse(text), send = (code, value) => res.writeHead(code, { 'content-type': 'application/json' }).end(value === undefined ? '' : JSON.stringify(value));
  state.sent = (state.sent ?? '') + text;
  if (state.mode === 'down') return send(503, {});
  if (url.pathname === '/auth/v1/token') {
    const refresh = url.searchParams.get('grant_type') === 'refresh_token';
    if (refresh ? state.expired || body.refresh_token !== state.token : body.password !== state.account) return send(400, {});
    state.token = `sesi-${Math.random()}`;
    return send(200, { access_token: 'akses', refresh_token: state.token, expires_in: state.short ? 1 : 3600 });
  }
  if (url.pathname === '/auth/v1/logout') return send(204);
  if (req.headers.authorization !== 'Bearer akses') return send(401, {});
  if (url.pathname === '/functions/v1/baca-judul') { (state.asked ??= []).push(body); return send(...await state.describe(body)); }
  if (url.pathname === '/rest/v1/laci_foto') {
    if (state.noPhotos) return send(404, {});
    const photos = state.photos ??= new Map(), id = url.searchParams.get('id') ?? '';
    if (req.method === 'POST') { photos.set(body.id, body.box); return send(201); }
    if (req.method === 'DELETE') { for (const one of id.slice(4, -1).split(',')) photos.delete(one); return send(204); }
    return send(200, id ? [{ box: photos.get(id.slice(3)) }] : [...photos.keys()].map(id => ({ id })));
  }
  if (req.method === 'GET') return send(200, state.row ? [state.row] : []);
  if (req.method === 'POST') { state.row = body; return send(201); }
  if (state.race) { state.race = false; state.row = { ...state.row, version: state.row.version + 1 }; }
  if (url.searchParams.get('version') !== `eq.${state.row.version}`) return send(200, []);
  state.row = { ...state.row, ...body };
  send(200, [{ version: state.row.version }]);
}
async function device(t, site) {
  const { browserContextId } = await send('Target.createBrowserContext');
  t.after(() => send('Target.disposeBrowserContext', { browserContextId }));
  const tab = async () => {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const cdp = (method, params) => send(method, params, sessionId), errors = [];
    listeners.set(sessionId, m => {
      if (m.method === 'Page.javascriptDialogOpening') cdp('Page.handleJavaScriptDialog', { accept: true });
      if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description);
    });
    await cdp('Page.enable'); await cdp('Runtime.enable');
    await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `(${pageTools})()` });
    const run = async (fn, ...args) => {
      const r = await cdp('Runtime.evaluate', { expression: `(${fn})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true, userGesture: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
      return r.result.value;
    };
    const ready = async () => {
      for (const end = Date.now() + 25000; Date.now() < end; await sleep(25))
        if (await run(() => location.href !== 'about:blank' && !!document.querySelector('#view > *')).catch(() => false)) return;
      throw new Error('Laci tidak terbuka');
    };
    const open = async () => { await cdp('Page.navigate', { url: site.url }); await ready(); };
    await open();
    return { run, cdp, errors, open, ready, browserContextId };
  };
  return { tab };
}
async function laci(t) {
  const site = await serve(t), dev = await device(t, site), tab = await dev.tab();
  return { site, dev, tab, run: tab.run };
}
// Chrome butuh beberapa milidetik untuk menyalurkan localStorage ke tab lain. Manusia tidak secepat itu, skrip ini iya.
const arrived = async (from, to) => to.run(want => T.wait(() => ['laci-open', 'laci-vault'].every(k => (localStorage[k] ?? null) === want[k]), 'tulisan tab lain sampai'),
  await from.run(() => ({ 'laci-open': localStorage['laci-open'] ?? null, 'laci-vault': localStorage['laci-vault'] ?? null })));
const e2e = (name, fn) => test(name, { timeout: 90_000 }, fn);

describe('Laci di browser', { concurrency: 4 }, () => {
// ---------- alur utama ----------
e2e('tugas: tambah cepat, centang, dan tetap ada setelah dimuat ulang', async t => {
  const { tab, run } = await laci(t);
  await run(async () => { await T.fill({ title: 'Beli beras' }); await T.click('Tambah'); await T.click('Selesai: Beli beras'); });
  await tab.open();
  const [task] = await run(() => T.stored());
  assert.equal(task.title, 'Beli beras');
  assert.ok(task.done > 0);
  assert.equal(await run(() => document.querySelector('.row.done .title').textContent), 'Beli beras');
  assert.deepEqual(tab.errors, []);
});

e2e('tugas kosong tidak ditambahkan', async t => {
  const { run } = await laci(t);
  await run(async () => { await T.fill({ title: '   ' }); await T.click('Tambah'); });
  assert.deepEqual(await run(() => T.stored()), []);
});

e2e('tugas berulang pindah ke tanggal berikutnya dan bisa diurungkan', async t => {
  const { run } = await laci(t);
  const [first, moved, back] = await run(async () => {
    await T.add('Tugas', 'Tambah tugas', { title: 'Siram tanaman', repeat: 'Harian' });
    const due = () => T.stored()[0].due, first = due();
    await T.click('Selesai: Siram tanaman'); const moved = due();
    await T.click('Urungkan'); return [first, moved, due()];
  });
  assert.equal(new Date(moved) - new Date(first), 86_400_000);
  assert.equal(back, first);
});

e2e('tugas berulang yang belum waktunya tidak bisa dicentang, jadi jadwalnya tidak melompat', async t => {
  const { tab, run } = await laci(t);
  const r = await run(async () => {
    await T.add('Tugas', 'Tambah tugas', { title: 'Siram tanaman', repeat: 'Harian' });
    await T.click('Selesai: Siram tanaman'); const once = T.stored()[0].due;
    await T.wait(() => !document.querySelector('.ticked'), 'gerak centang selesai');
    await T.click('Selesai: Siram tanaman'); await T.sees('Belum waktunya');
    return { same: T.stored()[0].due === once, done: !!T.stored()[0].done, checked: document.querySelector('.tick input').checked };
  });
  assert.deepEqual(r, { same: true, done: false, checked: false });
  assert.deepEqual(tab.errors, []);
});

e2e('catatan dibuka untuk dibaca, baru diubah lewat tombol Ubah', async t => {
  const { tab, run } = await laci(t);
  const body = Array.from({ length: 80 }, (_, i) => `Baris ${i}`).join('\n');
  await run(body => { localStorage['laci-open'] = JSON.stringify({ items: [{ id: 'n', type: 'note', title: 'Soto', label: 'Resep', body, updated: 1 }], deleted: {}, labels: ['Resep'], lastBackup: Date.now() }); }, body);
  await tab.open();
  const r = await run(async () => {
    await T.click('Catatan'); (await T.find('Soto')).click();
    const d = document.querySelector('dialog');
    const read = { fields: d.querySelectorAll('input,textarea,select').length, body: d.querySelector('p').textContent, top: d.scrollTop, long: d.scrollHeight > d.clientHeight };
    await T.click('Ubah'); const form = d.querySelector('h2').textContent;
    await T.fill({ body: 'pendek' }); await T.click('Simpan'); await T.closed();
    (await T.find('Soto')).click(); const after = d.querySelector('p').textContent;
    await T.click('Tutup'); await T.closed();
    await T.wait(() => document.activeElement.dataset.k === 'on', 'fokus kembali ke kartunya');
    return { read, form, after };
  });
  assert.deepEqual(r, { read: { fields: 0, body, top: 0, long: true }, form: 'Ubah catatan', after: 'pendek' });
  assert.deepEqual(tab.errors, []);
});

e2e('HP: satu kolom cari di setiap bagian, tidak menutupi Pengaturan, dan tombol + tetap di barisnya saat menggulir', async t => {
  const { tab, run } = await laci(t);
  await run(() => { localStorage['laci-open'] = JSON.stringify({ items: Array.from({ length: 60 }, (_, n) => ({ id: 'i' + n, type: ['task', 'note', 'comic'][n % 3], title: 'Butir ' + n, due: '', status: 'Dibaca', updated: n + 1 })), deleted: {}, labels: [], lastBackup: Date.now() }); });
  await tab.cdp('Emulation.setDeviceMetricsOverride', { width: 360, height: 640, deviceScaleFactor: 1, mobile: true });
  await tab.cdp('Page.bringToFront');
  await tab.open();
  for (const page of ['Hari ini', 'Tugas', 'Catatan', 'Komik', 'Password', 'Pengaturan']) {
    const r = await run(async page => {
      await T.click(page);
      const box = [...document.querySelectorAll('input[type=search]')].filter(e => e.checkVisibility()), gear = document.querySelector('#settings').getBoundingClientRect(), a = box[0].getBoundingClientRect();
      return { fields: box.length, top: a.top, clear: a.right <= gear.left && document.querySelector('#view header').getBoundingClientRect().top >= gear.bottom };
    }, page);
    assert.deepEqual(r, { fields: 1, top: 16, clear: true }, page);
  }
  for (const width of [320, 360, 390]) {
    await tab.cdp('Emulation.setDeviceMetricsOverride', { width, height: 640, deviceScaleFactor: 1, mobile: true });
    const r = await run(async () => {
      await T.click('Hari ini');
      const h1 = document.querySelector('h1'), date = h1.querySelector('.tanggal'), text = document.createRange();
      date.textContent = '30 September'; text.selectNodeContents(date);
      const box = text.getBoundingClientRect(), day = document.createRange(); day.selectNode(h1.firstChild);
      return { below: box.top > day.getBoundingClientRect().top + 15, lines: text.getClientRects().length, clear: document.querySelector('#view header').getBoundingClientRect().right - box.right >= 122 };
    });
    assert.deepEqual(r, { below: true, lines: 1, clear: true }, `tanggal di lebar ${width}`);
  }
  // Setelah digulir, cari, tambah, dan Pengaturan tetap sebaris di atas, tidak bertumpuk, dan bisa ditekan.
  for (const page of ['Tugas', 'Catatan', 'Komik']) for (const width of [320, 390]) {
    await tab.cdp('Emulation.setDeviceMetricsOverride', { width, height: 640, deviceScaleFactor: 1, mobile: true });
    const r = await run(async page => {
      await T.click(page); scrollTo(0, 300); await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const all = ['[data-k=find]', '[data-k=add]', '#settings'].map(s => document.querySelector(s)), at = all.map(e => e.getBoundingClientRect());
      return { scrolled: scrollY > 100, middle: at.map(b => Math.round(b.top + b.height / 2)), apart: at[0].right <= at[1].left && at[1].right <= at[2].left, free: all.every((e, n) => e.contains(document.elementFromPoint(at[n].x + at[n].width / 2, at[n].y + at[n].height / 2))) };
    }, page);
    assert.deepEqual(r, { scrolled: true, middle: [38, 38, 38], apart: true, free: true }, `${page} di lebar ${width}`);
  }
});

const seed = (run, items, labels = []) => run((items, labels) => {
  const day = n => { const d = new Date(); d.setDate(d.getDate() + n); return d.toLocaleDateString('sv'); };
  localStorage['laci-open'] = JSON.stringify({ items: items.map((i, n) => ({ id: 'i' + n, updated: n + 1, ...i, ...('in' in i && { due: day(i.in) }) })), deleted: {}, labels, lastBackup: Date.now() });
}, items, labels);
const holdOn = (run, title) => run(async title => { (await T.find(title)).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); return [...document.querySelectorAll('dialog button')].map(b => b.textContent); }, title);
const dayFrom = n => { const d = new Date(); d.setDate(d.getDate() + n); return d.toLocaleDateString('sv'); };

e2e('Hari ini: tanggal dibaca dari ketikan, bisa dibatalkan, dan yang selesai terlipat', async t => {
  const { tab, run } = await laci(t);
  const r = await run(async () => {
    await T.fill({ title: 'Beli beras besok' }); await T.click('Tambah'); await T.sees('dijadwalkan');
    const read = { ...T.stored()[0] };
    await T.click('Bukan tanggal'); const back = { ...T.stored()[0] };
    await T.click('Selesai: Beli beras besok'); await T.sees('Beres. Tidak ada lagi tugas untuk hari ini.');
    return { read: [read.title, read.due], back: [back.title, back.due], count: T.stored().length, folded: !document.querySelector('.done').checkVisibility(), fold: document.querySelector('summary').textContent };
  });
  assert.deepEqual(r, { read: ['Beli beras', dayFrom(1)], back: ['Beli beras besok', dayFrom(0)], count: 1, folded: true, fold: 'Selesai (1)' });
  assert.deepEqual(tab.errors, []);
});

e2e('formulir tugas membaca tanggal dari judul, beberapa hari jadi beberapa tugas, dan pilihan sendiri menang', async t => {
  const { tab, run } = await laci(t);
  const r = await run(async () => {
    const face = () => document.querySelector('.date span').textContent, saved = () => T.stored().map(i => [i.title, i.due, i.repeat ?? '', i.note ?? '']);
    const d = n => { const x = new Date(); x.setDate(x.getDate() + n); return x.toLocaleDateString('sv'); };
    await T.click('Tugas'); await T.click('Tambah tugas'); await T.fill({ title: 'besok ulangan mtk', note: 'Bab 3' });
    const seen = face(); await T.click('Simpan'); await T.closed();
    const first = saved()[0]; const right = [d(1), d(7)];
    await T.click('Tambah tugas'); await T.fill({ title: 'gym tiap senin kamis' }); await T.click('Simpan'); await T.closed();
    const days = T.stored().slice(1).map(i => [i.title, new Date(i.due + 'T00:00').getDay(), i.repeat, i.anchor === i.due]).sort((a, b) => a[1] - b[1]);
    await T.click('Bukan tanggal'); const undone = saved().slice(1);
    await T.click('Tambah tugas'); await T.click('7 hari lagi'); await T.fill({ title: 'Baca buku besok' }); await T.click('Simpan'); await T.closed();
    return { seen, first, right, days, undone, own: saved().at(-1) };
  });
  assert.notEqual(r.seen, 'Pilih tanggal');
  assert.deepEqual(r.first, ['ulangan mtk', r.right[0], '', 'Bab 3']);
  assert.deepEqual(r.days, [['gym', 1, 'Mingguan', true], ['gym', 4, 'Mingguan', true]]);
  assert.deepEqual(r.undone, [['gym tiap senin kamis', '', '', '']]);
  assert.deepEqual(r.own.slice(0, 2), ['Baca buku besok', r.right[1]]);
  assert.deepEqual(tab.errors, []);
});

e2e('tugas yang sangat banyak dipotong dulu, lalu bisa ditampilkan semua', async t => {
  const { tab, run } = await laci(t);
  await seed(run, Array.from({ length: 60 }, (_, n) => ({ type: 'task', title: 'Butir ' + n, due: '' })));
  await tab.open();
  const count = () => run(() => document.querySelectorAll('#view .row').length);
  await run(() => T.click('Tugas'));
  assert.equal(await count(), 20);
  await run(() => T.click('Tampilkan 40 lainnya'));
  assert.equal(await count(), 60);
  assert.ok(await run(() => document.activeElement.matches('.open')));
});

e2e('sampul komik: gambar sendiri dikecilkan, tersimpan, bisa dihapus, dan file rusak ditolak', async t => {
  const { tab, run } = await laci(t);
  const r = await run(async () => {
    const pick = async blob => { const d = new DataTransfer(), i = document.querySelector('#f-cover'); d.items.add(new File([blob], 'a.png')); i.files = d.files; i.dispatchEvent(new Event('change')); };
    await T.click('Komik'); await T.click('Tambah komik'); await T.fill({ title: 'Akira' });
    await pick(new Blob(['bukan gambar'])); await T.sees('Gambar tidak bisa dibuka');
    const c = Object.assign(document.createElement('canvas'), { width: 1200, height: 900 }); c.getContext('2d').fillRect(0, 0, 900, 900);
    await pick(await new Promise(r => c.toBlob(r))); await T.wait(() => document.querySelector('.preview img'), 'pratinjau');
    await T.click('Simpan'); await T.closed();
    const image = document.querySelector('.cover img'); await image.decode();
    const out = { size: [image.naturalWidth, image.naturalHeight], small: T.stored()[0].cover.length < 60000 };
    await T.open('Akira'); await T.click('Hapus gambar'); await T.click('Simpan'); await T.closed();
    return { ...out, gone: T.stored()[0].cover, image: !!document.querySelector('.cover img') };
  });
  assert.deepEqual(r, { size: [240, 360], small: true, gone: '', image: false });
  assert.deepEqual(tab.errors, []);
});

e2e('tugas terlambat dipindah sekaligus ke hari ini, tugas berulang tetap di hari ulangannya', async t => {
  const { tab, run } = await laci(t);
  await seed(run, [{ type: 'task', title: 'A', in: -3 }, { type: 'task', title: 'B', in: -2, repeat: 'Mingguan' }, { type: 'task', title: 'C', in: 2 }]);
  await tab.open();
  const dues = () => run(() => T.stored().sort((a, b) => a.title < b.title ? -1 : 1).map(i => i.due));
  const click = text => run(text => T.click(text), text);
  await click('Tugas'); await click('Pindah ke hari ini');
  assert.deepEqual(await dues(), [dayFrom(0), dayFrom(0), dayFrom(2)]);
  await click('Urungkan');
  assert.deepEqual(await dues(), [dayFrom(-3), dayFrom(-2), dayFrom(2)]);
  await click('Pindah ke hari ini'); await click('Selesai: B');
  assert.deepEqual(await dues(), [dayFrom(0), dayFrom(5), dayFrom(2)]);
  // Tugas dan Komik juga punya menu tahan.
  assert.deepEqual(await holdOn(run, 'A'), ['Pindah ke besok', 'Pindah ke 7 hari lagi', 'Tambah ke kalender', 'Hapus', 'Batal']);
  await click('Pindah ke besok'); await run(() => T.closed());
  assert.equal((await dues())[0], dayFrom(1));
  assert.deepEqual(tab.errors, []);
});

e2e('komik: garis kemajuan, dan status diganti lewat menu tahan', async t => {
  const { tab, run } = await laci(t);
  await seed(run, [{ type: 'comic', title: 'A', status: 'Dibaca', chapter: 50, total: 100 }, { type: 'comic', title: 'B', status: 'Dibaca', chapter: 5 }]);
  await tab.open();
  await run(() => T.click('Komik'));
  assert.deepEqual(await run(() => [...document.querySelectorAll('.bar i')].map(b => b.style.transform)), ['scaleX(0.5)']);
  assert.deepEqual(await holdOn(run, 'A'), ['Tandai Rencana', 'Tandai Jeda', 'Tandai Tamat', 'Tandai Berhenti', 'Hapus', 'Batal']);
  const status = () => run(() => T.stored().find(i => i.title === 'A').status);
  await run(async () => { await T.click('Tandai Jeda'); await T.closed(); });
  assert.equal(await status(), 'Jeda');
  await run(() => T.click('Urungkan'));
  assert.equal(await status(), 'Dibaca');
  assert.deepEqual(tab.errors, []);
});

e2e('catatan: daftar centang dibuat, dicentang, ditambah, dan dikosongkan', async t => {
  const { tab, run } = await laci(t);
  await seed(run, [{ type: 'note', title: 'Belanja', body: 'Telur\nKopi' }]);
  await tab.open();
  const r = await run(async () => {
    const body = () => T.stored()[0].body, out = [];
    await T.click('Catatan'); (await T.find('Belanja')).click();
    await T.click('Jadikan daftar'); out.push(body());
    document.querySelectorAll('.checks input')[1].click(); out.push(body());
    await T.click('Ubah'); await T.fill({ body: body() + '\nGula' }); await T.click('Simpan'); await T.closed(); out.push(body());
    (await T.find('Belanja')).click(); await T.click('Kosongkan'); out.push(body());
    await T.click('Urungkan'); out.push(body()); await T.closed();
    // Tab lain mengubah isinya selagi terbuka: baris yang salah tidak tercentang.
    (await T.find('Belanja')).click();
    const now = JSON.parse(localStorage['laci-open']); now.items[0].body = '☐ Roti\n☐ Teh'; now.items[0].updated += 1000;
    dispatchEvent(new StorageEvent('storage', { key: 'laci-open', newValue: JSON.stringify(now) }));
    document.querySelector('.checks input').click(); out.push(document.querySelector('.checks').innerText.replace(/\s+/g, ' '), document.querySelectorAll('.checks :checked').length);
    return out;
  });
  assert.deepEqual(r, ['☐ Telur\n☐ Kopi', '☐ Telur\n☑ Kopi', '☐ Telur\n☑ Kopi\n☐ Gula', '☐ Telur\n☐ Kopi\n☐ Gula', '☐ Telur\n☑ Kopi\n☐ Gula', 'Roti Teh', 0]);
  assert.deepEqual(tab.errors, []);
});

e2e('Password: dilihat saat mengetik, dicari di tempat, yang kembar dan pendek ditandai', async t => {
  const { tab, run } = await laci(t);
  const r = await run(async m => {
    await T.create(m); await T.click('Kunci'); await T.wait(() => document.querySelector('#lock').hidden);
    const old = await T.wait(() => document.querySelector('[name=old]')), types = [old.type];
    await T.click('Lihat'); types.push(old.type); await T.click('Tutup'); types.push(old.type);
    await T.unlock(m);
    for (const [title, secret] of [['Surel', 'sama-persis-panjang'], ['Toko', 'sama-persis-panjang'], ['Bank', 'pendek'], ['Kampus', 'cukup-panjang-dan-beda']]) await T.add('Password', 'Tambah password', { title, secret });
    const marks = [...document.querySelectorAll('.row')].map(r => [r.querySelector('.title').textContent, r.querySelector('.late')?.textContent ?? '']);
    const find = document.querySelector('[data-k=find]'); find.value = 'kampus'; find.dispatchEvent(new Event('input', { bubbles: true }));
    return { types, marks, found: [...document.querySelectorAll('#view .title')].map(e => e.textContent), open: localStorage['laci-open']?.includes('Surel') ?? false };
  }, MASTER);
  assert.deepEqual(r, { types: ['password', 'text', 'password'], marks: [['Bank', 'Terlalu pendek, kurang dari 12 karakter'], ['Kampus', ''], ['Surel', 'Sama dengan Toko'], ['Toko', 'Sama dengan Surel']], found: ['Kampus'], open: false });
  assert.deepEqual(tab.errors, []);
});

e2e('Password: 10 per halaman, yang perlu diganti disaring, dihapus lewat menu, dan menunya tertutup saat terkunci', async t => {
  const { tab, run } = await laci(t);
  const r = await run(async m => {
    await T.create(m);
    for (let n = 11; n < 23; n++) await T.add('Password', 'Tambah password', { title: `Akun ${n}`, user: 'saya', secret: n < 13 ? 'pendek' + n : `cukup-panjang-nomor-${n}` });
    const titles = () => [...document.querySelectorAll('#view .title')].map(e => e.textContent), type = text => { const find = document.querySelector('[data-k=find]'); find.value = text; find.dispatchEvent(new Event('input', { bubbles: true })); };
    const out = { landed: titles() };
    await T.click('Halaman 1'); out.first = titles().length;
    await T.click('Perlu diganti'); out.weak = titles();
    type('12'); out.both = titles(); type('');
    await T.click('Pilihan untuk Akun 11'); out.menu = [...document.querySelectorAll('dialog button')].filter(b => b.checkVisibility()).map(b => b.textContent);
    await T.click('Hapus'); await T.sees('"Akun 11" dihapus.'); out.left = titles();
    await T.click('Urungkan'); await T.wait(() => titles().length === 2); out.back = titles();
    await T.add('Password', 'Tambah password', { title: 'Akun 10', secret: 'cukup-panjang-nomor-10' }); out.added = titles()[0];
    scrollTo(0, 400); out.find = document.querySelector('.find').getBoundingClientRect().top; scrollTo(0, 0);
    await T.click('Pilihan untuk Akun 10'); document.querySelector('#lock').click(); await T.wait(() => document.querySelector('#lock').hidden);
    return { ...out, open: document.querySelector('dialog').open, seen: !await T.wait(() => !document.body.innerText.includes('Akun 1')) };
  }, MASTER);
  assert.deepEqual(r, { landed: ['Akun 21', 'Akun 22'], first: 10, weak: ['Akun 11', 'Akun 12'], both: ['Akun 12'], menu: ['Hapus', 'Batal'], left: ['Akun 12'], back: ['Akun 11', 'Akun 12'], added: 'Akun 10', find: 12, open: false, seen: false });
  assert.deepEqual(tab.errors, []);
});

e2e('Password di HP: salin dan buka situs disatukan di menu titik tiga, di PC tetap di barisnya', async t => {
  const { tab, run } = await laci(t);
  await run(async m => {
    await T.create(m); window.open = (...a) => { T.opened = a; };
    await T.add('Password', 'Tambah password', { title: 'Bank', user: 'saya', secret: 'rahasia-yang-panjang', url: 'contoh.com' });
    await T.add('Password', 'Tambah password', { title: 'Forum', secret: 'rahasia-lain-panjang' });
  }, MASTER);
  const look = () => run(async () => {
    const shown = at => [...document.querySelectorAll(at)].filter(e => e.checkVisibility()).map(e => e.textContent), menu = async title => { await T.click(`Pilihan untuk ${title}`); const names = shown('dialog button'); await T.click('Batal'); await T.closed(); return names; };
    return { row: shown('.row button:not(.open, .more), .row a'), bank: await menu('Bank'), forum: await menu('Forum') };
  });
  await tab.cdp('Emulation.setDeviceMetricsOverride', { width: 1200, height: 800, deviceScaleFactor: 1, mobile: false });
  assert.deepEqual(await look(), { row: ['Buka', 'Salin user', 'Salin password', 'Salin password'], bank: ['Hapus', 'Batal'], forum: ['Hapus', 'Batal'] });
  await tab.cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  assert.deepEqual(await look(), { row: [], bank: ['Salin password', 'Salin user', 'Buka situs', 'Hapus', 'Batal'], forum: ['Salin password', 'Hapus', 'Batal'] });
  const r = await run(async () => {
    for (const name of ['Salin user', 'Salin password', 'Buka situs']) { await T.click('Pilihan untuk Bank'); await T.click(name); await T.closed(); }
    return [T.copied, T.opened];
  });
  assert.deepEqual(r, [['saya', 'rahasia-yang-panjang'], ['https://contoh.com/', '_blank', 'noopener']]);
  assert.deepEqual(tab.errors, []);
});

e2e('pintasan ikon membuka formulirnya sekali, juga saat Laci sudah terbuka', async t => {
  const { tab, run, site } = await laci(t);
  await run(() => { location.hash = '#tambah-note'; });
  assert.equal(await run(() => T.wait(() => document.querySelector('dialog[open] h2')?.textContent, 'formulir')), 'Tambah catatan');
  await tab.cdp('Page.navigate', { url: 'about:blank' }); await tab.cdp('Page.navigate', { url: site.url + '#tambah-task' }); await tab.ready();
  assert.equal(await run(() => T.wait(() => document.querySelector('dialog[open] h2')?.textContent, 'formulir')), 'Tambah tugas');
  assert.equal(await run(() => location.hash), '');
  const { shortcuts } = JSON.parse(readFileSync(join(import.meta.dirname, 'manifest.webmanifest'), 'utf8'));
  assert.equal(shortcuts.length, 3);
  assert.deepEqual(tab.errors, []);
});

e2e('tugas ke kalender: tautan Google dan file .ics, dibuka lewat tombol pilihan', async t => {
  const { tab, run } = await laci(t);
  await seed(run, [{ type: 'task', title: 'Bayar kos', in: 1, repeat: 'Mingguan' }]);
  await tab.open();
  const r = await run(async () => {
    const opened = [], files = [];
    window.open = url => { opened.push(url); };
    URL.createObjectURL = blob => { files.push(blob); return '#'; };
    HTMLAnchorElement.prototype.click = function () { files.push(this.download); };
    const go = async where => { await T.click('Pilihan untuk Bayar kos'); await T.click('Tambah ke kalender'); await T.fill({ time: '19:30', where }); await T.click('Tambahkan'); await T.closed(); };
    await T.click('Tugas'); await go('Google Kalender'); await go('Kalender lain (file .ics)');
    return { opened, ics: await files[0].text(), name: files[1] };
  });
  const url = new URL(r.opened[0]), start = `${dayFrom(1).replaceAll('-', '')}T193000`;
  assert.equal(r.opened.length, 1);
  assert.deepEqual([url.host, url.searchParams.get('text'), url.searchParams.get('dates').split('/')[0], url.searchParams.get('recur')], ['calendar.google.com', 'Bayar kos', start, 'RRULE:FREQ=WEEKLY']);
  assert.ok(r.ics.includes(`DTSTART:${start}\r\n`));
  assert.equal(r.name, 'laci-tugas.ics');
  assert.deepEqual(tab.errors, []);
});

e2e('komik diurutkan dari yang terakhir dibaca, dan barisnya diam saat +1 ditekan berkali-kali', async t => {
  const { tab, run } = await laci(t);
  await seed(run, ['A', 'B', 'C'].map(title => ({ type: 'comic', title, status: 'Dibaca', chapter: 1 })));
  await tab.open();
  const r = await run(async () => {
    const titles = () => [...document.querySelectorAll('#view .title')].map(e => e.textContent).join(''), out = [];
    await T.click('Komik'); out.push(titles());
    const sort = document.querySelector('.sort select'); sort.value = '1'; sort.dispatchEvent(new Event('change')); out.push(titles());
    await T.click('Tambah satu chapter A'); await T.click('Tambah satu chapter A'); out.push(titles());
    await T.click('Tugas'); await T.click('Komik'); out.push(titles());
    // Mengganti status bukan membaca.
    await T.open('B'); await T.fill({ status: 'Jeda' }); await T.click('Simpan'); await T.closed();
    await T.click('Hari ini'); out.push(titles());
    await T.add('Komik', 'Tambah komik', { title: 'Z', chapter: 1 }); out.push(titles());
    return out;
  });
  await tab.open();
  r.push(await run(async () => { await T.click('Komik'); return [...document.querySelectorAll('#view .title')].map(e => e.textContent).join(''); }));
  assert.deepEqual(r.slice(0, 5), ['ABC', 'CBA', 'CBA', 'ACB', 'AC']);
  assert.equal(r[5][0], 'Z'); assert.equal(r[6][0], 'Z');
  assert.deepEqual(tab.errors, []);
});

e2e('backup otomatis: file ikut berubah, berhenti saat terkunci, lanjut setelah dimuat ulang, dan kegagalan diberitahukan', async t => {
  const { tab, run } = await laci(t);
  // Pemilih file asli tidak bisa ditekan dari tes, jadi diganti file sungguhan di penyimpanan milik halaman.
  const picker = () => run(() => { globalThis.showSaveFilePicker = async () => (await navigator.storage.getDirectory()).getFileHandle('auto.json', { create: true }); });
  const text = () => run(async () => (await (await (await navigator.storage.getDirectory()).getFileHandle('auto.json')).getFile()).text());
  const titles = async () => (await openVault(await text(), MASTER)).data.items.map(i => i.title).sort();
  const until = async want => { let got; for (let n = 0; n < 40; n++) { got = await titles().catch(e => e.message); if (String(got) === String(want)) return; await sleep(100); } assert.deepEqual(got, want); };
  await picker();
  await run(async m => { await T.create(m); await T.add('Password', 'Tambah password', { title: 'Surel', secret: 'x' }); await T.click('Pengaturan'); await T.click('Pilih file'); await T.sees('Backup otomatis aktif.'); }, MASTER);
  await until(['Surel']);
  assert.ok(await run(() => JSON.parse(localStorage['laci-open']).lastBackup > 0));
  const quick = title => run(async title => { await T.click('Hari ini'); await T.fill({ title }); await T.click('Tambah'); }, title);
  await quick('Satu'); await until(['Satu', 'Surel']);
  await run(async () => { await T.click('Kunci'); await T.wait(() => document.querySelector('#lock').hidden); });
  await quick('Dua'); await sleep(300);
  assert.deepEqual(await titles(), ['Satu', 'Surel']);
  await tab.open();
  await run(m => T.unlock(m), MASTER);
  await until(['Dua', 'Satu', 'Surel']);
  await run(() => { FileSystemFileHandle.prototype.createWritable = async () => { throw new DOMException('hilang', 'NotFoundError'); }; });
  await quick('Tiga');
  await run(() => T.sees('Backup otomatis gagal.'));
  assert.equal(await run(() => T.stored().length), 3);
  await run(async () => { await T.click('Atur'); await T.sees('Backup otomatis terakhir gagal.'); await T.click('Hentikan'); await T.sees('dihentikan'); });
  await tab.open();
  assert.equal(await run(async () => { await T.click('Pengaturan'); document.querySelector('[data-k=sauto]').click(); await T.sees('Pilih satu file baru'); return true; }), true);
  assert.deepEqual(tab.errors, []);
});

e2e('iPhone di Safari: diberi tahu cara memasang, dan tidak lagi setelah terpasang', async t => {
  const { tab, run } = await laci(t);
  const as = async standalone => { const { identifier } = await tab.cdp('Page.addScriptToEvaluateOnNewDocument', { source: `Object.defineProperty(Navigator.prototype, 'standalone', { value: ${standalone}, configurable: true })` }); await tab.open(); return identifier; };
  const id = await as(false);
  await run(async () => { await T.sees('Safari bisa menghapus data Laci'); await T.click('Cegah'); });
  assert.equal(await run(() => document.querySelectorAll('dialog li').length), 3); // belum ada data, jadi tidak perlu backup
  await run(async () => { await T.click('Tutup'); await T.closed(); await T.fill({ title: 'Satu' }); await T.click('Tambah'); await T.click('Pengaturan'); await T.click('Lihat caranya'); });
  assert.equal(await run(() => document.querySelectorAll('dialog li').length), 5);
  await run(async () => { await T.click('Tutup'); await T.closed(); });
  await tab.cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier: id });
  await as(true);
  assert.equal(await run(() => document.querySelector('#remind').textContent.includes('Safari')), false);
  assert.deepEqual(tab.errors, []);
});

e2e('impor password dari Chrome: terenkripsi, tidak digandakan, dan file yang salah ditolak', async t => {
  const { tab, run } = await laci(t);
  const load = (name, text) => run(async (name, text) => {
    await T.click('Pengaturan'); await T.click('Impor dari browser');
    const files = new DataTransfer(), input = await T.wait(() => document.querySelector('dialog [name=file]'));
    files.items.add(new File([text], name)); input.files = files.files;
    await T.click('Impor');
  }, name, text);
  await run(m => T.create(m), MASTER);
  await load('salah.csv', 'a,b\n1,2');
  await run(async () => { await T.sees('bukan ekspor password'); await T.click('Batal'); await T.closed(); });
  const csv = 'name,url,username,password,note\ncontoh.com,https://contoh.com/masuk,budi,"a,""b",\nToko,,siti,rahasia,catatan\n';
  await load('sandi.csv', csv); await run(() => T.sees('2 password diimpor.'));
  await load('sandi.csv', csv); await run(() => T.sees('0 password diimpor, 2 sudah ada.'));
  const { items } = (await openVault(await run(() => localStorage['laci-vault']), MASTER)).data;
  assert.deepEqual(items.map(i => [i.title, i.user, i.secret]).sort(), [['Toko', 'siti', 'rahasia'], ['contoh.com', 'budi', 'a,"b']]);
  assert.equal(await run(() => (localStorage['laci-open'] ?? '').includes('rahasia')), false);
  assert.deepEqual(tab.errors, []);
});

// ---------- sinkron ----------
const ACCOUNT = 'kata-sandi-akun';
async function pair(t) {
  const site = await serve(t); site.account = ACCOUNT;
  const [a, b] = await Promise.all([1, 2].map(async () => (await device(t, site)).tab()));
  const connect = (d, master = MASTER, account = ACCOUNT) => d.run(async (account, master) => { await T.click('Pengaturan'); await T.click(document.body.innerText.includes('Hubungkan lagi') ? 'Hubungkan lagi' : 'Hubungkan'); await T.fill({ email: 'uji@contoh.com', account, master }); await T.click('Hubungkan'); }, account, master);
  const linked = d => d.run(async () => { await T.closed(); await T.sees('Terhubung sebagai uji@contoh.com'); });
  const nudge = d => d.run(() => { dispatchEvent(new Event('online')); });
  const has = async (d, want) => { for (let n = 0; n < 8; n++) { await nudge(d); await sleep(100); const ok = await d.run(async want => { for (let i = 0; i < 100; i++) { if (T.stored().map(i => i.title).sort().join() === want) return true; await new Promise(r => setTimeout(r, 25)); } return false; }, want.join()); if (ok) return; } assert.deepEqual(await d.run(() => T.stored().map(i => i.title).sort()), want); };
  const sent = async d => { await d.run(() => T.wait(() => !localStorage['laci-ubah'], 'terkirim')); };
  const quick = (d, title) => d.run(async title => { await T.click('Hari ini'); await T.fill({ title }); await T.click('Tambah'); }, title);
  const lock = d => d.run(async () => { await T.click('Kunci'); await T.wait(() => document.querySelector('#lock').hidden); });
  const secrets = async (d, master = MASTER) => (await openVault(await d.run(() => localStorage['laci-vault']), master)).data.items.map(i => `${i.title}=${i.secret}`).sort();
  return { site, a, b, connect, linked, has, sent, quick, lock, secrets, nudge };
}

e2e('sinkron: dua perangkat berisi sama, juga saat terkunci, dan server tidak pernah melihat isinya', async t => {
  const { site, a, b, connect, linked, has, sent, quick, lock, secrets, nudge } = await pair(t);
  await a.run(async m => { await T.create(m); await T.add('Password', 'Tambah password', { title: 'Surel', secret: 'rahasia-a' }); }, MASTER);
  await quick(a, 'Dari A');
  await quick(b, 'Dari B'); // perangkat kedua sudah berisi, dan belum punya master password
  await connect(b); await b.run(async () => { await T.sees('Akun ini masih kosong'); await T.click('Batal'); });
  await connect(a, MASTER, 'salah-sekali'); await a.run(async () => { await T.sees('Email atau kata sandi akun salah.'); await T.click('Batal'); });
  await connect(a); await linked(a);
  await connect(b, 'master yang keliru'); await b.run(async () => { await T.sees('Master password salah'); await T.click('Batal'); });
  await connect(b); await linked(b);
  await has(a, ['Dari A', 'Dari B']); await has(b, ['Dari A', 'Dari B']);
  assert.deepEqual(await secrets(b), ['Surel=rahasia-a']);
  // Terkunci di kedua sisi: tugas tetap tersinkron.
  await sent(a); await sent(b); await lock(a); await lock(b);
  await quick(a, 'Saat terkunci'); await has(b, ['Dari A', 'Dari B', 'Saat terkunci']);
  // Hapusan ikut, tidak hidup lagi.
  await b.run(async () => { await T.click('Tugas'); await T.open('Dari A'); await T.click('Hapus'); });
  await has(a, ['Dari B', 'Saat terkunci']);
  // Password berubah di kedua sisi, satu sisi terkunci saat menerima.
  await a.run(async m => { await T.unlock(m); await T.add('Password', 'Tambah password', { title: 'Bank', secret: 'rahasia-b' }); }, MASTER); await sent(a);
  await nudge(b); await b.run(want => T.wait(() => localStorage['laci-vault'] === want, 'brankas sampai'), site.row.vault);
  await b.run(m => T.unlock(m), MASTER);
  await b.run(() => T.add('Password', 'Tambah password', { title: 'Toko', secret: 'rahasia-c' })); await sent(b);
  await a.run(() => T.click('Password'));
  for (let n = 0; n < 5 && (await secrets(a)).length < 3; n++) { await nudge(a); await sleep(2200); }
  assert.deepEqual(await secrets(a), ['Bank=rahasia-b', 'Surel=rahasia-a', 'Toko=rahasia-c']);
  // Tidak ada kirim-mengirim tanpa akhir setelah sama.
  await sent(a); await sent(b); await nudge(a); await nudge(b); await sleep(2500);
  const settled = site.row.version; for (let n = 0; n < 2; n++) { await nudge(a); await nudge(b); await sleep(1900); }
  assert.equal(site.row.version, settled);
  for (const word of ['Dari A', 'Surel', 'rahasia', MASTER]) assert.ok(!site.sent.includes(word), word);
  assert.deepEqual([...a.errors, ...b.errors], []);
});

e2e('sinkron: server mati, tabrakan, dan sesi berakhir tidak menghilangkan data', async t => {
  const { site, a, b, connect, linked, has, sent, quick } = await pair(t);
  await a.run(m => T.create(m), MASTER); await connect(a); await linked(a); await connect(b); await linked(b);
  site.mode = 'down'; await quick(a, 'Luring'); await sleep(2200);
  assert.ok(await a.run(() => !!localStorage['laci-ubah']));
  await a.run(async () => { await T.click('Pengaturan'); await T.sees('Server belum terjangkau'); });
  site.mode = 'ok'; site.race = true; await has(b, []); await a.run(() => { dispatchEvent(new Event('online')); });
  await sent(a); await has(b, ['Luring']);
  await a.run(() => { const l = JSON.parse(localStorage['laci-sinkron']); l.expires = 0; localStorage['laci-sinkron'] = JSON.stringify(l); });
  site.expired = true; await quick(a, 'Sesi habis');
  await a.run(async () => { await T.click('Pengaturan'); await T.sees('Login sudah berakhir'); });
  site.expired = false; await a.run(m => T.unlock(m), MASTER).catch(() => {}); await connect(a); await linked(a);
  await has(b, ['Luring', 'Sesi habis']);
  await a.run(async () => { await T.click('Putuskan'); await T.wait(() => !localStorage['laci-sinkron'], 'sinkron putus'); });
  assert.equal(await a.run(() => localStorage['laci-sinkron'] ?? null), null);
  assert.equal(await a.run(() => T.stored().length), 2);
});

e2e('sinkron: master password diganti, perangkat lain ikut, dan password yang belum terkirim tidak hilang', async t => {
  const { site, a, b, connect, linked, sent, secrets, nudge } = await pair(t), NEW = 'kunci baru yang panjang';
  const change = (d, old, fresh) => d.run(async (old, fresh) => { await T.click('Pengaturan'); await T.click('Ganti master password'); await T.fill({ old, fresh, again: fresh }); await T.click('Ganti'); await T.closed(); }, old, fresh);
  await a.run(async m => { await T.create(m); await T.add('Password', 'Tambah password', { title: 'Surel', secret: 'satu' }); }, MASTER);
  await connect(a); await linked(a); await connect(b); await linked(b); await sent(a); await sent(b);
  await b.run(() => { dispatchEvent(new Event('online')); }); await sleep(2200);
  await change(a, MASTER, NEW); await sent(a); await nudge(b);
  await b.run(() => T.wait(() => document.querySelector('#lock').hidden, 'terkunci'));
  await b.run(m => T.unlock(m), NEW);
  await b.run(() => T.click('Tambah password')); await b.run(async () => { await T.click('Batal'); await T.closed(); }); await sent(b);
  // B menyimpan password saat server mati, sementara A mengganti master password lagi.
  await nudge(a); await sleep(2200); await sent(a);
  const third = 'kunci ketiga yang panjang';
  await b.run(() => { globalThis.realFetch = fetch; globalThis.fetch = async () => { throw new TypeError('putus'); }; });
  await b.run(() => T.add('Password', 'Tambah password', { title: 'Baru', secret: 'dua' }));
  await change(a, NEW, third); await sent(a);
  await b.run(() => { globalThis.fetch = realFetch; }); await nudge(b);
  await b.run(async () => { await T.click('Pengaturan'); await T.sees('Hubungkan lagi dengan master password yang baru'); });
  assert.deepEqual(await secrets(b, NEW), ['Baru=dua', 'Surel=satu']);
  await connect(b, third); await linked(b); await sent(b);
  assert.deepEqual(await secrets(b, third), ['Baru=dua', 'Surel=satu']);
  assert.deepEqual((await openVault(site.row.vault, third)).data.items.length, 2);
  assert.deepEqual([...a.errors, ...b.errors], []);
});

e2e('hapus lalu urungkan mengembalikan item', async t => {
  const { run } = await laci(t);
  const [gone, back] = await run(async () => {
    await T.add('Catatan', 'Tambah catatan', { title: 'Resep soto', label: 'Resep', body: 'kunyit' });
    await T.open('Resep soto'); await T.click('Hapus'); const gone = T.stored().length;
    await T.click('Urungkan'); return [gone, T.stored()[0].body];
  });
  assert.equal(gone, 0);
  assert.equal(back, 'kunyit');
});

e2e('pesan tetap bekerja setelah isi dialog diganti selagi pesannya tampil di dalamnya', async t => {
  const { tab, run } = await laci(t);
  await run(async () => {
    await T.add('Catatan', 'Tambah catatan', { title: 'Belanja', body: 'Telur' });
    (await T.find('Belanja')).click(); await T.click('Jadikan daftar'); await T.sees('Dijadikan daftar centang.');
    document.querySelector('.checks input').click(); await T.click('Kosongkan'); await T.sees('Semua centang dikosongkan.');
  });
  assert.deepEqual(tab.errors, []);
});

e2e('pesan tidak ikut terbuang saat dialog dikosongkan sesudah ditutup', async t => {
  const { tab, run } = await laci(t);
  // Terjadi saat dialog kedua ditutup sebelum dialog pertama selesai dikosongkan: pesannya masih di dalam dialog.
  await run(async () => {
    const dialog = document.querySelector('dialog');
    await T.click('Tugas'); await T.click('Tambah tugas');
    const closed = new Promise(r => dialog.addEventListener('close', r, { once: true }));
    dialog.close(); await closed;
    dialog.append(document.querySelector('#toast'));
    await T.wait(() => !dialog.querySelector('form'), 'dialog kosong');
    if (!document.querySelector('#toast')) throw new Error('tempat pesannya hilang');
    await T.click('Hari ini'); await T.fill({ title: 'A' }); await T.click('Tambah'); await T.click('Selesai: A'); await T.sees('Urungkan');
  });
  assert.deepEqual(tab.errors, []);
});

e2e('komik terisi dari tautan atau foto, tanpa menimpa yang diketik sendiri', async t => {
  const site = await serve(t); site.account = 'sandi akun';
  const tab = await (await device(t, site)).tab(), { run } = tab;
  const paste = url => run(url => T.fill({ url }), url), says = text => run(text => T.sees(text), text);
  const form = () => run(() => { const f = document.querySelector('dialog form').elements; return [f.title.value, f.chapter.value, f.cover.value.length > 100]; });
  const fresh = () => run(async () => { document.querySelector('dialog').close(); await T.closed(); await T.click('Tambah komik'); });
  await run(async m => { await T.create(m); await T.click('Komik'); await T.click('Tambah komik'); }, MASTER);
  await paste('situs.com/akira'); await says('Hubungkan sinkron di Pengaturan'); // belum terhubung: tidak ada yang dikirim
  assert.equal(site.asked, undefined);
  await run(async m => { document.querySelector('dialog').close(); await T.closed(); await T.click('Pengaturan'); await T.click('Hubungkan'); await T.fill({ email: 'uji@contoh.com', account: 'sandi akun', master: m }); await T.click('Hubungkan'); await T.closed(); await T.click('Komik'); await T.click('Tambah komik'); }, MASTER);
  const image = await run(() => { const c = Object.assign(document.createElement('canvas'), { width: 60, height: 90 }); c.getContext('2d').fillRect(0, 0, 60, 90); return c.toDataURL().split(',')[1]; });
  site.describe = () => [200, { title: 'Akira Chapter 7', image }];
  await paste('situs.com/akira'); await says('Judul, sampul, dan chapter 7 terisi');
  assert.deepEqual([await form(), site.asked], [['Akira', '7', true], [{ url: 'https://situs.com/akira' }]]);
  site.describe = () => [200, { title: 'Monster', image: '' }]; // tautan lain mengganti isian otomatis
  await paste('situs.com/monster-lain'); await says('Judul terisi');
  assert.deepEqual(await form(), ['Monster', '', false]); // chapter dan sampul Akira tidak tertinggal
  await fresh(); await run(() => T.fill({ title: 'Ketikan saya' }));
  await paste('situs.com/monster'); await says('tidak diubah');
  assert.deepEqual(await form(), ['Ketikan saya', '', false]);
  for (const [answer, text] of [[[422, {}], 'tidak bisa dibaca'], [[502, {}], 'belum terjangkau'], [[200, { title: '', image: '' }], 'tidak ditemukan']]) { await fresh(); site.describe = () => answer; await paste('situs.com/gagal'); await says(text); assert.deepEqual(await form(), ['', '', false]); }
  // Jawaban tautan pertama yang datang terlambat tidak menimpa tautan kedua.
  await fresh(); let first; site.describe = ({ url }) => url.endsWith('pertama') ? new Promise(r => { first = () => r([200, { title: 'Pertama', image }]); }) : [200, { title: 'Kedua', image: '' }];
  await paste('situs.com/pertama'); while (!first) await sleep(20); await paste('situs.com/yang-kedua'); await says('Judul terisi'); first(); await sleep(300);
  assert.deepEqual(await form(), ['Kedua', '', false]);
  // Foto: menjadi sampul juga saat judulnya tidak terbaca.
  const photo = () => run(async () => { const c = Object.assign(document.createElement('canvas'), { width: 1500, height: 2000 }); c.getContext('2d').fillRect(0, 0, 900, 900); const d = new DataTransfer(), i = document.querySelector('dialog .join input[type=file]'); d.items.add(new File([await new Promise(r => c.toBlob(r))], 'a.png')); i.files = d.files; i.dispatchEvent(new Event('change')); });
  await fresh(); site.describe = () => [200, { title: '' }]; await photo(); await says('Judulnya tidak terbaca');
  assert.deepEqual(await form(), ['', '', true]);
  site.describe = () => [200, { title: 'Dari Foto' }]; await photo(); await says('Judul terisi');
  assert.match(site.asked.at(-1).image, /^\/9j\//);
  await run(async () => { await T.click('Simpan'); await T.closed(); });
  assert.deepEqual(await run(() => T.stored().map(c => [c.title, c.cover.length > 100])), [['Dari Foto', true]]);
  // Komik lama tanpa sampul: tautannya mengisi sampul, judulnya tetap.
  site.describe = () => [200, { title: 'Judul Situs', image }];
  await run(async () => { await T.open('Dari Foto'); await T.click('Hapus gambar'); }); assert.equal(await run(() => document.querySelectorAll('dialog .join').length), 0);
  await paste('situs.com/dari-foto'); await says('Sampul terisi');
  assert.deepEqual(await form(), ['Dari Foto', '', true]);
  assert.deepEqual(tab.errors.filter(e => !/422|502/.test(String(e))), []);
});
e2e('kolom kosong atau salah: pesan Laci sendiri di bawah kolomnya, hilang saat diisi, tanpa gelembung browser', async t => {
  const { tab, run } = await laci(t);
  const r = await run(async () => {
    const seen = []; document.addEventListener('invalid', e => seen.push(e.defaultPrevented), true);
    const notes = () => [...document.querySelectorAll('dialog .field > .error')].map(e => e.textContent), rest = ms => new Promise(r => setTimeout(r, ms));
    await T.click('Komik'); await T.click('Tambah komik'); await T.fill({ chapter: '-1', total: '0' }); await T.click('Simpan'); await rest(50);
    const title = document.querySelector('#f-title'), first = notes(), focus = document.activeElement === title, open = document.querySelector('dialog details').open;
    const told = document.getElementById(title.getAttribute('aria-describedby')).textContent;
    await T.click('Simpan'); const twice = notes().length;
    await T.fill({ title: 'Akira', chapter: '1', total: '9' }); const cleared = [notes().length, title.hasAttribute('aria-invalid'), title.hasAttribute('aria-describedby')];
    await T.click('Simpan'); await T.closed();
    await T.click('Pengaturan'); await T.click('Gabungkan backup'); await T.click('Gabungkan'); const file = notes()[0];
    const input = document.querySelector('[name=file]'), d = new DataTransfer(); d.items.add(new File(['x'], 'laci-backup.json')); input.files = d.files; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true }));
    return { first, focus, open, told, twice, cleared, file, chosen: document.querySelector('dialog .upload').textContent, left: notes().length, all: seen.length > 0 && seen.every(Boolean) };
  });
  assert.deepEqual(r, { first: ['Judul belum diisi.', 'Paling kecil 0.', 'Paling kecil 1.'], focus: true, open: true, told: 'Judul belum diisi.', twice: 3, cleared: [0, false, false], file: 'Pilih filenya dulu.', chosen: 'laci-backup.json', left: 1, all: true });
  assert.deepEqual(tab.errors, []);
});
e2e('pemilih jam: dipilih, dikosongkan, dan lewat keyboard', async t => {
  const { tab, run } = await laci(t);
  const r = await run(async () => {
    const face = () => document.querySelector('#f-time').textContent, tap = (text, n) => document.querySelector(`.clock [aria-label="${text} ${n}"]`).click();
    const key = key => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    await T.click('Tugas'); await T.click('Tambah tugas'); const out = [face()];
    await T.fill({ title: 'Les jam 7 malam' }); out.push(face());
    document.querySelector('#f-time').click(); tap('Jam', 18); tap('Menit', 30); out.push(face(), document.querySelector('.clock').hidden, document.activeElement.id);
    await T.fill({ title: 'Les jam 9 malam' }); out.push(face()); // pilihan sendiri menang
    document.querySelector('#f-time').click(); key('ArrowRight'); key('ArrowUp'); key('ArrowUp'); out.push(document.activeElement.value); document.activeElement.click(); out.push(face());
    key('Escape'); out.push(document.querySelector('.clock').hidden, document.querySelector('dialog').open);
    await T.click('Simpan'); await T.closed(); out.push(T.stored()[0].time);
    await T.open(T.stored()[0].title); document.querySelector('#f-time').click(); await T.click('Tanpa jam'); out.push(face()); await T.click('Simpan'); await T.closed();
    return [...out, T.stored()[0].time];
  });
  assert.deepEqual(r, ['Pilih jam', '19.00', '18.30', true, 'f-time', '18.30', '07', '07.30', true, true, '07:30', 'Pilih jam', '']);
  assert.deepEqual(tab.errors, []);
});
e2e('tombol pilih gambar sampul komik berada tepat di samping gambarnya', async t => {
  const { run } = await laci(t);
  const gap = await run(async () => { await T.click('Komik'); await T.click('Isi rak pertama'); await T.wait(() => document.querySelector('dialog .pick')); const at = s => document.querySelector('dialog .pick ' + s).getBoundingClientRect(); return at('.upload').left - at('.preview').right; });
  assert.ok(gap > 0 && gap < 20, String(gap));
});

e2e('jam yang lewat ditandai, dan yang terlambat bisa dipindah dari Hari ini', async t => {
  const { tab, run } = await laci(t);
  const at = async (date, time) => { await run(at => { window.name = ''; window.name = String(new Date(at) - Date.now()); }, `${date}T${time}`); await tab.open(); };
  const seen = () => run(() => [...document.querySelectorAll('#view section, #view > .list')].map(s => [s.querySelector('h2')?.textContent ?? '', ...[...s.querySelectorAll('.row')].map(l => `${l.querySelector('.title').textContent}: ${l.querySelector('.when')?.textContent ?? ''}`)]));
  await at(dayFrom(0), '14:00');
  await run(async () => { for (const title of ['Rapat jam 3 sore', 'Futsal jam 8 malam', 'Beli sabun']) { await T.fill({ title }); await T.click('Tambah'); } });
  assert.deepEqual(await seen(), [['', 'Rapat: 15.00', 'Futsal: 20.00', 'Beli sabun: ']]);
  await at(dayFrom(0), '16:00');
  assert.deepEqual(await seen(), [['', 'Rapat: 15.00, lewat', 'Futsal: 20.00', 'Beli sabun: ']]);
  await at(dayFrom(2), '09:00');
  await run(async () => { await T.fill({ title: 'Cuci motor' }); await T.click('Tambah'); });
  assert.deepEqual(await seen(), [['Terlambat', 'Rapat: 2 hari lalu', 'Futsal: 2 hari lalu', 'Beli sabun: 2 hari lalu'], ['Hari ini', 'Cuci motor: ']]);
  await run(async () => { await T.click('Pindah ke hari ini'); await T.wait(() => !document.querySelector('.when.late'), 'tidak ada yang terlambat'); });
  assert.deepEqual(await run(() => [...new Set(T.stored().map(i => i.due))]), [dayFrom(2)]);
  await run(() => T.click('Urungkan')); assert.equal(await run(() => T.stored().filter(i => i.title === 'Rapat')[0].due), dayFrom(0));
  assert.deepEqual(tab.errors, []);
});

e2e('jam di tugas: dibaca dari ketikan, diurutkan, bisa dibatalkan, dan pilihan sendiri menang', async t => {
  const { tab, run } = await laci(t);
  await run(date => { window.name = String(new Date(`${date}T05:00`) - Date.now()); }, dayFrom(0)); await tab.open(); // pagi, supaya belum ada jam yang lewat
  const r = await run(async () => {
    const add = async title => { await T.fill({ title }); await T.click('Tambah'); }, last = () => { const i = T.stored().at(-1); return [i.title, i.due, i.time ?? '']; };
    for (const title of ['Tanpa jam', 'Rapat jam 3 sore', 'Sarapan jam 7']) await add(title);
    await T.sees('jam 07.00');
    const order = [...document.querySelectorAll('.row')].map(l => [l.querySelector('.title').textContent, l.querySelector('.when')?.textContent ?? '']);
    await add('Nonton jam 8 malam'); await T.click('Bukan jam'); const undone = last();
    await T.click('Tugas'); await T.click('Tambah tugas'); await T.fill({ title: 'besok les jam 4 sore' });
    const shown = document.querySelector('[name=time]').value; await T.click('Simpan'); await T.closed(); const read = last();
    await T.click('Tambah tugas'); await T.fill({ title: 'Beli jam 5 sore', time: '' }); await T.click('Simpan'); await T.closed(); const own = last();
    await T.open('les'); await T.fill({ time: '18:30' }); await T.click('Simpan'); await T.closed();
    return { order, undone, shown, read, own, changed: T.stored().find(i => i.title === 'les').time };
  });
  assert.deepEqual(r, { order: [['Sarapan', '07.00'], ['Rapat', '15.00'], ['Tanpa jam', '']], undone: ['Nonton jam 8 malam', dayFrom(0), ''],
    shown: '16:00', read: ['les', dayFrom(1), '16:00'], own: ['Beli jam 5 sore', '', ''], changed: '18:30' });
  assert.deepEqual(tab.errors, []);
});

e2e('tempat sampah: dikembalikan, dikosongkan, hilang setelah 30 hari, dan password terhapus tetap terenkripsi', async t => {
  const { tab, run } = await laci(t);
  const bin = () => run(async () => { await T.click('Pengaturan'); const s = document.querySelector('[data-k=strash]'); if (!s.parentElement.open) s.click(); return [...document.querySelectorAll('.bin .title')].map(e => e.textContent).sort(); });
  const raw = () => run(() => JSON.parse(localStorage['laci-open']).items.length);
  await run(async m => {
    await T.create(m); await T.add('Password', 'Tambah password', { title: 'BankUji', secret: 'rahasia-sekali' });
    for (const title of ['Satu', 'Dua']) await T.add('Tugas', 'Tambah tugas', { title });
    for (const [page, title] of [['Tugas', 'Satu'], ['Tugas', 'Dua'], ['Password', 'BankUji']]) { await T.click(page); await T.open(title); await T.click('Hapus'); await T.closed(); }
  }, MASTER);
  assert.deepEqual(await bin(), ['BankUji', 'Dua', 'Satu']);
  await run(async () => { await T.click('Kembalikan Satu'); await T.click('Kunci'); await T.wait(() => document.querySelector('#lock').hidden); });
  assert.deepEqual(await run(() => T.stored().map(i => i.title)), ['Satu']);
  await run(() => T.wait(() => !document.body.textContent.includes('BankUji') && !JSON.stringify({ ...localStorage }).includes('BankUji'), 'password terhapus tidak terlihat saat terkunci'));
  assert.deepEqual(await bin(), ['Dua']);
  await run(() => { window.name = String(31 * 86400000); }); await tab.open(); // 31 hari kemudian
  assert.equal(await raw(), 1);
  await run(m => T.unlock(m), MASTER);
  assert.deepEqual(await bin(), []);
  await run(async () => { await T.click('Tugas'); await T.open('Satu'); await T.click('Hapus'); await T.closed(); });
  assert.deepEqual(await bin(), ['Satu']);
  await run(async () => { await T.click('Kosongkan tempat sampah'); await T.sees('Tempat sampah dikosongkan.'); });
  assert.equal(await raw(), 0);
  assert.deepEqual(tab.errors, []);
});

e2e('cek kebocoran: hanya lima huruf sidik yang dikirim, yang bocor ditandai, dan gagal diberitahukan', async t => {
  const { tab, run } = await laci(t);
  assert.match(readFileSync(join(import.meta.dirname, 'index.html'), 'utf8'), /connect-src [^;]*https:\/\/api\.pwnedpasswords\.com/);
  const r = await run(async m => {
    await T.create(m); await T.add('Password', 'Tambah password', { title: 'Lama', secret: 'password' }); await T.add('Password', 'Tambah password', { title: 'Aman', secret: 'acak-panjang-tidak-umum' });
    const real = fetch, sent = []; let down = true;
    globalThis.fetch = async (url, o) => { if (!String(url).includes('pwned')) return real(url, o); sent.push(String(url) + (o.body ?? '')); if (down) throw new TypeError('mati'); return new Response('1E4C9B93F3F0682250B6CF8331B7EE68FD8:12345\r\n0018A45C4D1DEF81644B54AB7F969B88D65:0'); };
    const go = async () => { await T.click('Password'); await T.click('Cek kebocoran'); await T.click('Periksa'); };
    await go(); await T.sees('Layanan belum terjangkau'); down = false; sent.length = 0;
    await T.click('Periksa'); await T.closed(); await T.sees('1 password pernah bocor');
    return { sent: sent.sort(), marks: [...document.querySelectorAll('.row')].map(l => l.querySelector('.late')?.textContent ?? '') };
  }, MASTER);
  assert.ok(r.sent.length === 2 && r.sent.includes('https://api.pwnedpasswords.com/range/5BAA6') && r.sent.every(u => /range\/[0-9A-F]{5}$/.test(u)), JSON.stringify(r.sent));
  assert.deepEqual(r.marks, ['', 'Pernah bocor, segera ganti']);
  assert.deepEqual(tab.errors, []);
});

e2e('hapus dan urungkan pada milidetik yang sama: item tetap kembali', async t => {
  const { tab, run } = await laci(t);
  await run(async m => {
    await T.create(m); await T.add('Tugas', 'Tambah tugas', { title: 'Kilat' }); await T.add('Password', 'Tambah password', { title: 'Akun', secret: 'x' });
    const now = Date.now(); Date.now = () => now;
    for (const [page, title] of [['Tugas', 'Kilat'], ['Password', 'Akun']]) { await T.click(page); await T.open(title); await T.click('Hapus'); await T.click('Urungkan'); await T.open(title); await T.click('Batal'); }
    await T.click('Kunci'); await T.wait(() => document.querySelector('#lock').hidden);
  }, MASTER);
  assert.deepEqual((await run(() => T.stored())).map(i => i.title), ['Kilat']);
  assert.deepEqual((await openVault(await run(() => localStorage['laci-vault']), MASTER)).data.items.map(i => i.title), ['Akun']);
  assert.deepEqual(tab.errors, []);
});

e2e('komik: +1 sampai tamat, dan tidak melewati jumlah chapter', async t => {
  const { run } = await laci(t);
  const [a, b] = await run(async () => {
    await T.add('Komik', 'Tambah komik', { title: 'Uji', chapter: '11', total: '12' });
    await T.click('Tambah satu chapter Uji'); const a = T.stored()[0];
    await T.open('Uji'); await T.fill({ status: 'Dibaca' }); await T.click('Simpan'); await T.closed();
    await T.click('Tambah satu chapter Uji'); return [a, T.stored()[0]];
  });
  assert.deepEqual([a.chapter, a.status], [12, 'Tamat']);
  assert.deepEqual([b.chapter, b.status], [12, 'Tamat']);
});

e2e('kalender: keyboard, akhir bulan pendek, Escape, dan pilihan cepat', async t => {
  const { tab, run } = await laci(t);
  await run(() => { localStorage['laci-open'] = JSON.stringify({ items: [{ id: 'x', type: 'task', title: 'Gajian', due: '2027-01-31', updated: 1 }], deleted: {}, labels: [], lastBackup: 0 }); });
  await tab.open();
  const [focused, dialogOpen, due, cleared] = await run(async () => {
    const key = k => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
    const save = async () => { await T.click('Simpan'); await T.closed(); return T.stored()[0].due; };
    await T.click('Tugas'); await T.open('Gajian'); document.querySelector('.date').click();
    key('PageDown'); const focused = document.activeElement.value;
    key('Escape'); const dialogOpen = document.querySelector('dialog').open && document.querySelector('.calendar').hidden;
    document.querySelector('.date').click(); key('PageDown'); key('ArrowRight'); document.activeElement.click();
    const due = await save();
    await T.open('Gajian'); await T.click('Tanpa tanggal'); return [focused, dialogOpen, due, await save()];
  });
  assert.equal(focused, '2027-02-28');
  assert.equal(dialogOpen, true);
  assert.equal(due, '2027-03-01');
  assert.equal(cleared, '');
});

e2e('deretan hari: tugas masuk ke tanggal yang dipilih', async t => {
  const { run } = await laci(t);
  const [due, expected, counts] = await run(async () => {
    document.querySelectorAll('.week button')[2].click();
    await T.fill({ title: 'Lusa' }); await T.click('Tambah');
    const d = new Date(); d.setDate(d.getDate() + 2);
    return [T.stored()[0].due, d.toLocaleDateString('sv'), [...document.querySelectorAll('.week button')].map(b => b.lastChild.textContent)];
  });
  assert.equal(due, expected);
  assert.deepEqual(counts, ['', '', '1', '', '', '', '']);
});

e2e('catatan: jenis yang sama disatukan, disaring, dicari, dan disematkan', async t => {
  const { run } = await laci(t);
  const r = await run(async () => {
    const titles = () => [...document.querySelectorAll('#view .title')].map(e => e.textContent);
    await T.add('Catatan', 'Tambah catatan', { title: 'Soto', label: 'Resep', body: 'kunyit' });
    await T.click('Catatan'); await T.click('Tambah catatan'); document.querySelector('[name=pinned]').checked = true;
    await T.fill({ title: 'Rendang', label: ' ', newLabel: 'resep' }); await T.click('Simpan'); await T.closed();
    await T.add('Catatan', 'Tambah catatan', { title: 'Novel', label: 'Ide' });
    const all = titles(); await T.click('Resep'); const filtered = titles(); await T.click('Hari ini');
    const search = document.querySelector('#search'); search.value = 'KUNYIT'; search.dispatchEvent(new Event('input'));
    return { all, filtered, found: titles(), labels: [...new Set(T.stored().map(i => i.label))] };
  });
  assert.deepEqual(r, { all: ['Rendang', 'Novel', 'Soto'], filtered: ['Rendang', 'Soto'], found: ['Soto'], labels: ['Resep', 'Ide'] });
});

// ---------- keamanan ----------
e2e('password: terenkripsi di penyimpanan, terkunci, password salah ditolak', async t => {
  const { tab, run } = await laci(t);
  await run(async m => { await T.create(m); await T.add('Password', 'Tambah password', { title: 'BankUji', user: 'budi', secret: 'S4ngat-Rahasia' }); await T.click('Kunci'); }, MASTER);
  const raw = await run(() => JSON.stringify(localStorage));
  for (const secret of ['S4ngat-Rahasia', 'BankUji', 'budi', MASTER]) assert.ok(!raw.includes(secret), `${secret} tersimpan terbuka`);
  await tab.open();
  await run(async () => { await T.unlock('salah total sekali'); await T.sees('Master password salah'); });
  assert.ok(!await run(() => document.body.innerText.includes('BankUji')));
  await run(async m => { await T.unlock(m); await T.sees('BankUji'); await T.click('Salin password'); }, MASTER);
  assert.deepEqual(await run(() => T.copied), ['S4ngat-Rahasia']);
});

e2e('master password pendek atau tidak sama ditolak', async t => {
  const { run } = await laci(t);
  await run(async () => {
    await T.click('Password'); await T.click('Buat kunci');
    await T.fill({ fresh: 'dua belas huruf', again: 'dua belas hurug' }); await T.click('Buat master password'); await T.sees('tidak sama');
    document.querySelector('.gate').noValidate = true;
    await T.fill({ fresh: 'pendek', again: 'pendek' }); await T.click('Buat master password'); await T.sees('minimal 12 karakter');
  });
  assert.equal(await run(() => localStorage['laci-vault']), undefined);
});

e2e('isi berupa HTML tampil sebagai teks, tautan javascript: ditolak', async t => {
  const { tab, run } = await laci(t);
  const bad = '<img src=x onerror="window.kena=1"><script>window.kena=1</script>';
  await run(async bad => {
    await T.add('Catatan', 'Tambah catatan', { title: bad, body: bad, label: ' ', newLabel: '<b>x</b>' });
    await T.sees(bad);
    await T.click('Komik'); await T.click('Tambah komik'); await T.fill({ title: bad, url: 'javascript:window.kena=1' }); await T.click('Simpan');
    await T.sees('Tautan tidak valid');
  }, bad);
  assert.equal(await run(() => window.kena ?? document.querySelectorAll('#view img, #view script').length), 0);
  assert.deepEqual(tab.errors, []);
});

e2e('terkunci sendiri setelah 5 menit: draf catatan tetap, papan klip dibersihkan', async t => {
  const { run } = await laci(t);
  const draft = await run(async m => {
    await T.create(m); await T.add('Password', 'Tambah password', { title: 'Surel', secret: 'abc' });
    await T.click('Salin password');
    await T.click('Catatan'); await T.click('Tambah catatan'); await T.fill({ body: 'belum selesai' });
    T.later(4 * 60_000); dispatchEvent(new Event('keydown')); // masih aktif
    if (document.querySelector('#lock').hidden) throw new Error('terlalu cepat terkunci');
    T.later(6 * 60_000); dispatchEvent(new Event('pointerdown'));
    await T.wait(() => document.querySelector('#lock').hidden, 'terkunci');
    return document.querySelector('[name=body]').value;
  }, MASTER);
  assert.equal(draft, 'belum selesai');
  assert.deepEqual(await run(() => T.copied), ['abc', '']);
});

e2e('ganti master password: yang lama tidak berlaku lagi', async t => {
  const { run } = await laci(t);
  const text = await run(async m => {
    await T.create(m); await T.add('Password', 'Tambah password', { title: 'Surel', secret: 'abc' });
    await T.click('Pengaturan'); await T.click('Ganti master password');
    await T.fill({ old: 'bukan yang ini', fresh: 'kunci baru yang panjang', again: 'kunci baru yang panjang' }); await T.click('Ganti'); await T.sees('Master password salah');
    await T.fill({ old: m }); await T.click('Ganti'); await T.closed();
    return localStorage['laci-vault'];
  }, MASTER);
  await assert.rejects(openVault(text, MASTER), /salah/);
  assert.equal((await openVault(text, 'kunci baru yang panjang')).data.items[0].secret, 'abc');
});

e2e('password acak tersimpan utuh, dan pencarian saat terkunci tidak membocorkan isinya', async t => {
  const { run } = await laci(t);
  const [made, look] = await run(async m => {
    await T.create(m); await T.click('Tambah password'); await T.fill({ title: 'RahasiaUji' }); await T.click('Buat acak');
    const made = document.querySelector('[name=secret]').value; await T.click('Simpan'); await T.closed();
    await T.click('Salin password'); await T.click('Kunci'); await T.wait(() => document.querySelector('#lock').hidden);
    const search = document.querySelector('#search'); search.value = 'rahasiauji'; search.dispatchEvent(new Event('input'));
    return [made, document.querySelector('#view').innerText];
  }, MASTER);
  assert.equal(made.length, 20);
  assert.equal((await run(() => T.copied))[0], made);
  assert.ok(!look.includes('RahasiaUji'));
  assert.match(look, /terkunci/);
});

// ---------- backup ----------
e2e('backup sungguhan bisa dipindah ke perangkat lain', async t => {
  const { tab, run, site } = await laci(t);
  const downloadPath = mkdtempSync(join(tmpdir(), 'laci-unduh-'));
  t.after(() => rmSync(downloadPath, { recursive: true, force: true }));
  await send('Browser.setDownloadBehavior', { behavior: 'allow', browserContextId: tab.browserContextId, downloadPath });
  await run(async m => {
    await T.add('Tugas', 'Tambah tugas', { title: 'Bayar listrik' });
    await T.create(m); await T.add('Password', 'Tambah password', { title: 'Surel', secret: 'rahasia-漫画' });
    await T.click('Pengaturan'); await T.click('Simpan backup'); await T.sees('Backup dibuat');
  }, MASTER);
  let name;
  for (let n = 0; !(name = readdirSync(downloadPath).find(f => f.endsWith('.json'))) && n < 200; n++) await sleep(50);
  assert.match(name, /^laci-backup-\d{4}-\d\d-\d\d\.json$/);
  const text = readFileSync(join(downloadPath, name), 'utf8');
  assert.ok(!text.includes('Bayar listrik'));

  const phone = await (await device(t, site)).tab();
  await phone.run(async text => {
    await T.file('{"bukan":"laci"}', 'apa saja di sini'); await T.sees('bukan backup Laci'); await T.click('Batal');
    await T.file(text, 'salah total sekali'); await T.sees('Master password salah'); await T.click('Batal');
  }, text);
  assert.deepEqual(await phone.run(() => [T.stored(), localStorage['laci-vault'] ?? null]), [[], null]);
  await phone.run(async (text, m) => { await T.file(text, m); await T.closed(); await T.click('Password'); await T.sees('Surel'); await T.click('Tugas'); await T.sees('Bayar listrik'); }, text, MASTER);
  assert.equal((await openVault(await phone.run(() => localStorage['laci-vault']), MASTER)).data.items[0].secret, 'rahasia-漫画');
});

// ---------- beberapa tab ----------
e2e('dua tab: perubahan saling masuk, ganti master password mengunci tab lain', async t => {
  const { dev, tab, run } = await laci(t), b = await dev.tab();
  await run(async m => { await T.create(m); await T.add('Tugas', 'Tambah tugas', { title: 'Dari tab A' }); }, MASTER);
  await b.run(async m => { await T.click('Tugas'); await T.sees('Dari tab A'); await T.unlock(m); await T.add('Password', 'Tambah password', { title: 'Dari tab B', secret: 'b' }); }, MASTER);
  await tab.cdp('Page.bringToFront'); // orang pindah ke tab itu dulu; tab di belakang tidak membuka panel
  await run(async m => {
    await T.click('Password'); await T.sees('Dari tab B');
    await T.click('Pengaturan'); await T.click('Ganti master password');
    await T.fill({ old: m, fresh: 'kunci baru yang panjang', again: 'kunci baru yang panjang' }); await T.click('Ganti'); await T.closed();
  }, MASTER);
  assert.ok(await b.run(() => T.wait(() => document.querySelector('#lock').hidden, 'tab B terkunci')));
});

e2e('gabung backup tidak menimpa brankas yang dibuat tab lain', async t => {
  const { dev, run } = await laci(t), b = await dev.tab();
  await b.run(async () => { await T.click('Pengaturan'); await T.click('Gabungkan backup'); });
  await run(async m => { await T.create(m); await T.add('Password', 'Tambah password', { title: 'Asli', secret: 'x' }); }, MASTER);
  const text = await run(() => localStorage['laci-vault']);
  await b.run(async (text, m) => {
    const files = new DataTransfer(); files.items.add(new File([text], 'b.json')); document.querySelector('[name=file]').files = files.files;
    await T.fill({ old: m }); await T.click('Gabungkan'); await T.sees('Buka bagian Password dulu, lalu ulangi');
  }, text, MASTER);
  assert.equal(await run(() => localStorage['laci-vault']), text);
});

e2e('tab yang kembali dengan tombol Kembali tidak menimpa data tab lain', async t => {
  const { dev, tab, run, site } = await laci(t);
  await run(async m => { await T.create(m); addEventListener('pageshow', e => { window.restored = e.persisted; }); }, MASTER);
  await tab.cdp('Page.navigate', { url: `${site.url}manifest.webmanifest` });
  const b = await dev.tab();
  await b.run(async m => {
    await T.add('Tugas', 'Tambah tugas', { title: 'Tugas tab B' });
    await T.unlock(m); await T.add('Password', 'Tambah password', { title: 'Akun tab B', secret: 'b' });
  }, MASTER);
  const { currentIndex, entries } = await tab.cdp('Page.getNavigationHistory');
  await tab.cdp('Page.navigateToHistoryEntry', { entryId: entries[currentIndex - 1].id });
  await tab.ready();
  t.diagnostic(`halaman dipulihkan dari memori: ${await run(() => window.restored)}`);
  await arrived(b, tab);
  await run(async m => {
    if (document.querySelector('#lock').hidden) await T.unlock(m);
    await T.add('Password', 'Tambah password', { title: 'Akun tab A', secret: 'a' });
    await T.add('Tugas', 'Tambah tugas', { title: 'Tugas tab A' });
  }, MASTER);
  const titles = items => items.map(i => i.title).sort();
  assert.deepEqual(titles(await run(() => T.stored())), ['Tugas tab A', 'Tugas tab B']);
  assert.deepEqual(titles((await openVault(await run(() => localStorage['laci-vault']), MASTER)).data.items), ['Akun tab A', 'Akun tab B']);
});

e2e('sinyal antar tab terlewat: data dan password tab lain tidak tertimpa', async t => {
  const { dev, tab, run } = await laci(t), b = await dev.tab();
  await run(async m => {
    await T.create(m); await T.add('Password', 'Tambah password', { title: 'Lama', secret: 'l' });
    T.deaf = true;
  }, MASTER);
  await b.run(async m => {
    await T.add('Tugas', 'Tambah tugas', { title: 'Tugas tab B' });
    await T.unlock(m); await T.add('Password', 'Tambah password', { title: 'Akun tab B', secret: 'b' });
    await T.open('Lama'); await T.click('Hapus');
    await T.wait(async () => { const now = localStorage['laci-vault']; await new Promise(r => setTimeout(r, 300)); return now === localStorage['laci-vault']; }, 'tulisan selesai');
  }, MASTER);
  await arrived(b, tab);
  await run(async () => {
    await T.add('Tugas', 'Tambah tugas', { title: 'Tugas tab A' });
    await T.add('Password', 'Tambah password', { title: 'Akun tab A', secret: 'a' });
  });
  await sleep(300);
  const titles = items => items.map(i => i.title).sort();
  assert.deepEqual(titles(await run(() => T.stored())), ['Tugas tab A', 'Tugas tab B']);
  const kept = (await openVault(await run(() => localStorage['laci-vault']), MASTER)).data.items;
  assert.deepEqual([titles(kept.filter(i => !i.trashed)), titles(kept.filter(i => i.trashed))], [['Akun tab A', 'Akun tab B'], ['Lama']]);
});

e2e('master password diganti tanpa terdengar tab lain: brankas baru tidak tertimpa', async t => {
  const { dev, tab, run } = await laci(t), b = await dev.tab(), fresh = 'kunci baru yang panjang';
  await run(async m => { await T.create(m); T.deaf = true; }, MASTER);
  await b.run(async (m, fresh) => {
    await T.unlock(m); await T.add('Password', 'Tambah password', { title: 'Akun tab B', secret: 'b' });
    await T.click('Pengaturan'); await T.click('Ganti master password'); await T.fill({ old: m, fresh, again: fresh }); await T.click('Ganti'); await T.closed();
  }, MASTER, fresh);
  await arrived(b, tab);
  await tab.cdp('Page.bringToFront'); // seperti tab yang sedang dipakai
  await run(async () => { await T.click('Password'); await T.click('Tambah password'); await T.fill({ title: 'Akun tab A', secret: 'a' }); await T.click('Simpan'); await T.closed(); await T.sees('diganti di tab lain'); });
  assert.deepEqual((await openVault(await run(() => localStorage['laci-vault']), fresh)).data.items.map(i => i.title), ['Akun tab B']);
});

// ---------- keadaan buruk ----------
e2e('penyimpanan penuh: kegagalan diberitahukan, juga setelah +1', async t => {
  const { run } = await laci(t);
  await run(async () => {
    await T.add('Komik', 'Tambah komik', { title: 'Uji', chapter: '9' });
    T.full();
    await T.click('Tambah satu chapter Uji'); // 9 menjadi 10: satu huruf lebih panjang
    await T.sees('belum tersimpan');
  });
  assert.equal(await run(() => T.stored()[0].chapter), 9);
  await run(async () => { localStorage.removeItem('pad'); await T.click('Coba lagi'); });
  assert.equal(await run(() => T.stored()[0].chapter), 10);
});

e2e('penyimpanan penuh: Kunci tetap bekerja jika password sudah aman, dan memberi tahu jika belum', async t => {
  const { run } = await laci(t);
  await run(async m => {
    await T.create(m); await T.add('Komik', 'Tambah komik', { title: 'Uji', chapter: '9' });
    T.full(); await T.click('Tambah satu chapter Uji'); await T.click('Kunci');
    await T.wait(() => document.querySelector('#lock').hidden, 'terkunci walau komik gagal disimpan');
    localStorage.removeItem('pad'); await T.unlock(m); await T.click('Tambah password'); T.full();
    await T.fill({ title: 'Baru', secret: 'x'.repeat(500) }); await T.click('Simpan'); await T.closed(); await T.sees('belum tersimpan');
    await T.click('Kunci'); await T.sees('Belum dikunci');
  }, MASTER);
  assert.equal(await run(() => document.querySelector('#lock').hidden), false);
});

e2e('jam perangkat lain lebih cepat: suntingan di sini tetap menang', async t => {
  const { run } = await laci(t);
  const [title, count] = await run(async () => {
    const old = { id: 'x', type: 'task', title: 'Lama', due: '', updated: Date.now() + 3600_000 }, file = JSON.stringify({ items: [old], deleted: {}, labels: [], lastBackup: 0 });
    const arrive = () => dispatchEvent(new StorageEvent('storage', { key: 'laci-open', newValue: file }));
    arrive(); await T.click('Tugas'); await T.open('Lama'); await T.fill({ title: 'Baru' }); await T.click('Simpan'); await T.closed();
    arrive(); const title = document.querySelector('.title').textContent;
    await T.open(title); await T.click('Hapus'); arrive();
    return [title, document.querySelectorAll('#view .row').length];
  });
  assert.equal(title, 'Baru');
  assert.equal(count, 0);
});

// Gambar buatan, dipilih lewat kolom file seperti dari galeri.
const choose = (w, h, name) => T.wait(() => document.querySelector(`dialog[open] #${name}`)).then(async input => {
  const c = new OffscreenCanvas(w, h), g = c.getContext('2d'); g.fillStyle = '#c33'; g.fillRect(0, 0, w, h);
  const files = new DataTransfer(); files.items.add(new File([await c.convertToBlob()], 'foto.png', { type: 'image/png' }));
  input.files = files.files; input.dispatchEvent(new Event('change', { bubbles: true }));
  await T.wait(() => document.querySelector('dialog[open] .shot img[src]'), 'foto terbaca');
});
const inPhotos = () => new Promise(done => { indexedDB.open('laci').onsuccess = e => { const db = e.target.result; db.transaction('photo').objectStore('photo').getAllKeys().onsuccess = r => { db.close(); done(r.target.result); }; }; });

e2e('foto di catatan: tiga ketukan, dikecilkan, tetap ada, dan kembali setelah diurungkan', async t => {
  const { tab, run } = await laci(t);
  await run(() => T.click('Catatan'));
  await run(() => T.click('Tambah catatan')); await run(choose, 3000, 1500, 'f-photos'); await run(() => T.click('Simpan')); await run(() => T.closed());
  const [note] = await run(() => T.stored());
  assert.match(note.title, /^Foto \d+ /); assert.equal(note.photos.length, 1);
  assert.ok(JSON.stringify(note).length < 400, 'isi foto tidak boleh masuk localStorage');
  await tab.open();
  await run(() => T.click('Catatan'));
  const size = await run(async () => { const i = await T.wait(() => { const i = document.querySelector('.thumb img'); return i?.naturalWidth && i; }, 'foto tampil'); return [i.naturalWidth, i.naturalHeight]; });
  assert.deepEqual(size, [1280, 640]);
  await run(async title => { await T.open(title); await T.click('Hapus'); await T.closed(); }, note.title);
  await tab.open(); // foto yang lepas tidak langsung dibuang
  assert.deepEqual(await run(inPhotos), note.photos);
  // Selama catatannya masih di tempat sampah, fotonya ikut disimpan.
  const after = async days => { await run(days => { window.name = String(days * 86400e3); }, days); await tab.open(); await sleep(500); return run(inPhotos); };
  assert.deepEqual(await after(29), note.photos);
  await after(31); await after(32);
  assert.deepEqual(await after(40), []);
  assert.deepEqual(tab.errors, []);
});

e2e('foto ikut backup ke perangkat lain, dan ikut sinkron tanpa terbaca server', async t => {
  const site = await serve(t); site.account = 'sandi akun';
  const a = await (await device(t, site)).tab(), b = await (await device(t, site)).tab(), c = await (await device(t, site)).tab();
  const link = m => T.click('Pengaturan').then(() => T.click('Hubungkan')).then(() => T.fill({ email: 'uji@contoh.com', account: 'sandi akun', master: m })).then(() => T.click('Hubungkan')).then(() => T.closed());
  const shown = () => T.click('Catatan').then(() => T.wait(() => document.querySelector('.thumb img')?.naturalWidth, 'foto tampil'));
  await a.run(m => T.create(m), MASTER);
  await a.run(() => T.click('Catatan')); await a.run(() => T.click('Tambah catatan')); await a.run(choose, 400, 300, 'f-photos'); await a.run(() => T.fill({ title: 'Struk' })); await a.run(() => T.click('Simpan')); await a.run(() => T.closed());
  const text = await a.run(async () => {
    let blob; const keep = URL.createObjectURL; URL.createObjectURL = b => { blob = b; return keep.call(URL, b); };
    await T.click('Pengaturan'); await T.click('Simpan backup'); return (await T.wait(() => blob)).text();
  });
  await c.run((text, m) => T.file(text, m).then(() => T.closed()), text, MASTER);
  assert.equal(await c.run(shown), 400);
  await a.run(link, MASTER); await b.run(link, MASTER);
  assert.equal(await b.run(shown), 400);
  assert.equal(site.photos.size, 1);
  assert.ok(!site.sent.includes('data:image'), 'foto terkirim tanpa enkripsi');
  // Dihapus selamanya di satu perangkat: hilang juga dari server.
  await b.run(async () => { await T.open('Struk'); await T.click('Hapus'); await T.closed(); await T.click('Pengaturan'); await T.click('Kosongkan tempat sampah'); dispatchEvent(new Event('online')); });
  for (const end = Date.now() + 8000; site.photos.size && Date.now() < end;) await sleep(100);
  assert.equal(site.photos.size, 0);
  assert.deepEqual([...a.errors, ...b.errors, ...c.errors], []);
});

e2e('tabel foto di server belum dibuat: catatan tetap tersinkron dan penyebabnya tertulis', async t => {
  const site = await serve(t); site.account = 'sandi akun'; site.noPhotos = true;
  const { run, cdp } = await (await device(t, site)).tab();
  await cdp('Network.enable'); await cdp('Network.setBypassServiceWorker', { bypass: true }); // server aslinya beda alamat, jadi tidak lewat service worker
  await run(m => T.create(m), MASTER);
  await run(() => T.click('Catatan')); await run(() => T.click('Tambah catatan')); await run(choose, 40, 30, 'f-photos'); await run(() => T.click('Simpan')); await run(() => T.closed());
  await run(async m => { await T.click('Pengaturan'); await T.click('Hubungkan'); await T.fill({ email: 'uji@contoh.com', account: 'sandi akun', master: m }); await T.click('Hubungkan'); await T.closed(); await T.sees('Foto belum ikut tersinkron'); }, MASTER);
  assert.ok(site.row.open);
});

e2e('halaman lain disiapkan saat senggang, lalu bersih lagi tanpa mengganggu yang terbuka', async t => {
  const { tab, run } = await laci(t);
  await run(() => T.add('Catatan', 'Tambah catatan', { title: 'Satu' }));
  await run(() => { localStorage['uji-senggang'] = '1'; return T.click('Hari ini'); });
  await tab.open();
  await run(() => T.wait(() => document.querySelector('.warm .note'), 'catatan disiapkan'));
  assert.equal(await run(() => document.querySelector('.warm').inert && !document.querySelector('#view .note')), true);
  await sleep(2000);
  assert.equal(await run(() => document.querySelectorAll('.warm').length), 0);
  assert.deepEqual(tab.errors, []);
});

e2e('tema: dipilih sendiri, tetap setelah dimuat ulang, dan bisa kembali mengikuti perangkat', async t => {
  const { tab, run } = await laci(t);
  await tab.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
  const is = want => run(want => T.wait(() => getComputedStyle(document.documentElement).colorScheme === want, `tema ${want}`), want);
  await run(() => T.click('Pengaturan')); await run(() => T.click('Gelap'));
  await is('dark');
  await tab.open();
  await is('dark');
  await run(() => T.click('Pengaturan')); await run(() => T.click('Ikut perangkat'));
  await is('light');
});

e2e('sampul: yang berdekatan tidak sewarna, 60 komik tidak ada yang kembar, dan sama di semua bagian', async t => {
  const { tab, run } = await laci(t);
  await run(() => { localStorage['laci-open'] = JSON.stringify({ items: Array.from({ length: 60 }, (_, i) => ({ id: 'c' + i, type: 'comic', title: 'Komik ' + String(i + 1).padStart(2, '0'), status: 'Dibaca', chapter: 1, updated: 1000 - i })), deleted: {}, labels: [], lastBackup: Date.now() }); });
  await tab.open();
  const covers = () => run(() => Object.fromEntries([...document.querySelectorAll('#view .cover')].map(c => [c.textContent, [c.dataset.c, c.dataset.m].join()])));
  const home = await covers(), all = {};
  await run(() => T.click('Komik'));
  for (let n = 0; n < 6; n++) { Object.assign(all, await covers()); if (n < 5) await run(() => T.click('Halaman berikutnya')); }
  const looks = Object.keys(all).sort().map(k => all[k]);
  assert.equal(new Set(looks).size, 60);
  looks.forEach((l, i) => { for (let k = 1; k <= 5 && i >= k; k++) assert.notEqual(l.split(',')[0], looks[i - k].split(',')[0]); });
  for (const [title, look] of Object.entries(home)) assert.equal(all[title], look);
});

const cached = () => T.wait(async () => navigator.serviceWorker.controller && (await caches.open('laci-1').then(c => c.keys())).length >= 12, 'salinan offline siap');
for (const mode of ['down', 'error', 'hang']) e2e(`server ${mode}: Laci terbuka dari salinan`, async t => {
  const { site, tab, run } = await laci(t);
  await run(async () => { await T.fill({ title: 'Masih ada' }); await T.click('Tambah'); });
  await run(cached);
  if (mode === 'down') site.stop(); else site.mode = mode;
  const start = Date.now();
  await tab.open();
  const time = Date.now() - start;
  t.diagnostic(`terbuka dalam ${time} ms`);
  await run(() => T.sees('Masih ada'));
  assert.ok(time < 6000, `terlalu lama: ${time} ms`);
});

e2e('salinan offline gagal disimpan: Laci tetap terbuka dari jaringan', async t => {
  const { site, tab, run } = await laci(t);
  await run(cached);
  await tab.cdp('Storage.overrideQuotaForOrigin', { origin: site.url.slice(0, -1), quotaSize: 1 });
  await run(async () => { await caches.delete('laci-1'); });
  await tab.open();
  assert.equal(await run(async () => (await caches.open('laci-1').then(c => c.keys())).length), 0);
});

// ---------- HP ----------
e2e('HP: dipakai dengan sentuhan, tombol Kembali, dan huruf besar', async t => {
  const { tab, run } = await laci(t);
  await tab.cdp('Emulation.setDeviceMetricsOverride', { width: 360, height: 740, deviceScaleFactor: 2, mobile: true });
  await tab.cdp('Emulation.setTouchEmulationEnabled', { enabled: true });
  await tab.cdp('Page.bringToFront');
  await tab.open();
  // Sentuhan sungguhan di titik tengah: gagal jika tombol tertutup elemen lain atau di luar layar.
  const tap = async selector => {
    const [x, y] = await run(async s => {
      const e = await T.wait(() => [...document.querySelectorAll(s)].find(e => e.checkVisibility()), s);
      e.scrollIntoView({ block: 'nearest' });
      await new Promise(r => setTimeout(r, 60));
      const b = e.getBoundingClientRect(), x = b.x + b.width / 2, y = b.y + b.height / 2, top = document.elementFromPoint(x, y);
      if (!e.contains(top)) throw new Error(`${s} tertutup ${top?.outerHTML.slice(0, 80)}`);
      return [x, y];
    }, selector);
    await tab.cdp('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await tab.cdp('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await sleep(60);
  };
  const type = text => tab.cdp('Input.insertText', { text });
  await tap('[data-k=quick]'); await type('Lewat sentuhan'); await tap('#view form button');
  assert.equal((await run(() => T.stored()))[0].title, 'Lewat sentuhan');
  await tap('[data-page=task]'); await tap('[data-k=add]'); await tap('dialog [name=title]'); await type('Dengan kalender');
  await tap('.date');
  const inView = await run(() => { const b = document.querySelector('.actions .main').getBoundingClientRect(); return b.bottom <= innerHeight && document.elementFromPoint(b.x + 5, b.y + 5)?.className === 'main'; });
  assert.ok(inView, 'tombol Simpan tidak terlihat saat kalender terbuka');
  await tap('.days button:last-child'); await tap('.actions .main');
  await run(() => T.closed());
  assert.equal((await run(() => T.stored())).length, 2);

  await tap('[data-page=note]');
  const where = () => run(() => document.querySelector('nav [aria-current]').dataset.page);
  for (const page of ['task', 'today']) { await run(() => history.back()); await sleep(150); assert.equal(await where(), page); }

  await tap('[data-page=note]'); await tap('[data-k=add]'); await run(() => history.back());
  await run(() => T.closed());
  assert.equal(await where(), 'note'); // hanya formulirnya yang tertutup

  await run(() => { document.documentElement.style.fontSize = '200%'; });
  for (const page of ['today', 'task', 'note', 'comic', 'password', 'settings']) {
    await tap(`[data-page=${page}]`);
    assert.ok(await run(() => document.documentElement.scrollWidth <= innerWidth), `${page} bergeser ke samping`);
  }
  assert.deepEqual(tab.errors, []);
});

e2e('Password di PC: tombol salin lurus walau sebagian akun tanpa situs', async t => {
  const { run } = await laci(t);
  const lefts = await run(async m => {
    await T.create(m);
    for (const [title, url] of [['Satu', ''], ['Dua', 'contoh.com']]) await T.add('Password', 'Tambah password', { title, user: 'budi', secret: 'x', url });
    return ['Salin user', 'Salin password'].map(text => new Set([...document.querySelectorAll('.row button')].filter(b => b.textContent === text).map(b => Math.round(b.getBoundingClientRect().left))).size);
  }, MASTER);
  assert.deepEqual(lefts, [1, 1]);
});

e2e('HP: tombol + cukup besar dan tidak menutupi baris terakhir atau pesan', async t => {
  const { tab, run } = await laci(t);
  await run(() => {
    const items = Array.from({ length: 60 }, (_, n) => ({ id: 'i' + n, type: ['task', 'note', 'comic'][n % 3], title: 'Butir ' + n, due: '', status: 'Dibaca', chapter: 1, url: 'https://contoh.com/', updated: n + 1 }));
    localStorage['laci-open'] = JSON.stringify({ items, deleted: {}, labels: [], lastBackup: Date.now() });
  });
  await tab.cdp('Emulation.setDeviceMetricsOverride', { width: 360, height: 640, deviceScaleFactor: 1, mobile: true });
  await tab.open();
  await run(m => T.create(m), MASTER);
  for (const [page, title] of [['Tugas', 'Tambah tugas'], ['Catatan', 'Tambah catatan'], ['Komik', 'Tambah komik'], ['Password', 'Tambah password']]) {
    const r = await run(async (page, title) => {
      await T.click(page);
      const box = e => e.getBoundingClientRect(), hits = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
      const add = document.querySelector('[data-k=add]'), a = box(add);
      const free = add.contains(document.elementFromPoint(a.x + a.width / 2, a.y + a.height / 2));
      scrollTo(0, document.body.scrollHeight);
      const last = [...document.querySelectorAll('#view li')].at(-1), covered = !!last && hits(box(add), box(last));
      await T.click(title); const opened = document.querySelector('dialog h2').textContent; await T.click('Batal');
      return { free, size: Math.min(a.width, a.height) >= 44, covered, opened };
    }, page, title);
    assert.deepEqual(r, { free: true, size: true, covered: false, opened: title });
  }
  assert.equal(await run(async () => {
    await T.click('Komik'); await T.click('Tambah satu chapter Butir 2'); await T.sees('Urungkan'); document.querySelector('#toast').getAnimations().forEach(a => a.finish()); // diukur di posisi diamnya
    const [a, b] = ['#toast', '[data-k=add]'].map(s => document.querySelector(s).getBoundingClientRect());
    return a.bottom <= b.top || a.top >= b.bottom;
  }), true, 'pesan menutupi tombol +');
});

e2e('HP: area sentuh cukup besar, huruf seragam, daftar rapat', async t => {
  const { tab, run } = await laci(t);
  await run(() => {
    const d = n => { const x = new Date(); x.setDate(x.getDate() + n); return x.toLocaleDateString('sv'); };
    const items = [-2, 0, 0, 0, 1, 3, 5, 9].map((n, i) => ({ id: 't' + i, type: 'task', title: 'Tugas ' + i, due: d(n), updated: i + 1 }));
    items.push({ id: 'c', type: 'comic', title: 'Komik', status: 'Dibaca', chapter: 3, url: 'https://contoh.com/', updated: 1 }, ...['Ide', 'Resep', ''].map((label, i) => ({ id: 'n' + i, type: 'note', title: 'Catatan', label, body: 'Isi', updated: i + 1 })));
    localStorage['laci-open'] = JSON.stringify({ items, deleted: {}, labels: ['Ide', 'Resep'], lastBackup: 0 });
  });
  await tab.cdp('Emulation.setDeviceMetricsOverride', { width: 375, height: 760, deviceScaleFactor: 1, mobile: true });
  await tab.open();
  await run(m => T.create(m), MASTER);
  await run(() => T.add('Password', 'Tambah password', { title: 'Akun', user: 'budi', secret: 'x', url: 'contoh.com' }));
  const { small, fonts } = await run(async () => {
    const small = new Set(), fonts = new Set();
    const look = () => { for (const e of document.querySelectorAll('body *')) {
      const r = e.getBoundingClientRect();
      if (!e.checkVisibility() || r.width < 2 || e.closest('dialog:not([open])')) continue; // dialog yang sedang memudar bukan tujuan ketukan
      if ([...e.childNodes].some(n => n.nodeType === 3 && n.data.trim()) && !e.matches('.month button')) fonts.add(getComputedStyle(e).fontSize);
      if (e.matches('button,a,input,select,textarea,summary') && !e.closest('.days')) { const hit = (e.type === 'checkbox' ? e.closest('label') : e).getBoundingClientRect(); if (Math.min(hit.width, hit.height) < 44) small.add(e.outerHTML.slice(0, 90)); }
    } };
    for (const p of ['Hari ini', 'Tugas', 'Catatan', 'Komik', 'Password', 'Pengaturan']) { await T.click(p); look(); }
    for (const [p, b] of [['Tugas', 'Tambah tugas'], ['Catatan', 'Tambah catatan'], ['Password', 'Tambah password']]) { await T.click(p); await T.click(b); await new Promise(r => setTimeout(r, 300)); await T.wait(() => !document.querySelector('dialog[open]').getAnimations().length, 'dialog diam'); look(); await T.click('Batal'); }
    return { small: [...small], fonts: [...fonts] };
  });
  assert.deepEqual(small, []);
  assert.ok(fonts.length <= 5, `ukuran huruf: ${fonts}`);
  const { tasks, late } = await run(async () => {
    await T.click('Hari ini'); const late = document.querySelector('.late').textContent;
    await T.click('Tugas'); scrollTo(0, 0); const end = document.querySelector('nav').getBoundingClientRect().top;
    return { late, tasks: [...document.querySelectorAll('.row')].filter(r => r.getBoundingClientRect().bottom <= end).length };
  });
  assert.equal(late, '2 hari lalu');
  assert.ok(tasks >= 6, `hanya ${tasks} tugas terlihat`);
});

e2e('bagikan ke Laci: komik baru, komik lama diperbarui, juga offline, tanpa mengirim isinya ke server', async t => {
  const { site, tab, run } = await laci(t);
  await run(cached);
  // Meniru Chrome: POST dari halaman tanpa CSP yang berada di dalam jangkauan service worker.
  const share = async values => {
    await tab.cdp('Page.navigate', { url: `${site.url}style.css` });
    await sleep(300);
    await run(values => {
      const form = document.createElement('form');
      Object.assign(form, { method: 'post', enctype: 'multipart/form-data', action: 'bagikan' });
      for (const [name, value] of Object.entries(values)) form.append(Object.assign(document.createElement('input'), { name, value }));
      document.body.append(form); form.submit();
    }, values);
    await sleep(300);
    await tab.ready();
    return run(async () => { await T.wait(() => document.querySelector('dialog[open]'), 'formulir'); return { ...Object.fromEntries(new FormData(document.querySelector('dialog form'))), judul: document.querySelector('dialog h2').textContent, hash: location.hash }; });
  };
  const first = await share({ title: 'One Piece Chapter 1130 - Baca', text: 'https://contoh.com/rahasia/1130' });
  assert.deepEqual([first.judul, first.title, first.chapter, first.url, first.hash], ['Tambah komik', 'One Piece', '1130', 'https://contoh.com/rahasia/1130', '']);
  await run(async () => { await T.click('Simpan'); await T.closed(); });
  await tab.open();
  assert.equal(await run(() => !!document.querySelector('dialog[open]')), false);
  assert.ok(site.log.length > 5 && !site.log.some(l => l.includes('rahasia') || l.startsWith('POST')), site.log.join());
  site.stop();
  const next = await share({ title: 'ONE PIECE chapter 1131', text: 'https://contoh.com/rahasia/1131' });
  assert.deepEqual([next.judul, next.title, next.chapter], ['Ubah komik', 'One Piece', '1131']);
  await run(async () => { await T.click('Simpan'); await T.closed(); });
  const all = await run(() => T.stored());
  assert.deepEqual(all.map(c => [c.title, c.chapter, c.url]), [['One Piece', 1131, 'https://contoh.com/rahasia/1131']]);
  assert.deepEqual(tab.errors, []);
});

e2e('rubah melompat hanya saat tugas terakhir hari ini selesai, dan bisa dimatikan', async t => {
  const { tab, run } = await laci(t);
  const jumps = () => run(() => getComputedStyle(document.querySelector('#view header'), '::after').animationName);
  await run(async () => { for (const title of ['Satu', 'Dua']) { await T.fill({ title }); await T.click('Tambah'); } await T.click('Selesai: Satu'); });
  await sleep(800);
  assert.equal(await jumps(), 'nod'); // satu tugas selesai: hanya mengangguk
  await run(async () => { await T.click('Selesai: Dua'); await T.sees('Semua tugas hari ini selesai.'); });
  await sleep(800); // rubah melompat setelah centangnya selesai bergerak
  assert.equal(await jumps(), 'jump');
  await run(() => T.click('Urungkan'));
  assert.equal(await run(() => T.stored().filter(i => i.done).length), 1);
  await tab.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await run(() => T.click('Selesai: Dua'));
  assert.equal(await jumps(), 'none');
  await tab.cdp('Emulation.setEmulatedMedia', { features: [] });
  await run(async () => { await T.click('Pengaturan'); document.querySelector('[data-k=still]').click(); });
  await tab.open();
  await run(async () => { await T.click('Hari ini'); await T.click('Selesai (2)'); await T.click('Selesai: Dua'); });
  assert.equal(await run(() => T.stored().filter(i => i.done).length), 1);
  await run(() => T.click('Selesai: Dua'));
  assert.equal(await run(() => T.stored().filter(i => i.done).length), 2);
  await sleep(800);
  assert.equal(await jumps(), 'none');
});

e2e('Komik dan Catatan: saringan satu baris yang bisa digeser, dan pencarian di dalamnya', async t => {
  const { tab, run } = await laci(t);
  await run(() => {
    const labels = ['Resep', 'Ide', 'Belanja', 'Penting', 'Kerja', 'Kuliah', 'Sehat', 'Rumah'];
    const items = [['One Piece', 'Dibaca'], ['Blue Lock', 'Rencana'], ['Solo Leveling', 'Berhenti']].map(([title, status], i) => ({ id: 'c' + i, type: 'comic', title, status, updated: i + 1 }));
    items.push(...labels.map((label, i) => ({ id: 'n' + i, type: 'note', title: 'Catatan ' + label, label, body: i ? 'Isi' : 'Kunyit 3 ruas', updated: i + 1 })));
    localStorage['laci-open'] = JSON.stringify({ items, deleted: {}, labels, lastBackup: Date.now() });
  });
  await tab.cdp('Emulation.setDeviceMetricsOverride', { width: 375, height: 760, deviceScaleFactor: 1, mobile: true });
  await tab.cdp('Page.bringToFront');
  await tab.open();
  const bar = () => run(async () => { const b = document.querySelector('.slide'); for (let still = 0, x = b.scrollLeft; still < 10; x = b.scrollLeft) { await new Promise(r => requestAnimationFrame(r)); still = b.scrollLeft === x ? still + 1 : 0; } const r = b.getBoundingClientRect(), on = b.querySelector('[aria-pressed=true]').getBoundingClientRect(); return { x: b.scrollLeft, y: r.top + r.height / 2, high: r.height, more: b.scrollWidth > b.clientWidth, seen: on.left >= 0 && on.right <= innerWidth, on: b.querySelector('[aria-pressed=true]').textContent, wide: document.documentElement.scrollWidth > innerWidth }; });
  const titles = () => run(() => [...document.querySelectorAll('#view .title')].map(e => e.textContent));
  const type = value => run(value => { const i = document.querySelector('[data-k=find]'); i.focus(); i.value = value; i.dispatchEvent(new Event('input', { bubbles: true })); return i.isConnected && document.activeElement === i; }, value);
  for (const [page, last, query, expected] of [['Komik', 'Berhenti', 'blue', ['Blue Lock']], ['Catatan', 'Rumah', 'KUNYIT', ['Catatan Resep']]]) {
    await run(p => T.click(p), page);
    let b = await bar();
    assert.ok(b.high < 60 && b.more && !b.wide, JSON.stringify(b));
    // Geser dengan mouse: barisnya bergerak, saringannya tidak ikut tertekan.
    const mouse = (type, x) => tab.cdp('Input.dispatchMouseEvent', { type, x, y: b.y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
    await mouse('mousePressed', 300); for (const x of [250, 180, 120]) await mouse('mouseMoved', x); await mouse('mouseReleased', 120);
    b = await bar();
    assert.ok(b.x > 30 && b.on === 'Semua', JSON.stringify(b));
    assert.equal(await type(query), true);
    assert.deepEqual(await titles(), expected);
    await run(l => T.click(l), last);
    b = await bar();
    assert.ok(b.on === last && b.seen && b.x > 0, JSON.stringify(b));
    await run(l => T.sees(`yang cocok di ${l}`), last);
    await type('');
    assert.equal((await titles()).length, 1);
    await run(() => T.click('Semua'));
    assert.ok((await bar()).seen);
    await type(query);
    await run(async p => { await T.click('Hari ini'); await T.click(p); }, page);
    assert.ok((await titles()).length > 1); // pencarian lama tidak tertinggal
  }
  assert.deepEqual(tab.errors, []);
});

e2e('kartu catatan: judul di atas, jenisnya cukup dari warna, kecuali warnanya kembar', async t => {
  const { tab, run } = await laci(t);
  const seed = labels => run(labels => {
    const items = labels.map((label, i) => ({ id: 'n' + i, type: 'note', title: i ? 'Catatan ' + label : 'Resep soto ayam Lamongan dengan koya gurih', label, body: 'Isi', pinned: !i, updated: 99 - i }));
    localStorage['laci-open'] = JSON.stringify({ items, deleted: {}, labels, lastBackup: Date.now() });
  }, labels);
  const card = async () => { await tab.open(); return run(async () => {
    await T.click('Catatan');
    const b = document.querySelector('[data-k=on0]'), label = b.firstChild, title = b.querySelector('.title'), text = document.createRange(), box = b.getBoundingClientRect();
    text.selectNodeContents(title);
    const words = text.getBoundingClientRect(), pin = b.querySelector('.pin').getBoundingClientRect();
    return { label: label.textContent, seen: label.offsetWidth > 1, top: words.top - box.top, lines: text.getClientRects().length, clear: words.right <= pin.left, rule: parseFloat(getComputedStyle(title, '::after').top) + parseFloat(getComputedStyle(title, '::after').marginTop) + box.top - words.bottom, below: b.querySelector('.sub').getBoundingClientRect().top - words.bottom };
  }); };
  await tab.cdp('Emulation.setDeviceMetricsOverride', { width: 320, height: 760, deviceScaleFactor: 1, mobile: true });
  await seed(['Resep', 'Ide']);
  const r = await card();
  assert.ok(r.label === 'Resep' && !r.seen && r.top < 22 && r.lines > 1 && r.clear && r.rule >= 0 && r.rule < r.below, JSON.stringify(r));
  await seed(['Resep', 'Ide', 'Belanja', 'Penting', 'Kerja', 'Kuliah', 'Sehat', 'Rumah', 'Hobi']); // Hobi kebagian warna Resep
  assert.equal((await card()).seen, true);
  assert.deepEqual(tab.errors, []);
});

e2e('Hari ini: pilih hari digeser halus, dan langsung jika animasi dikurangi', async t => {
  const { tab, run } = await laci(t);
  const pick = n => run(n => {
    document.querySelector(`[data-k=d${n}]`).click();
    const moving = document.getAnimations().filter(a => a.effect.getTiming().duration === 440);
    return { count: moving.length, from: moving.find(a => a.effect.pseudoElement)?.effect.getKeyframes()[0].transform ?? '', on: document.querySelector('.week [aria-pressed=true]').dataset.k };
  }, n);
  const right = await pick(4), left = await pick(1);
  assert.deepEqual([right.count, right.on, left.on], [3, 'd4', 'd1']);
  assert.match(right.from, /translateX\(-\d/);
  assert.match(left.from, /translateX\(\d/);
  assert.equal((await pick(1)).count, 0);
  await run(async () => { await T.fill({ title: 'Besok' }); await T.click('Tambah'); await T.sees('Besok'); });
  await tab.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  assert.equal((await pick(5)).count, 0);
  assert.deepEqual(tab.errors, []);
});

e2e('pindah bagian dan perubahan daftar bergerak halus, dan langsung jika animasi dikurangi', async t => {
  const { tab, run } = await laci(t);
  await run(() => { localStorage['laci-open'] = JSON.stringify({ items: ['A', 'B', 'C'].map((title, i) => ({ id: title, type: 'note', title, label: '', body: '', pinned: false, updated: 9 - i })), deleted: {}, labels: [], lastBackup: Date.now() }); });
  await tab.cdp('Emulation.setDeviceMetricsOverride', { width: 375, height: 760, deviceScaleFactor: 1, mobile: true });
  await tab.open();
  const moves = (page, ms) => run((page, ms) => {
    if (page) document.querySelector(`[data-page=${page}]`).click();
    return { from: document.getAnimations().filter(a => a.effect.getTiming().duration === ms).map(a => a.effect.getKeyframes()[0].transform ?? '').filter(Boolean), wide: document.documentElement.scrollWidth > innerWidth };
  }, page, ms);
  const right = await moves('note', 400), left = await moves('today', 400);
  assert.ok(right.from.length && right.from.every(v => v === 'translateX(28px)') && !right.wide, JSON.stringify(right));
  assert.ok(left.from.length && left.from.every(v => v === 'translateX(-28px)') && !left.wide, JSON.stringify(left));
  assert.equal((await moves('today', 400)).from.length, 0); // menekan bagian yang sama tidak memutar ulang
  // C disematkan: naik ke atas, A dan B turun.
  await run(async () => { await T.click('Catatan'); await new Promise(r => setTimeout(r, 500)); document.querySelector('[data-k=oC]').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); });
  const pinned = await run(() => { [...document.querySelectorAll('dialog button')].find(b => b.textContent === 'Sematkan').click(); return document.getAnimations().filter(a => a.effect.target.matches('li') && a.effect.getTiming().duration === 360).length; });
  assert.equal(pinned, 3);
  await tab.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await sleep(350);
  assert.equal((await moves('comic', 400)).from.length, 0);
  assert.deepEqual(tab.errors, []);
});

e2e('mencentang tugas: langsung tersimpan, bergerak dulu, baru barisnya pindah', async t => {
  const { tab, run } = await laci(t);
  await run(() => { localStorage['laci-open'] = JSON.stringify({ items: ['A', 'B', 'C'].map((title, i) => ({ id: title, type: 'task', title, note: '', due: '', done: 0, updated: i + 1 })), deleted: {}, labels: [], lastBackup: Date.now() }); });
  await tab.open();
  await run(() => T.click('Tugas'));
  const tick = id => run(id => {
    document.querySelector(`[data-k=c${id}]`).click();
    return { saved: T.stored().filter(i => i.done).map(i => i.id).sort().join(''), moving: document.querySelectorAll('.ticked').length, rows: document.querySelectorAll('#view .list:not(details .list) .title').length };
  }, id);
  // Dua tugas dicentang beruntun: yang kedua tidak bergeser sebelum jari sampai.
  assert.deepEqual(await tick('A'), { saved: 'A', moving: 1, rows: 3 });
  assert.deepEqual(await tick('B'), { saved: 'AB', moving: 2, rows: 3 });
  await run(() => T.sees('Selesai (2)'));
  assert.equal(await run(() => document.querySelectorAll('.ticked').length), 0);
  // Berubah pikiran selagi bergerak, lalu pindah bagian selagi bergerak.
  await tick('C');
  assert.equal((await tick('C')).saved, 'AB');
  await tick('C');
  await run(() => T.click('Komik')); await sleep(800);
  assert.equal(await run(() => document.querySelector('h1').textContent), 'Komik');
  await run(() => T.click('Tugas'));
  await run(() => T.sees('Selesai (3)'));
  await tab.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await run(() => { document.querySelector('details').open = true; });
  await tick('A');
  assert.deepEqual(await tick('A'), { saved: 'ABC', moving: 0, rows: 0 });
  assert.deepEqual(tab.errors, []);
});

e2e('pengingat backup: hanya di Hari ini, bisa ditutup, dan kembali setelah 14 hari', async t => {
  const { tab, run } = await laci(t);
  const shown = () => run(() => { const r = document.querySelector('#remind'); return getComputedStyle(r).display !== 'none' && r.innerText.split('\n')[0]; });
  assert.equal(await shown(), false); // belum ada data
  await run(() => { localStorage['laci-open'] = JSON.stringify({ items: [{ id: 'a', type: 'note', title: 'A', label: '', body: '', updated: 1 }], deleted: {}, labels: [], lastBackup: 0 }); });
  await tab.open();
  assert.equal(await shown(), 'Belum dibackup.');
  await run(() => T.click('Tugas'));
  assert.equal(await shown(), false);
  await run(() => T.click('Hari ini'));
  assert.ok(await shown());
  await run(() => T.click('Tutup pengingat'));
  assert.equal(await shown(), false);
  await tab.open();
  assert.equal(await shown(), false);
  await run(() => { localStorage['laci-nanti'] = String(Date.now() - 15 * 86400_000); });
  await tab.open();
  assert.ok(await shown());
  await run(() => { const d = JSON.parse(localStorage['laci-open']); d.lastBackup = Date.now() - 86400_000; localStorage['laci-open'] = JSON.stringify(d); });
  await tab.open();
  assert.equal(await shown(), false);
  assert.deepEqual(tab.errors, []);
});

e2e('bintang di kepala halaman bergerak terus, dan diam jika dimatikan atau animasi dikurangi', async t => {
  const { tab, run } = await laci(t);
  const drift = () => run(() => document.getAnimations().find(a => a.animationName === 'drift' && a.effect.target.matches('.sky'))?.currentTime ?? null);
  const first = await drift();
  await sleep(300);
  await run(async () => { await T.fill({ title: 'A' }); await T.click('Tambah'); await T.click('Catatan'); });
  const phase = await run(() => { const a = document.getAnimations().find(a => a.animationName === 'drift' && a.effect.target.matches('.sky')); return Math.abs(a.currentTime - a.effect.getTiming().delay - performance.now()); });
  assert.ok(first !== null && phase < 100, `${first} ${phase}`); // digambar ulang tanpa mengulang dari awal
  await tab.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  assert.equal(await drift(), null);
  await tab.cdp('Emulation.setEmulatedMedia', { features: [] });
  await run(async () => { await T.click('Pengaturan'); document.querySelector('[data-k=still]').click(); });
  assert.equal(await drift(), null);
});

e2e('Tugas: dicari di tempat, termasuk yang sudah selesai, dan hanya satu tombol tambah', async t => {
  const { tab, run } = await laci(t);
  await run(() => T.click('Tugas'));
  await run(() => T.sees('Belum ada tugas'));
  await run(() => { localStorage['laci-open'] = JSON.stringify({ items: [['Beli beras', 0], ['Bayar listrik', 0], ['Beli telur', 5]].map(([title, done], i) => ({ id: 't' + i, type: 'task', title, note: i === 1 ? 'token' : '', due: '', done, updated: i + 1 })), deleted: {}, labels: [], lastBackup: Date.now() }); });
  await tab.open();
  await run(() => T.click('Tugas'));
  const type = value => run(value => { const i = document.querySelector('[data-k=find]'); i.focus(); i.value = value; i.dispatchEvent(new Event('input', { bubbles: true })); return { kept: document.activeElement === i, titles: [...document.querySelectorAll('#view .title')].filter(e => e.checkVisibility()).map(e => e.textContent) }; }, value);
  assert.equal(await run(() => [...document.querySelectorAll('#view button')].filter(b => /tambah/i.test(b.textContent)).length), 1);
  assert.deepEqual(await type('BELI'), { kept: true, titles: ['Beli beras', 'Beli telur'] });
  assert.deepEqual((await type('token')).titles, ['Bayar listrik']);
  await type('tidak ada'); await run(() => T.sees('Tidak ada tugas yang cocok. Coba kata lain.'));
  // Tugas baru langsung terlihat walau pencarian tadi tidak cocok dengannya.
  await run(async () => { await T.click('Tambah tugas'); await T.fill({ title: 'Cuci motor' }); await T.click('Simpan'); await T.closed(); });
  assert.deepEqual((await run(() => [...document.querySelectorAll('#view .title')].filter(e => e.checkVisibility()).map(e => e.textContent))).sort(), ['Bayar listrik', 'Beli beras', 'Cuci motor']);
  assert.deepEqual(tab.errors, []);
});

e2e('jenis catatan: dipilih dari dropdown, dan jenis baru dibuat di dalamnya', async t => {
  const { tab, run } = await laci(t);
  const r = await run(async () => {
    await T.click('Catatan'); await T.click('Tambah catatan');
    const select = document.querySelector('[name=label]'), fresh = document.querySelector('[name=newLabel]');
    const out = { tag: select.tagName, first: [...select.options].map(o => o.text), hidden: fresh.checkVisibility() };
    await T.fill({ title: 'Lari pagi', label: ' ' });
    out.focused = document.activeElement === fresh;
    await T.click('Simpan'); out.emptyRefused = document.querySelector('dialog').open;
    await T.fill({ newLabel: '   ' }); await T.click('Simpan'); await T.sees('Isi nama jenis barunya dulu.');
    await T.fill({ newLabel: ' Olahraga ' }); await T.click('Simpan'); await T.closed();
    await T.open('Lari pagi');
    out.kept = document.querySelector('[name=label]').value;
    await T.fill({ label: '' }); await T.click('Simpan'); await T.closed();
    return { ...out, saved: T.stored().map(i => [i.label, 'newLabel' in i]) };
  });
  assert.deepEqual(r, { tag: 'SELECT', first: ['Tanpa jenis', 'Ide', 'Penting', 'Belanja', 'Resep', 'Buat jenis baru…'], hidden: false, focused: true, emptyRefused: true, kept: 'Olahraga', saved: [['', false]] });
  assert.deepEqual(tab.errors, []);
});

e2e('gulir ke tempat lain meluncur, dan langsung kalau perangkat mengurangi gerakan', async t => {
  const { tab, run } = await laci(t);
  const labels = ['Resep masakan', 'Ide konten', 'Belanja bulanan', 'Penting sekali', 'Kerja kantor', 'Kuliah malam'];
  await seed(run, labels.flatMap((label, n) => [1, 2].map(i => ({ type: 'note', title: `Catatan ${n}${i}`, label, body: 'isi '.repeat(40) }))), labels);
  // Mencatat posisi di setiap gambar layar: berapa langkah, dan di mana berhentinya.
  const track = (key, read) => run(async (key, read) => {
    const at = () => Math.round(read === 'layar' ? scrollY : read === 'saringan' ? document.querySelector('.chips').scrollLeft : [...document.querySelectorAll('dialog, dialog *')].reduce((sum, e) => sum + e.scrollTop, 0));
    const seen = [at()], on = [...document.querySelectorAll('dialog[open] .date, [data-k]')].find(e => key === 'date' ? e.matches('.date') : e.dataset.k === key); on.click();
    for (let still = 0; still < 20;) { await new Promise(r => requestAnimationFrame(r)); if (at() === seen.at(-1)) still++; else { still = 0; seen.push(at()); } }
    return { from: seen[0], to: seen.at(-1), steps: seen.length - 1 };
  }, key, read);
  const results = [];
  for (const value of ['no-preference', 'reduce']) {
    await tab.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value }] });
    await tab.cdp('Emulation.setDeviceMetricsOverride', { width: 375, height: 520, deviceScaleFactor: 1, mobile: true });
    await tab.cdp('Page.bringToFront'); // tab di belakang jarang digambar
    await tab.open(); await run(async () => { await T.click('Catatan'); scrollTo(0, 1e5); });
    // Detik pertama browser baru masih tersendat menyiapkan gambar: tunggu sampai 30 gambar layar berturut-turut lancar.
    await run(async () => { for (let calm = 0, last = performance.now(); calm < 30;) { const now = await new Promise(r => requestAnimationFrame(() => r(performance.now()))); calm = now - last < 40 && !document.querySelector('.warm') ? calm + 1 : 0; last = now; } });
    const page = await track('next', 'layar'), chip = await track('fKuliah malam', 'saringan');
    await run(async () => { await T.click('Tugas'); await T.click('Tambah tugas'); }); await sleep(400);
    results.push({ page, chip, calendar: await track('date', 'formulir') });
    assert.ok(await run(() => { const b = document.activeElement.getBoundingClientRect(); return document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2) === document.activeElement && document.activeElement.matches('.days button'); }), 'tanggal terpilih tertutup');
  }
  const [smooth, calm] = results;
  for (const part of ['page', 'chip', 'calendar']) {
    assert.ok(smooth[part].steps > 4, `${part} melompat: ${JSON.stringify(smooth[part])}`);
    assert.equal(calm[part].steps, 1, `${part} tidak langsung: ${JSON.stringify(calm[part])}`);
    assert.ok(Math.abs(smooth[part].to - calm[part].to) <= 3, `${part} berhenti di tempat lain: ${JSON.stringify([smooth[part], calm[part]])}`);
  }
  assert.deepEqual(tab.errors, []);
});

e2e('Lanjut baca bisa ditarik dengan mouse, juga dari sampul bergambar', async t => {
  const { tab, run } = await laci(t);
  const cover = await run(() => { const c = document.createElement('canvas'); c.width = 60; c.height = 90; c.getContext('2d').fillRect(0, 0, 60, 90); return c.toDataURL('image/jpeg'); });
  await seed(run, [0, 1, 2, 3, 4].map(n => ({ type: 'comic', title: 'Komik ' + n, status: 'Dibaca', chapter: 1, cover })));
  await tab.cdp('Emulation.setDeviceMetricsOverride', { width: 480, height: 800, deviceScaleFactor: 1, mobile: false });
  await tab.open();
  const at = await run(() => { const shelf = document.querySelector('.strip .shelf'); shelf.scrollIntoView({ block: 'center' }); const b = shelf.querySelectorAll('img')[2].getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + 30 }; });
  const mouse = (type, by) => tab.cdp('Input.dispatchMouseEvent', { type, x: at.x - by, y: at.y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
  await mouse('mousePressed', 0); for (const by of [20, 60, 110]) await mouse('mouseMoved', by); await mouse('mouseReleased', 110);
  assert.deepEqual(await run(() => [Math.round(document.querySelector('.strip .shelf').scrollLeft), !!document.querySelector('dialog[open]')]), [110, false]);
  assert.deepEqual(tab.errors, []);
});

e2e('catatan dibagi 6 per halaman: pindah halaman, mencari, menyaring, dan menghapus isi halaman terakhir', async t => {
  const { tab, run } = await laci(t);
  const seed = n => run(n => { localStorage['laci-open'] = JSON.stringify({ items: Array.from({ length: n }, (_, i) => ({ id: 'n' + i, type: 'note', title: 'Catatan ' + (i + 1), label: i < 7 ? 'Ide' : '', body: '', pinned: false, updated: 1000 - i })), deleted: {}, labels: ['Ide'], lastBackup: Date.now() }); }, n);
  await seed(13);
  await tab.open();
  const see = () => run(() => ({ titles: [...document.querySelectorAll('#view .note .title')].map(e => e.textContent.slice(8)).join(), pages: [...document.querySelectorAll('.pager button, .pager span')].slice(1, -1).map(e => e.hasAttribute('aria-current') ? `[${e.textContent}]` : e.textContent).join(' ') }));
  const click = (...names) => run(async names => { for (const n of names) await T.click(n); }, names);
  await click('Catatan');
  assert.deepEqual(await see(), { titles: '1,2,3,4,5,6', pages: '[1] 2 3' });
  await click('Halaman berikutnya');
  assert.deepEqual(await see(), { titles: '7,8,9,10,11,12', pages: '1 [2] 3' });
  await click('Halaman 3');
  assert.deepEqual(await see(), { titles: '13', pages: '1 2 [3]' });
  // Catatan terakhir di halaman 3 dihapus: mundur ke halaman 2, bukan halaman kosong.
  await run(async () => { document.querySelector('.note').click(); await T.click('Ubah'); await T.click('Hapus'); await T.closed(); });
  assert.deepEqual(await see(), { titles: '7,8,9,10,11,12', pages: '1 [2]' });
  await click('Ide');
  assert.deepEqual(await see(), { titles: '1,2,3,4,5,6', pages: '[1] 2' });
  await click('Halaman 2');
  await run(() => T.fill({}));
  await run(() => { const i = document.querySelector('[data-k=find]'); i.value = 'Catatan 3'; i.dispatchEvent(new Event('input', { bubbles: true })); });
  assert.deepEqual(await see(), { titles: '3', pages: '' }); // pencarian mencakup semua halaman
  await seed(60); await tab.open();
  await click('Catatan');
  assert.equal((await see()).pages, '[1] 2 3 … 10');
  await click('Halaman 3', 'Halaman berikutnya');
  assert.equal((await see()).pages, '1 … [4] … 10');
  await click('Halaman 10');
  assert.equal((await see()).pages, '1 … 8 9 [10]');
  assert.equal(await run(() => document.querySelector('[aria-label="Halaman berikutnya"]').disabled), true);
  await run(async () => { await T.click('Tambah catatan'); await T.fill({ title: 'Catatan baru' }); await T.click('Simpan'); await T.closed(); });
  assert.match((await see()).titles, /^baru,1,/);
  // Komik: 10 per halaman, dan pindah bagian selalu mulai dari halaman pertama.
  await run(() => { localStorage['laci-open'] = JSON.stringify({ items: Array.from({ length: 23 }, (_, i) => ({ id: 'c' + i, type: 'comic', title: 'Komik ' + String(i + 1).padStart(2, '0'), status: 'Dibaca', chapter: 1, updated: 1000 - i })), deleted: {}, labels: [], lastBackup: Date.now() }); });
  await tab.open();
  const comics = () => run(() => [...document.querySelectorAll('#view .title')].map(e => e.textContent.slice(6)));
  await click('Komik');
  assert.equal((await comics()).length, 10);
  await click('Halaman 3');
  assert.deepEqual(await comics(), ['21', '22', '23']);
  await click('Hari ini', 'Komik');
  assert.equal((await comics())[0], '01');
  await run(async () => { await T.click('Tambah komik'); await T.fill({ title: 'Komik 15b' }); await T.click('Simpan'); await T.closed(); });
  assert.ok((await comics()).includes('15b')); // komik baru langsung terlihat walau ada di halaman 2
  assert.deepEqual(tab.errors, []);
});

e2e('catatan ditahan: sematkan, lepas, hapus, dan tidak terbuka saat digulir', async t => {
  const { tab, run } = await laci(t);
  await run(() => { localStorage['laci-open'] = JSON.stringify({ items: Array.from({ length: 12 }, (_, i) => ({ id: 'n' + i, type: 'note', title: 'Catatan ' + i, label: '', body: 'Isi', pinned: false, updated: 100 - i })), deleted: {}, labels: [], lastBackup: Date.now() }); });
  await tab.cdp('Emulation.setDeviceMetricsOverride', { width: 375, height: 760, deviceScaleFactor: 1, mobile: true });
  await tab.cdp('Emulation.setTouchEmulationEnabled', { enabled: true });
  await tab.cdp('Page.bringToFront');
  await tab.open();
  await run(() => T.click('Catatan'));
  // Kartunya mungkin masih meluncur ke tempat barunya.
  const at = title => run(async title => { await Promise.all(document.querySelector('#view').getAnimations({ subtree: true }).filter(a => a.effect.getTiming().iterations !== Infinity).map(a => a.finished)); const r = [...document.querySelectorAll('.note')].find(b => b.querySelector('.title').textContent === title).getBoundingClientRect(); return { x: r.x + 80, y: r.y + r.height / 2 }; }, title);
  const touch = (type, p) => tab.cdp('Input.dispatchTouchEvent', { type, touchPoints: p ? [p] : [] });
  const hold = async (title, ms = 750) => { const p = await at(title); await touch('touchStart', p); await sleep(ms); await touch('touchEnd'); await sleep(150); };
  const menu = () => run(() => document.querySelector('dialog[open]')?.innerText.split(/\n+/).filter(Boolean) ?? null);
  const first = () => run(() => document.querySelector('.note .title').textContent);

  // Jari diangkat tepat di atas tombol menu: tidak boleh ada yang tertekan.
  for (const title of ['Catatan 0', 'Catatan 1', 'Catatan 2']) {
    await hold(title);
    assert.deepEqual(await menu(), [title, 'Sematkan', 'Hapus', 'Batal']);
    // Sentuhan berikutnya di dalam menu harus bekerja lagi.
    const p = await run(() => { const r = [...document.querySelectorAll('dialog button')].at(-1).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
    await touch('touchStart', p); await touch('touchEnd');
    await run(() => T.closed());
  }
  assert.equal(await run(() => T.stored().filter(i => !i.pinned).length), 12);
  await hold('Catatan 1');
  await run(async () => { await T.click('Sematkan'); await T.closed(); });
  assert.equal(await first(), 'Catatan 1');
  await hold('Catatan 1');
  assert.deepEqual(await menu(), ['Catatan 1', 'Lepas sematan', 'Hapus', 'Batal']);
  await run(async () => { await T.click('Lepas sematan'); await T.closed(); });
  assert.equal(await run(() => T.stored().some(i => i.pinned)), false);
  await hold('Catatan 2');
  await run(async () => { await T.click('Hapus'); await T.closed(); });
  assert.equal(await run(() => T.stored().length), 11);
  await run(() => T.click('Urungkan'));
  assert.equal(await run(() => T.stored().length), 12);

  // Menggulir dengan jari tidak membuka menu.
  await run(() => scrollTo(0, 0));
  const p = await at('Catatan 1');
  await touch('touchStart', p); for (let d = 20; d <= 100; d += 20) await touch('touchMove', { x: p.x, y: p.y - d });
  await sleep(700); assert.equal(await menu(), null); await touch('touchEnd');
  // Sentuhan biasa tetap membuka catatannya.
  await run(() => scrollTo(0, 0)); await sleep(300);
  await hold('Catatan 1', 60);
  assert.equal(await run(() => T.wait(() => document.querySelector('dialog h2'), 'catatan').then(e => e.textContent)), 'Catatan 1');
  await run(async () => { await T.click('Tutup'); await T.closed(); });
  // Klik kanan di PC.
  await run(() => document.querySelector('.note').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })));
  assert.equal((await menu())[1], 'Sematkan');
  assert.deepEqual(tab.errors, []);
});

for (const pet of ['rubah', 'panda']) e2e(`${pet} bergerak di setiap bagian, dan diam jika dimatikan atau animasi dikurangi`, async t => {
  const { tab, run } = await laci(t);
  await run(pet => { if (pet !== 'rubah') localStorage['laci-gambar'] = pet; }, pet);
  await tab.open();
  const { readFile } = await import('node:fs/promises');
  // Berkas yang dipakai diperiksa langsung: membandingkan gambar layar tertipu derau satu piksel dari Chrome.
  const poses = async () => {
    const out = {};
    for (const page of ['Hari ini', 'Tugas', 'Catatan', 'Komik', 'Password', 'Pengaturan']) {
      const url = await run(async page => { await T.click(page); return getComputedStyle(document.querySelector('#view header'), '::after').backgroundImage.slice(5, -2); }, page);
      const [file, hash] = url.split('/').pop().split('#'), svg = await readFile(new URL(file, import.meta.url), 'utf8');
      // Gambar pose hanya bergerak lewat #gerak: setiap animasinya harus berada di bawah :target.
      const always = svg.split('\n').some(l => /animation:/.test(l) && !/:target/.test(l)), onHash = /id="gerak"/.test(svg) && /:target [^{]+\{animation:/.test(svg);
      out[page] = [file, always || (hash === 'gerak' && onHash)];
    }
    return out;
  };
  const moving = await poses();
  assert.ok(Object.values(moving).every(([, moves]) => moves), JSON.stringify(moving));
  assert.equal(new Set(Object.values(moving).map(([file]) => file)).size, 5); // hanya Pengaturan yang meminjam gambar Hari ini
  assert.ok(Object.values(moving).every(([file]) => file.startsWith(pet)), JSON.stringify(moving));
  const still = async () => { const p = await poses(); assert.ok(Object.values(p).every(([, moves]) => !moves), JSON.stringify(p)); };
  await tab.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await still();
  await tab.cdp('Emulation.setEmulatedMedia', { features: [] });
  await run(async () => { await T.click('Pengaturan'); document.querySelector('[data-k=still]').click(); });
  await still();
  await tab.open();
  await still();
  assert.deepEqual(tab.errors, []);
});

for (const pet of ['rubah', 'panda']) e2e(`latar menu bergerak pelan di PC, diam jika dimatikan, dan tidak ada di HP, gambar ${pet}`, async t => {
  const { tab, run } = await laci(t);
  await tab.cdp('Emulation.setDeviceMetricsOverride', { width: 1200, height: 800, deviceScaleFactor: 1, mobile: false });
  await run(pet => { if (pet !== 'rubah') localStorage['laci-gambar'] = pet; }, pet);
  await tab.open();
  const at = () => run(() => getComputedStyle(document.querySelector('#app'), '::before').transform);
  const moves = async () => { const a = await at(); await sleep(400); return a !== await at(); };
  const wide = () => run(() => [document.documentElement.scrollWidth <= innerWidth, document.elementFromPoint(600, 400).closest('main') !== null]);
  assert.ok(await moves());
  assert.deepEqual(await wide(), [true, true]); // lapisannya tidak melebarkan halaman atau menutupi isi
  await tab.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  assert.ok(!await moves());
  await tab.cdp('Emulation.setEmulatedMedia', { features: [] });
  await run(async () => { await T.click('Pengaturan'); document.querySelector('[data-k=still]').click(); });
  assert.ok(!await moves());
  await tab.cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  assert.equal(await run(() => getComputedStyle(document.querySelector('#app'), '::before').content), 'none');
  assert.deepEqual(tab.errors, []);
});

e2e('tema panda: dipilih di Pengaturan, tersimpan, berguling saat semua selesai, dan gambarnya ada saat offline', async t => {
  const { tab, run } = await laci(t);
  const bar = () => run(() => document.querySelector('meta[name=theme-color]').content), fox = await bar();
  await run(async () => { await T.click('Pengaturan'); document.querySelector('[data-k=gpanda]').click(); await T.wait(() => document.documentElement.hasAttribute('data-panda'), 'tema panda'); });
  assert.equal(await run(() => document.querySelector('[data-k=gpanda]').getAttribute('aria-pressed')), 'true');
  assert.deepEqual(await run(() => [...document.querySelectorAll('[data-k=slook] + .inside [role=group]')].map(g => `${g.ariaLabel}: ${[...g.children].map(b => b.ariaLabel ?? b.textContent)}`)), ['Hewan: Rubah,Panda', 'Warna: Ikut perangkat,Terang,Gelap']);
  await tab.open();
  assert.ok(await run(() => document.documentElement.hasAttribute('data-panda')));
  assert.notEqual(await bar(), fox);
  await run(async () => { await T.click('Hari ini'); await T.fill({ title: 'Satu' }); await T.click('Tambah'); await T.click('Selesai: Satu'); });
  await sleep(800);
  assert.equal(await run(() => getComputedStyle(document.querySelector('#view header'), '::after').animationName), 'guling');
  await run(cached);
  const missing = await run(async () => {
    const css = await (await caches.match('style.css')).text(), files = [...new Set([...css.matchAll(/url\(([a-z-]+\.svg)/g)].map(m => m[1]))], out = files.length > 10 ? [] : ['daftar kosong'];
    for (const f of files) if (!await caches.match(f)) out.push(f);
    return out;
  });
  assert.deepEqual(missing, []);
  await run(async () => { await T.click('Pengaturan'); document.querySelector('[data-k=g]').click(); await T.wait(() => !document.documentElement.hasAttribute('data-panda'), 'tema rubah'); });
  assert.equal(await bar(), fox);
  assert.deepEqual(tab.errors, []);
});

for (const pet of ['rubah', 'panda']) e2e(`terang dan gelap: semua teks terbaca, gambar ${pet}`, async t => {
  const { tab, run } = await laci(t);
  await run(pet => { if (pet !== 'rubah') localStorage['laci-gambar'] = pet; }, pet);
  await tab.open();
  await run(() => {
    const day = n => { const x = new Date(); x.setDate(x.getDate() + n); return x.toLocaleDateString('sv'); }, labels = 'abcdefgh'.split('');
    const items = [[-2, 0], [0, 0], [1, 0], [0, 1]].map(([n, done], i) => ({ id: 't' + i, type: 'task', title: 'Tugas ' + i, note: 'Keterangan', due: day(n), done, updated: i + 1 }));
    items.push({ id: 'c', type: 'comic', title: 'Komik', status: 'Dibaca', chapter: 3, url: 'https://contoh.com/', updated: 1 }, ...[...labels, ''].map((label, i) => ({ id: 'n' + i, type: 'note', title: 'Catatan', label, body: i % 2 ? 'Isi' : '☐ Isi\n☑ Sudah', updated: i + 1 })));
    localStorage['laci-open'] = JSON.stringify({ items, deleted: {}, labels, lastBackup: 0 });
  });
  await tab.open();
  const sheets = {};
  for (const value of ['light', 'dark']) {
    await tab.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }, { name: 'prefers-reduced-motion', value: 'reduce' }] });
    await run(value => T.wait(() => document.documentElement.hasAttribute('data-dark') === (value === 'dark'), `tema ${value}`), value);
    const { low, seen, sheet } = await run(async () => {
      const low = new Set(); let seen = 0;
      const parse = c => c.match(/[\d.]+/g).map(Number);
      const lum = c => { const [r, g, b] = c.map(v => (v /= 255) <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4); return .2126 * r + .7152 * g + .0722 * b; };
      const root = getComputedStyle(document.documentElement).backgroundColor;
      const behind = e => {
        for (; e; e = e.parentElement) {
          if (e.matches('nav [aria-current], .week [aria-pressed=true]')) return parse(root); // latarnya di ::before
          const c = parse(getComputedStyle(e).backgroundColor);
          if (c.length < 4 || c[3] === 1) return c;
        }
        return parse(root);
      };
      const look = where => { for (const e of document.querySelectorAll('body *')) {
        if (!e.checkVisibility() || e.matches('header h1') || ![...e.childNodes].some(n => n.nodeType === 3 && n.data.trim())) continue;
        const a = lum(parse(getComputedStyle(e).color).slice(0, 3)), b = lum(behind(e).slice(0, 3)), ratio = (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
        seen++;
        if (ratio < 4.5) low.add(`${where}: "${e.textContent.slice(0, 20)}" ${ratio.toFixed(2)}`);
      } };
      for (const p of ['Hari ini', 'Tugas', 'Catatan', 'Komik', 'Password', 'Pengaturan']) { await T.click(p); look(p); }
      await T.click('Tugas'); await T.click('Tambah tugas'); document.querySelector('.date').click(); look('formulir'); await T.click('Hari ini'); document.querySelector('.date').click(); look('kalender');
      document.querySelector('dialog').close(); await T.closed();
      await T.click('Catatan'); await T.click('Tambah catatan'); const kind = document.querySelector('[name=label]');
      for (const o of [...kind.options]) { kind.value = o.value; kind.dispatchEvent(new Event('input', { bubbles: true })); look(`catatan ${o.value}`); }
      document.querySelector('dialog').close(); await T.closed();
      for (const n of [...document.querySelectorAll('.note')]) { n.click(); look('baca catatan'); await T.click('Tutup'); await T.closed(); }
      await T.click('Komik'); await T.click('Tambah satu chapter Komik'); look('pesan');
      return { low: [...low], seen, sheet: root };
    });
    assert.deepEqual(low, [], value);
    assert.ok(seen > 100);
    sheets[value] = sheet;
  }
  assert.notEqual(sheets.light, sheets.dark);
});

e2e('dipasang di subfolder seperti /laci/: manifest dan salinan offline tetap jalan', async t => {
  const site = await serve(t); site.url += 'laci/';
  const tab = await (await device(t, site)).tab();
  await tab.run(cached);
  assert.ok((await tab.run(async () => (await (await caches.open('laci-1')).keys()).map(r => r.url))).every(u => u.startsWith(site.url)));
  const { errors, manifest } = await tab.cdp('Page.getAppManifest');
  assert.deepEqual(errors, []);
  assert.equal(manifest.startUrl, site.url);
  // Profil uji selalu dihitung sebagai penyamaran. Selain itu tidak boleh ada halangan pemasangan.
  assert.deepEqual((await tab.cdp('Page.getInstallabilityErrors')).installabilityErrors.map(e => e.errorId), ['in-incognito']);
  site.stop();
  await tab.open();
});

// ---------- pemakaian 14 hari ----------
// Dua perangkat dipakai acak setiap hari, 29 Desember sampai 11 Januari. Isinya dicocokkan dengan catatan terpisah setiap malam.
test('14 hari di PC dan HP: tidak ada data hilang, tertukar, atau salah tanggal', { timeout: 240_000 }, async t => {
  let seed = Number(process.env.SEED) || 1, step = 0, serial = 0;
  t.diagnostic(`SEED=${seed}`);
  const rnd = n => { seed = (seed * 48271) % 2147483647; return seed % n; };
  const pick = list => list[rnd(list.length)];
  const site = await serve(t), days = n => new Date(Date.UTC(2036, 11, 29 + n)).toISOString().slice(0, 10);
  const plus = (date, n) => new Date(Date.parse(date) + n * 86_400_000).toISOString().slice(0, 10);
  // Aturan ulang dihitung dengan cara lain dari aplikasinya: maju sehari demi sehari sampai cocok.
  const repeats = (i, date) => {
    const lastDay = new Date(Date.UTC(+date.slice(0, 4), +date.slice(5, 7), 0)).getUTCDate();
    return { Harian: true, Mingguan: (Date.parse(date) - Date.parse(i.anchor)) % (7 * 86_400_000) === 0, Bulanan: +date.slice(8) === Math.min(+i.anchor.slice(8), lastDay) }[i.repeat];
  };
  const make = async name => {
    const tab = await (await device(t, site)).tab(), downloadPath = mkdtempSync(join(tmpdir(), 'laci-unduh-'));
    t.after(() => rmSync(downloadPath, { recursive: true, force: true }));
    await send('Browser.setDownloadBehavior', { behavior: 'allow', browserContextId: tab.browserContextId, downloadPath });
    return { name, ...tab, downloadPath, book: new Map(), log: [] };
  };
  const pc = await make('PC'), phone = await make('HP');
  let today;
  const live = (d, type) => [...d.book.values()].filter(i => !i.gone && (!type || i.type === type));
  const note = (d, i, changes) => d.book.set(i.title, { ...i, ...changes, step: ++step });
  const unlock = d => d.run(async m => { await T.click('Password'); if (document.querySelector('#lock').hidden) { await T.unlock(m); await T.wait(() => !document.querySelector('#lock').hidden, 'terbuka'); } }, MASTER);
  const PAGE = { task: 'Tugas', note: 'Catatan', comic: 'Komik', password: 'Password' };
  const visit = async (d, i) => { if (i.type === 'password') await unlock(d); else await d.run(p => T.click(p), PAGE[i.type]); };
  const acts = {
    async cepat(d) {
      const title = `Tugas ${++serial}`, n = rnd(7);
      await d.run(async (title, n) => { await T.click('Hari ini'); document.querySelectorAll('.week button')[n].click(); await T.fill({ title }); await T.click('Tambah'); }, title, n);
      note(d, { type: 'task', title, due: plus(today, n) });
    },
    async berulang(d) {
      const title = `Rutin ${++serial}`, repeat = pick(['Harian', 'Mingguan', 'Bulanan']), [quick, n] = pick([['Hari ini', 0], ['Besok', 1], ['7 hari lagi', 7]]);
      await d.run(async (title, repeat, quick) => { await T.click('Tugas'); await T.click('Tambah tugas'); await T.fill({ title, repeat }); await T.click(quick); await T.click('Simpan'); await T.closed(); }, title, repeat, quick);
      note(d, { type: 'task', title, repeat, due: plus(today, n), anchor: plus(today, n) });
    },
    async centang(d) {
      const i = pick(live(d, 'task').filter(i => !i.repeat || i.due <= today)); if (!i) return;
      await d.run(async title => { await T.click('Tugas'); document.querySelector(`[aria-label="Selesai: ${title}"]`).click(); }, i.title);
      if (!i.repeat) return note(d, i, { done: !i.done });
      let due = today;
      do due = plus(due, 1); while (!repeats(i, due));
      note(d, i, { due });
    },
    async catatan(d) {
      const title = `Catatan ${++serial}`, label = pick(['Ide', 'Resep', '']);
      await d.run((title, label) => T.add('Catatan', 'Tambah catatan', { title, label, body: `isi ${title}` }), title, label);
      note(d, { type: 'note', title, body: `isi ${title}` });
    },
    async sunting(d) {
      const i = pick(live(d).filter(i => ['note', 'password'].includes(i.type))); if (!i) return;
      const key = i.type === 'note' ? 'body' : 'secret', value = `ubah ${++serial} 漫画`;
      await visit(d, i);
      await d.run(async (title, change) => { await T.open(title); await T.fill(change); await T.click('Simpan'); await T.closed(); }, i.title, { [key]: value });
      note(d, i, { [key]: value });
    },
    async komik(d) {
      const title = `Komik ${++serial}`, chapter = rnd(50);
      await d.run((title, chapter) => T.add('Komik', 'Tambah komik', { title, chapter, total: chapter + 3 }), title, chapter);
      note(d, { type: 'comic', title, chapter, total: chapter + 3 });
    },
    async baca(d) {
      const i = pick(live(d, 'comic').filter(i => i.chapter < i.total)); if (!i) return;
      await d.run(async title => { await T.click('Komik'); await T.find(title); await T.click(`Tambah satu chapter ${title}`); }, i.title);
      note(d, i, { chapter: i.chapter + 1 });
    },
    async password(d) {
      const title = `Akun ${++serial}`, secret = `rahasia-${serial}`;
      await unlock(d);
      await d.run((title, secret) => T.add('Password', 'Tambah password', { title, secret }), title, secret);
      note(d, { type: 'password', title, secret });
    },
    async hapus(d) {
      const i = pick(live(d)), undo = rnd(2); if (!i) return;
      await visit(d, i);
      await d.run(async (title, undo) => { await T.open(title); await T.click('Hapus'); if (undo) await T.click('Urungkan'); }, i.title, undo);
      note(d, i, { gone: !undo });
    },
    async cari(d) {
      const i = pick(live(d).filter(i => i.type !== 'password')); if (!i) return;
      const found = await d.run(async title => { await T.click('Hari ini'); const s = document.querySelector('#search'); s.value = title.toUpperCase(); s.dispatchEvent(new Event('input')); return [...document.querySelectorAll('#view .title')].map(e => e.textContent); }, i.title);
      assert.ok(found.includes(i.title), `${i.title} tidak ditemukan`);
    },
    kunci: d => d.run(async () => { if (!document.querySelector('#lock').hidden) { await T.click('Kunci'); await T.wait(() => document.querySelector('#lock').hidden); } }),
    muatUlang: d => d.open(),
  };
  const clean = items => items.map(i => [i.type, i.title, i.due || '', !!i.done, i.chapter ?? '', i.body ?? '', i.secret ?? '']).map(i => i.join('|')).sort();
  const check = async (d, when) => {
    await d.run(() => T.wait(async () => { const now = localStorage['laci-vault']; await new Promise(r => setTimeout(r, 60)); return now === localStorage['laci-vault']; }, 'tulisan selesai'));
    const [open, vault] = await d.run(() => [T.stored(), localStorage['laci-vault'] ?? null]);
    assert.ok(open.every(i => i.type !== 'password'), 'password di bagian terbuka');
    const items = [...open, ...(vault ? (await openVault(vault, MASTER)).data.items.filter(i => !i.trashed) : [])];
    assert.deepEqual(clean(items), clean(live(d)), `${d.name}, ${when}. Terakhir: ${d.log.slice(-6).join(', ')}`);
    assert.deepEqual(d.errors, []);
  };
  const move = async (from, to) => {
    await unlock(from);
    const before = readdirSync(from.downloadPath).length;
    await from.run(async () => { await T.click('Pengaturan'); await T.click('Simpan backup'); await T.sees('Backup dibuat'); });
    let files;
    for (let n = 0; n < 200 && ((files = readdirSync(from.downloadPath)).length === before || files.some(f => f.endsWith('.crdownload'))); n++) await sleep(25);
    const text = files.map(f => readFileSync(join(from.downloadPath, f), 'utf8')).at(-1);
    for (const f of files) rmSync(join(from.downloadPath, f));
    if (await to.run(() => !!localStorage['laci-vault'])) await unlock(to);
    await to.run(async (text, m) => { await T.file(text, m); await T.closed(); }, text, MASTER);
    for (const [title, i] of from.book) if (!(to.book.get(title)?.step >= i.step)) to.book.set(title, i);
  };

  await pc.run(m => T.create(m), MASTER);
  for (let day = 0; day < 14; day++) {
    today = days(day);
    // Laci di PC dibiarkan terbuka semalaman, di HP dibuka lagi setiap pagi.
    for (const d of [pc, phone]) await d.run(date => { window.name = ''; window.name = String(new Date(`${date}T08:00`) - Date.now()); dispatchEvent(new Event('pointerdown')); }, today);
    await phone.open();
    for (const d of [pc, phone]) {
      const title = new Date(`${today}T00:00`).toLocaleDateString('id', { weekday: 'long', day: 'numeric', month: 'long' });
      await d.run(() => T.wait(() => document.querySelector('#lock').hidden, 'terkunci setelah semalaman'));
      if (day) assert.equal(await d.run(() => document.querySelector('[data-page=today]').ariaCurrent && document.querySelector('h1').textContent), title, `${d.name}: tanggal di layar`);
      for (let n = 0; n < 9; n++) {
        const name = pick(Object.keys(acts).filter(a => d === pc || day >= 3 || a !== 'password'));
        d.log.push(name);
        await acts[name](d);
      }
      await check(d, today);
      await d.run(() => T.click('Hari ini'));
    }
    if (day % 3 === 2 || day === 13) { await move(pc, phone); await move(phone, pc); await check(pc, `${today} setelah pindah`); await check(phone, `${today} setelah pindah`); assert.deepEqual(clean(live(pc)), clean(live(phone))); for (const d of [pc, phone]) await d.run(() => T.click('Hari ini')); }
  }
  t.diagnostic(`${pc.log.length + phone.log.length} tindakan, ${live(pc).length} item tersisa`);
});
});
