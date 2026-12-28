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
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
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
  chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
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
  const root = () => document.querySelector('dialog[open]') ?? document;
  const T = globalThis.T = {
    wait,
    copied: [],
    sees: text => wait(() => document.body.innerText.includes(text), `teks "${text}"`),
    click: async text => (await wait(() => [...root().querySelectorAll('button,summary,input[type=checkbox]')].find(b => seen(b) && !b.disabled && [b.innerText.trim(), b.getAttribute('aria-label')].includes(text)), `tombol "${text}"`)).click(),
    open: async title => (await wait(() => [...document.querySelectorAll('.open')].find(b => b.querySelector('.title').textContent === title), `item "${title}"`)).click(),
    fill: async values => {
      for (const [name, value] of Object.entries(values)) {
        const e = await wait(() => root().querySelector(`[name="${name}"]`), `kolom ${name}`);
        e.value = value;
        e.dispatchEvent(new Event('input', { bubbles: true }));
      }
    },
    closed: () => wait(() => !document.querySelector('dialog[open]'), 'dialog tertutup'),
    add: async (page, button, values) => { await T.click(page); await T.click(button); await T.fill(values); await T.click('Simpan'); await T.closed(); },
    create: async master => { await T.click('Password'); await T.fill({ fresh: master, again: master }); await T.click('Buat master password'); await T.click('Tambah password'); await T.click('Batal'); },
    unlock: async master => { await T.click('Password'); await T.fill({ old: master }); await T.click('Buka'); },
    file: async (text, old) => {
      await T.click('Pengaturan'); await T.click('Gabungkan backup');
      const files = new DataTransfer(), input = await wait(() => root().querySelector('[name=file]'), 'kolom file');
      files.items.add(new File([text], 'backup.json')); input.files = files.files;
      await T.fill({ old }); await T.click('Gabungkan');
    },
    stored: () => JSON.parse(localStorage['laci-open'] ?? '{"items":[]}').items,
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
  // Meniru sinyal antar tab yang tidak sampai.
  addEventListener('storage', e => { if (T.deaf) e.stopImmediatePropagation(); });
  // Papan klip sungguhan milik pengguna, jadi diganti catatan.
  navigator.clipboard.writeText = async text => { T.copied.push(text); };
}

// ---------- server, browser terpisah, tab ----------
async function serve(t) {
  const state = { mode: 'ok' };
  const server = createServer((req, res) => {
    if (state.mode === 'hang') return;
    const path = new URL(req.url, 'http://x').pathname, name = path.endsWith('/') ? 'index.html' : basename(path), file = join(import.meta.dirname, name);
    if (state.mode === 'error' || !existsSync(file)) return res.writeHead(state.mode === 'error' ? 503 : 404).end('galat');
    res.writeHead(200, { 'content-type': TYPES[extname(name)] ?? 'text/plain' }).end(readFileSync(file));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  state.url = `http://localhost:${server.address().port}/`;
  state.stop = () => { server.close(); server.closeAllConnections(); };
  t.after(state.stop);
  return state;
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
const e2e = (name, fn) => test(name, { timeout: 60_000 }, fn);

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
    await T.fill({ title: 'Rendang', label: 'resep' }); await T.click('Simpan'); await T.closed();
    await T.add('Catatan', 'Tambah catatan', { title: 'Novel', label: 'Ide' });
    const all = titles(); await T.click('Resep'); const filtered = titles();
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
    await T.click('Password');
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
    await T.add('Catatan', 'Tambah catatan', { title: bad, body: bad, label: '<b>x</b>' });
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
  const { dev, run } = await laci(t), b = await dev.tab();
  await run(async m => { await T.create(m); await T.add('Tugas', 'Tambah tugas', { title: 'Dari tab A' }); }, MASTER);
  await b.run(async m => { await T.click('Tugas'); await T.sees('Dari tab A'); await T.unlock(m); await T.add('Password', 'Tambah password', { title: 'Dari tab B', secret: 'b' }); }, MASTER);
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
  assert.deepEqual(titles((await openVault(await run(() => localStorage['laci-vault']), MASTER)).data.items), ['Akun tab A', 'Akun tab B']);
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
    return [title, document.querySelectorAll('.row').length];
  });
  assert.equal(title, 'Baru');
  assert.equal(count, 0);
});

const cached = () => T.wait(async () => navigator.serviceWorker.controller && (await caches.open('laci-1').then(c => c.keys())).length >= 7, 'salinan offline siap');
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

e2e('HP: tombol + terjangkau jempol dan tidak menutupi baris terakhir atau pesan', async t => {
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
      const add = document.querySelector('[data-k=add]'), a = box(add), nav = box(document.querySelector('nav'));
      const free = add.contains(document.elementFromPoint(a.x + a.width / 2, a.y + a.height / 2));
      scrollTo(0, document.body.scrollHeight);
      const last = [...document.querySelectorAll('#view li')].at(-1), covered = !!last && hits(box(add), box(last));
      await T.click(title); const opened = document.querySelector('dialog h2').textContent; await T.click('Batal');
      return { free, size: Math.min(a.width, a.height) >= 56, reach: a.top > innerHeight / 2 && a.right > innerWidth - 40 && a.bottom < nav.top, covered, opened };
    }, page, title);
    assert.deepEqual(r, { free: true, size: true, reach: true, covered: false, opened: title });
  }
  assert.equal(await run(async () => {
    await T.click('Komik'); await T.click('Tambah satu chapter Butir 2'); await T.sees('Urungkan');
    const [a, b] = ['#toast', '[data-k=add]'].map(s => document.querySelector(s).getBoundingClientRect());
    return a.bottom <= b.top;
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
      if (!e.checkVisibility() || r.width < 2) continue;
      if ([...e.childNodes].some(n => n.nodeType === 3 && n.data.trim()) && !e.matches('.month button')) fonts.add(getComputedStyle(e).fontSize);
      if (e.matches('button,a,input,select,textarea,summary') && !e.closest('.days')) { const hit = (e.type === 'checkbox' ? e.closest('label') : e).getBoundingClientRect(); if (Math.min(hit.width, hit.height) < 44) small.add(e.outerHTML.slice(0, 90)); }
    } };
    for (const p of ['Hari ini', 'Tugas', 'Catatan', 'Komik', 'Password', 'Pengaturan']) { await T.click(p); look(); }
    for (const [p, b] of [['Tugas', 'Tambah tugas'], ['Catatan', 'Tambah catatan'], ['Password', 'Tambah password']]) { await T.click(p); await T.click(b); look(); await T.click('Batal'); }
    return { small: [...small], fonts: [...fonts] };
  });
  assert.deepEqual(small, []);
  assert.ok(fonts.length <= 5, `ukuran huruf: ${fonts}`);
  const { tasks, late } = await run(async () => {
    await T.click('Hari ini'); const late = document.querySelector('.late').textContent;
    await T.click('Tugas'); scrollTo(0, 0); const end = document.querySelector('nav').getBoundingClientRect().top;
    return { late, tasks: [...document.querySelectorAll('.row')].filter(r => r.getBoundingClientRect().bottom <= end).length };
  });
  assert.equal(late, 'Terlambat 2 hari');
  assert.ok(tasks >= 6, `hanya ${tasks} tugas terlihat`);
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
  const site = await serve(t), days = n => new Date(Date.UTC(2026, 11, 29 + n)).toISOString().slice(0, 10);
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
      const i = pick(live(d, 'task')); if (!i) return;
      await d.run(async title => { await T.click('Tugas'); document.querySelector(`[aria-label="Selesai: ${title}"]`).click(); }, i.title);
      if (!i.repeat) return note(d, i, { done: !i.done });
      let due = i.due > today ? i.due : today;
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
      await d.run(async title => { await T.click('Komik'); await T.click(`Tambah satu chapter ${title}`); }, i.title);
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
      const found = await d.run(title => { const s = document.querySelector('#search'); s.value = title.toUpperCase(); s.dispatchEvent(new Event('input')); return [...document.querySelectorAll('#view .title')].map(e => e.textContent); }, i.title);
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
    const items = [...open, ...(vault ? (await openVault(vault, MASTER)).data.items : [])];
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
