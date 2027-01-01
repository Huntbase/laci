import { createLock, seal, openVault, openWithKey, parseFile, merge, emptyData, randomPassword, safeUrl, fromShare, nextChapter, nextDue, REPEATS, split, quickDate, quickTask, leakCount, purge, calendarLink, calendarFile, fromCsv, same, newSyncKey, syncLock, isList, hasBox, toList, clearList, tickLine } from './vault.js';
import * as server from './sinkron.js';

const STORE = 'laci-vault'; // password, terenkripsi
const OPEN = 'laci-open'; // tugas, komik, catatan: tanpa enkripsi supaya terbuka tanpa password
const IDLE = 5 * 60_000;
const CLIP = 30_000;
const STILL = 'laci-still'; // rubah dan bintang tidak bergerak
const LATER = 'laci-nanti'; // kapan pengingat backup ditutup di perangkat ini
const SORT = 'laci-urut'; // komik diurutkan dari yang terakhir dibaca
const LINK = 'laci-sinkron'; // sesi login dan kunci sinkron perangkat ini
const DIRTY = 'laci-ubah'; // ada perubahan yang belum terkirim
const DAY = 86_400_000;
const STATUS = ['Dibaca', 'Rencana', 'Jeda', 'Tamat', 'Berhenti'];
const SECTIONS = ['task', 'note', 'comic', 'password']; // urutan menu dan hasil pencarian
const PET = 'laci-gambar'; // panda, kosong berarti rubah (dipakai tema.js)
const THEME = 'laci-tema'; // terang atau gelap, kosong berarti ikut perangkat (dipakai tema.js)
const ONCE = 'Tidak berulang';
const LABEL_HINTS = ['Ide', 'Penting', 'Belanja', 'Resep'];

const $ = id => document.getElementById(id);
const dialog = $('dialog'), view = $('view'), search = $('search');

let data = JSON.parse(localStorage.getItem(OPEN)) ?? emptyData();
let vault, lock, gateForm; // vault dan lock hanya terisi saat bagian Password terbuka
let page = history.state?.page ?? 'today', day = 0, lastActive = Date.now(), clipDue = 0, drawnOn, drawn, drawnPassed = 0;
let queue = Promise.resolve(true), unsaved = false; // unsaved: password terbaru belum tertulis ke penyimpanan
const filter = { comic: '', note: '', password: '' }, find = { task: '', comic: '', note: '', password: '' };

// ---------- alat bantu ----------
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...kids.flat().filter(k => k != null && k !== false));
  return el;
}
function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg'), use = document.createElementNS(ns, 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.setAttribute('aria-hidden', 'true');
  svg.append(use);
  return svg;
}
const btn = (text, onclick, props) => h('button', { type: 'button', onclick, ...props }, text);
const iso = d => d.toLocaleDateString('sv'); // YYYY-MM-DD waktu lokal
const today = (plus = 0) => {
  const d = new Date();
  d.setDate(d.getDate() + plus);
  return iso(d);
};
const niceTime = t => t.replace(':', '.');
const clockNow = () => new Date().toTimeString().slice(0, 5);
const passed = i => !i.done && !!i.time && i.due === today() && i.time < clockNow();
const niceDate = d => new Date(`${d}T00:00`).toLocaleDateString('id', { weekday: 'short', day: 'numeric', month: 'short' });
const boxOf = type => type === 'password' ? vault : data;
const of = type => (boxOf(type)?.items ?? []).filter(i => i.type === type && !i.trashed);
const trash = () => [data, vault].flatMap(b => b?.items ?? []).filter(i => i.trashed).sort((a, b) => b.trashed - a.trashed);
const byName = (a, b) => a.title.localeCompare(b.title, 'id');

const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const glide = () => calm() ? 'instant' : 'smooth'; // cara menggulir ke tempat lain
let toastTimer;
function toast(text, action, run) {
  clearTimeout(toastTimer);
  const el = $('toast'), first = !el.firstChild;
  el.getAnimations().forEach(a => a.cancel()); // pesan lama yang sedang pergi
  el.replaceChildren(h('span', null, text), action ? btn(action, () => { el.replaceChildren(); run(); }) : '');
  // Dialog modal menutupi elemen lain, jadi pesan ikut masuk ke dalamnya.
  (dialog.open ? dialog : document.body).append(el);
  if (first) move(el, { opacity: 0, transform: 'translateY(16px)' }, 360);
  toastTimer = setTimeout(() => {
    if (calm()) return el.replaceChildren();
    el.animate([{}, { opacity: 0, transform: 'translateY(16px)' }], { duration: 180, easing: 'ease-in' }).onfinish = () => el.replaceChildren();
  }, 7000);
}

// ---------- simpan ----------
const saveFailed = e => {
  console.error(e);
  if (e instanceof DOMException && trash().length) toast('Perubahan belum tersimpan. Penyimpanan perangkat mungkin penuh.', 'Kosongkan sampah', emptyTrash);
  else toast(e instanceof DOMException ? 'Perubahan belum tersimpan. Penyimpanan perangkat mungkin penuh.' : e.message, 'Coba lagi', save);
  return false;
};
// Selalu gabungkan dengan isi penyimpanan sebelum menulis: sinyal dari tab lain bisa terlewat.
function save() {
  data = merge(data, JSON.parse(localStorage.getItem(OPEN)) ?? emptyData());
  render();
  let failed;
  try { localStorage.setItem(OPEN, JSON.stringify(data)); if (link) localStorage.setItem(DIRTY, crypto.randomUUID()); } catch (e) { failed = e; }
  syncSoon();
  queue = queue.then(async () => {
    try {
      if (lock) {
        unsaved = true;
        const stored = localStorage.getItem(STORE);
        if (stored) {
          if (parseFile(stored).salt !== lock.salt) throw new Error('Master password diganti di tab lain. Password terakhir belum tersimpan: salin dulu, lalu muat ulang halaman ini.');
          absorb(await openWithKey(stored, lock.key));
        }
        localStorage.setItem(STORE, await seal(vault, lock));
        unsaved = false;
        if (!failed) await writeAuto();
      }
    } catch (e) { failed = e; }
    return failed ? saveFailed(failed) : true; // di dalam antrean supaya tidak tertimpa pesan dari pemanggil
  });
  return queue;
}
function absorb(full) {
  const [open, secret] = split(full);
  data = merge(data, open);
  vault = merge(vault ?? emptyData(), secret);
}
function put(item, changes) {
  const box = boxOf(item.type), current = box.items.find(i => i.id === item.id) ?? item;
  // Selalu lebih baru dari versi sebelumnya, juga jika versi itu dari perangkat yang jamnya lebih cepat.
  const next = { ...item, ...changes, updated: Math.max(Date.now(), (current.updated ?? 0) + 1) };
  next.id ??= crypto.randomUUID();
  if (next.type === 'comic' && changes?.chapter != null && changes.chapter !== current.chapter) next.read = next.updated;
  box.items = [...box.items.filter(i => i.id !== next.id), next];
  if (next.label && !data.labels.includes(next.label)) data.labels.push(next.label);
  return save();
}
function drop(item) {
  const box = boxOf(item.type);
  box.items = box.items.filter(i => i.id !== item.id);
  box.deleted[item.id] = Math.max(Date.now(), item.updated);
  save();
}
// Yang dihapus pindah dulu ke tempat sampah di Pengaturan.
function remove(item) {
  const now = boxOf(item.type).items.find(i => i.id === item.id) ?? item;
  put(now, { trashed: Date.now() });
  toast(`"${item.title}" dihapus.`, 'Urungkan', () => put(now));
}
async function emptyTrash() {
  const count = trash().length;
  if (!count || !await ask(`Hapus ${count} item di tempat sampah selamanya? Ini tidak bisa diurungkan.`, 'Hapus selamanya')) return;
  for (const box of [data, vault]) if (box) purge(box, Infinity);
  if (await save()) toast('Tempat sampah dikosongkan.');
}
function tidyTrash() {
  if ([data, vault].filter(b => b && purge(b, Date.now())).length) save();
}

// Tab lain menulis data: gabungkan supaya tidak saling menimpa.
addEventListener('storage', async e => {
  if (e.key === null) return location.reload();
  if (e.key === OPEN) { data = merge(data, JSON.parse(e.newValue) ?? emptyData()); return render(); }
  if (e.key === LINK) { link = JSON.parse(e.newValue); return page === 'settings' && !dialog.open && render(); }
  if (e.key !== STORE) return;
  if (!lock) {
    if (e.oldValue === null) { gateForm = null; render(); } // master password baru dibuat di tab lain
    return;
  }
  try {
    if (parseFile(e.newValue).salt !== lock.salt) throw new Error('Master password diganti di tab lain.');
    const full = await openWithKey(e.newValue, lock.key);
    if (!lock) return;
    absorb(full);
    render();
  } catch { lockVault(); }
});

// ---------- kunci dan papan klip ----------
// Tanpa muat ulang halaman, supaya catatan atau tugas yang sedang ditulis tidak hilang.
async function lockVault() {
  if (clipDue) await clearClip();
  await queue;
  if (unsaved) return toast('Belum dikunci, karena password terbaru belum tersimpan.', 'Coba lagi', save);
  vault = lock = gateForm = undefined;
  leaks.clear();
  if (dialog.querySelector('[data-secret]')) dialog.close();
  $('toast').replaceChildren(); // tombol Urungkan bisa memegang password
  render();
}
const checkClock = () => {
  if (lock && Date.now() - lastActive > IDLE) lockVault();
  if (drawnOn !== today()) { day = 0; tidyTrash(); render(); } // lewat tengah malam saat Laci tetap terbuka
};
setInterval(checkClock, 10_000);
// Jam tugas baru saja lewat selagi Laci terbuka: tandanya ikut berubah, kecuali sedang mengetik.
setInterval(() => { if (!document.hidden && !dialog.open && !document.activeElement.matches('input:not([type=checkbox]), select') && of('task').filter(passed).length > drawnPassed) render(); }, 10_000);
for (const e of ['pointerdown', 'keydown', 'wheel']) addEventListener(e, () => { checkClock(); lastActive = Date.now(); }, { passive: true });
document.addEventListener('visibilitychange', () => { if (!document.hidden) { checkClock(); render(); } });

async function clearClip() {
  try { await navigator.clipboard.writeText(''); clipDue = 0; } catch { /* halaman tidak fokus, dicoba lagi saat fokus */ }
}
const checkClip = () => { if (clipDue && Date.now() >= clipDue) clearClip(); };
addEventListener('focus', checkClip);
async function copy(text, what, secret) {
  try { await navigator.clipboard.writeText(text); } catch { return toast('Browser menolak akses salin. Buka itemnya lalu salin manual.'); }
  clipDue = secret ? Date.now() + CLIP : 0;
  if (secret) setTimeout(checkClip, CLIP + 50);
  toast(secret ? `${what} disalin. Dihapus dari papan klip setelah 30 detik.` : `${what} disalin.`);
}

// ---------- formulir ----------
// Pesan kolom kosong atau salah: di bawah kolomnya, menggantikan gelembung bawaan browser yang memakai bahasa browser.
const wrong = ({ validity: v, type, labels, ariaLabel, minLength, min }) => type === 'file' ? 'Pilih filenya dulu.'
  : v.valueMissing ? `${ariaLabel || labels[0]?.textContent || 'Kolom ini'} belum diisi.`
  : v.badInput ? 'Tulis dengan angka saja.' : v.typeMismatch ? 'Email belum lengkap. Contoh: nama@contoh.com'
  : v.tooShort ? `Minimal ${minLength} karakter.` : v.rangeUnderflow ? `Paling kecil ${min}.` : 'Isian ini belum benar.';
document.addEventListener('invalid', e => {
  e.preventDefault();
  const input = e.target, field = input.closest('.field'), first = input === input.form.querySelector('input:invalid, select:invalid, textarea:invalid');
  if (first) setTimeout(() => input.focus()); // setelah bagian yang terlipat terbuka
  const old = field.querySelector(':scope > .error');
  if (old) { old.textContent = wrong(input); return; }
  const note = h('p', { className: 'error', role: 'alert', id: `salah-${input.name}` }, wrong(input)), hint = input.getAttribute('aria-describedby');
  input.setAttribute('aria-invalid', 'true');
  input.setAttribute('aria-describedby', [hint, note.id].filter(Boolean).join(' '));
  field.append(note);
  move(note, { opacity: 0, transform: 'translateY(-4px)' }, 200);
  field.addEventListener('input', () => {
    note.remove();
    input.removeAttribute('aria-invalid');
    if (hint) input.setAttribute('aria-describedby', hint); else input.removeAttribute('aria-describedby');
  }, { once: true });
}, true);
const FORMS = {
  task: { name: 'tugas', fields: [['title', 'Tugas', { required: true }], ['due', 'Tanggal', { type: 'date' }], ['time', 'Jam', { type: 'time' }], ['repeat', 'Ulangi', { options: [ONCE, ...REPEATS], more: true }], ['note', 'Keterangan', { area: 3, more: true }]] },
  comic: { name: 'komik', fields: [
    ['url', 'Tautan baca', { inputMode: 'url', placeholder: 'Tempel tautannya' }],
    ['title', 'Judul', { required: true }],
    ['chapter', 'Chapter terakhir dibaca', { type: 'number', min: 0, step: 'any', inputMode: 'decimal' }],
    ['cover', 'Gambar sampul', { cover: true }],
    ['status', 'Status', { options: STATUS, more: true }],
    ['total', 'Jumlah chapter, jika sudah tamat', { type: 'number', min: 1, step: 'any', inputMode: 'decimal', more: true }]] },
  password: { name: 'password', fields: [
    ['title', 'Nama layanan', { required: true }],
    ['user', 'Email atau username', { autocapitalize: 'none', spellcheck: false }],
    ['secret', 'Password', { secret: true, required: true }],
    ['url', 'Situs', { inputMode: 'url', more: true }],
    ['note', 'Keterangan', { area: 2, more: true }]] },
  note: { name: 'catatan', fields: [
    ['label', 'Jenis catatan', { labels: true }],
    ['pinned', 'Sematkan', { check: 'pin' }],
    ['title', 'Judul', { required: true, autofocus: true, placeholder: 'Judul catatan' }],
    ['body', 'Isi', { area: 7, placeholder: 'Tulis di sini' }],
    ['photos', 'Foto', { photos: true }]] },
};

const longDate = d => new Date(`${d}T00:00`).toLocaleDateString('id', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

// Kalender sendiri, karena kalender bawaan browser tidak bisa diberi gaya.
function dateField({ id, name }, label, value) {
  const input = h('input', { type: 'hidden', name, value });
  const face = h('span');
  const toggle = h('button', { type: 'button', id, className: 'date', 'aria-expanded': 'false', onclick: () => show(cal.hidden) }, face, icon('calendar'));
  const cal = h('div', { className: 'calendar', role: 'group', 'aria-label': 'Kalender', hidden: true });
  const quick = [['Hari ini', today()], ['Besok', today(1)], ['7 hari lagi', today(7)], ['Tanpa tanggal', '']].map(([text, date]) =>
    btn(text, () => pick(date), { value: date }));
  const busy = new Set(of('task').filter(t => t.due && !t.done).map(t => t.due));
  let cursor, guessed = '';

  const pick = date => {
    input.value = date;
    input.dataset.picked = '1';
    guessed = '';
    if (input.form) input.form.dirty = true;
    sync();
    show(false);
  };
  const sync = () => {
    face.textContent = guessed || (input.value ? longDate(input.value) : 'Pilih tanggal');
    toggle.setAttribute('aria-label', `${label}: ${face.textContent}`);
    for (const b of quick) b.setAttribute('aria-pressed', String(b.value === input.value));
  };
  const show = open => {
    const hadFocus = cal.contains(document.activeElement);
    cal.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    if (open) {
      cursor = new Date(`${input.value || today()}T00:00`);
      draw(true, true);
      // Layar pendek tidak memuat seluruh kalender: yang penting tanggal terpilihnya terlihat.
      (cal.offsetHeight + 90 > dialog.clientHeight ? document.activeElement : cal).scrollIntoView({ block: 'nearest', behavior: glide() });
    }
    else if (hadFocus) toggle.focus();
  };
  const move = (days, months = 0) => {
    if (months) {
      const last = new Date(cursor.getFullYear(), cursor.getMonth() + months + 1, 0).getDate();
      cursor = new Date(cursor.getFullYear(), cursor.getMonth() + months, Math.min(cursor.getDate(), last));
    } else cursor = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate() + days);
  };
  const draw = (focusDay, preventScroll) => {
    const y = cursor.getFullYear(), m = cursor.getMonth();
    const days = Array.from({ length: new Date(y, m + 1, 0).getDate() }, (_, i) => {
      const date = iso(new Date(y, m, i + 1));
      return h('button', {
        type: 'button', value: date, tabIndex: i + 1 === cursor.getDate() ? 0 : -1, onclick: () => pick(date),
        className: busy.has(date) ? 'busy' : '', 'aria-pressed': String(date === input.value),
        'aria-current': date === today() ? 'date' : null, 'aria-label': longDate(date) + (busy.has(date) ? ', ada tugas' : ''),
      }, String(i + 1));
    });
    days[0].style.gridColumnStart = new Date(y, m, 1).getDay() + 1;
    const step = (n, sign, text) => btn(sign, () => { move(0, n); draw(); cal.querySelector(`[data-step="${n}"]`).focus(); }, { 'aria-label': text, 'data-step': n });
    cal.replaceChildren(
      h('div', { className: 'month' }, step(-1, '‹', 'Bulan sebelumnya'),
        h('strong', { role: 'status' }, cursor.toLocaleDateString('id', { month: 'long', year: 'numeric' })), step(1, '›', 'Bulan berikutnya')),
      h('div', { className: 'days', onkeydown: e => {
        const go = { ArrowLeft: [-1], ArrowRight: [1], ArrowUp: [-7], ArrowDown: [7], PageUp: [0, -1], PageDown: [0, 1] }[e.key];
        if (go) { e.preventDefault(); move(...go); draw(true); }
      } }, ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'].map(d => h('span', { 'aria-hidden': 'true' }, d)), days));
    if (focusDay) cal.querySelector('.days [tabindex="0"]').focus({ preventScroll });
  };
  cal.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); show(false); } });
  sync();
  // Tanggal yang terbaca dari judul langsung terlihat di sini, selama belum dipilih sendiri.
  input.guess = (due, text) => { if (!input.dataset.picked) { input.value = due; guessed = text; sync(); } };
  return h('div', { className: 'field' }, h('label', { htmlFor: id }, label),
    h('div', { className: 'chips', role: 'group', 'aria-label': 'Pilihan cepat tanggal' }, quick), toggle, cal, input);
}
const NEW_LABEL = ' '; // jenis selalu dirapikan dulu, jadi tidak ada jenis yang isinya hanya spasi
// Formulirnya berwarna sama dengan kartu catatannya nanti. Jenis baru memakai warna berikutnya.
const formTint = label => !label || data.labels.includes(label) ? tint(label) : data.labels.length % 8;
function labelField(base, label, value) {
  const fresh = h('input', { name: 'newLabel', autocomplete: 'off', maxLength: 24, required: true, placeholder: 'Nama jenis baru', 'aria-label': 'Nama jenis baru', hidden: true, disabled: true });
  const known = [...new Set([...data.labels, ...LABEL_HINTS, value])].filter(Boolean);
  const select = h('select', { ...base, oninput: () => {
    fresh.hidden = fresh.disabled = select.value !== NEW_LABEL;
    select.form.dataset.tint = formTint(select.value);
    if (!fresh.hidden) fresh.focus();
  } }, h('option', { value: '' }, 'Tanpa jenis'), known.map(l => h('option', { value: l, selected: l === value }, l)), h('option', { value: NEW_LABEL }, 'Buat jenis baru…'));
  return h('div', { className: 'field' }, h('label', { htmlFor: base.id }, label), select, fresh);
}
// Tombol Lihat di sebelah kolom password, dan fungsi untuk membukanya dari luar.
function peek(input) {
  const button = btn('Lihat', () => reveal(input.type === 'password'));
  const reveal = on => { input.type = on ? 'text' : 'password'; button.textContent = on ? 'Tutup' : 'Lihat'; };
  return [button, reveal];
}
// Gambar dikecilkan di perangkat ini, karena ikut tersimpan dan tersinkron bersama komiknya.
// size: sisi terpanjang foto, tanpa dipotong. Tanpa size: sampul 2:3 yang dipotong di tengah.
// shortcut: sekitar 15 KB per sampul, jadi penyimpanan browser penuh setelah kira-kira 250 sampul. Pindahkan ke IndexedDB jika itu terjadi.
async function shrink(file, size) {
  const image = await createImageBitmap(file), fit = Math.min(1, size / Math.max(image.width, image.height));
  const w = size ? Math.max(1, Math.round(image.width * fit)) : 240, height = size ? Math.max(1, Math.round(image.height * fit)) : 360;
  const scale = Math.max(w / image.width, height / image.height);
  const canvas = h('canvas', { width: w, height }), draw = canvas.getContext('2d');
  draw.fillStyle = '#fff';
  draw.fillRect(0, 0, w, height);
  draw.drawImage(image, (w - image.width * scale) / 2, (height - image.height * scale) / 2, image.width * scale, image.height * scale);
  image.close();
  return canvas.toDataURL('image/jpeg', .75);
}
function coverField(id, name, label, value) {
  const input = h('input', { type: 'hidden', name, value }), box = h('span', { className: 'preview' }), hint = h('p', { className: 'hint', role: 'status' });
  const clear = btn('Hapus gambar', () => set(''), { className: 'quiet' });
  const file = h('input', { type: 'file', id, accept: 'image/*', onchange: async () => {
    if (!file.files[0]) return;
    try { set(await shrink(file.files[0])); } catch { hint.textContent = 'Gambar tidak bisa dibuka. Pakai file JPG atau PNG.'; }
    file.value = '';
  } });
  const set = input.set = v => { input.value = v; if (input.form) input.form.dirty = true; hint.textContent = ''; show(); };
  const show = () => { box.replaceChildren(safeCover(input.value) ? h('img', { src: input.value, alt: '' }) : icon('photo')); clear.hidden = !input.value; };
  show();
  return h('div', { className: 'field' }, h('span', { className: 'name' }, label),
    h('div', { className: 'pick' }, box, h('label', { className: 'upload' }, 'Pilih gambar', file), clear), hint, input);
}
// Judul dan sampul komik diisi dari tautan yang ditempel atau dari foto. Yang diketik sendiri tidak pernah ditimpa.
function autofill(form, item, shared) {
  const { url, title, chapter, cover } = form.elements, hint = h('p', { className: 'hint', role: 'status' }, link ? 'Tempel tautan chapternya, sisanya terisi sendiri.' : 'Hubungkan sinkron supaya terisi sendiri.');
  const start = item ? {} : { title: title.value, chapter: chapter.value }, own = { cover: '', ...start }; // isian otomatis boleh diganti, dan dikosongkan lagi jika tautan berikutnya tidak punya
  let turn = 0, last = url.value, before = last;
  const free = (input, key) => !input.value.trim() || input.value === own[key];
  const setTitle = name => { if (!free(title, 'title')) return; title.value = own.title = name || start.title || ''; title.dispatchEvent(new Event('input', { bubbles: true })); return name && 'judul'; };
  const setCover = src => { if (!free(cover, 'cover')) return; cover.set(own.cover = src || ''); return src && 'sampul'; };
  async function fill(words, job) {
    const mine = ++turn, late = () => mine !== turn || !form.isConnected;
    hint.textContent = words;
    try {
      const said = await job(late, async what => {
        if (!link) throw new Error('Hubungkan sinkron di Pengaturan dulu, supaya judulnya bisa terisi sendiri.');
        // Bergantian dengan sinkron, supaya sesi login tidak diperbarui dua kali bersamaan.
        const token = await navigator.locks.request(LINK, () => { link = JSON.parse(localStorage.getItem(LINK)); if (!link) throw new Error('Sinkron sudah diputuskan.'); return access(); });
        return server.describe(token, what);
      });
      if (!late()) hint.textContent = said;
    } catch (e) {
      if (!late()) hint.textContent = e.status === 422 ? 'Halaman itu tidak bisa dibaca. Isi sendiri saja.' : e.status === 429 ? 'Pembaca foto sedang penuh. Ketik judulnya dulu.'
        : e.status || e instanceof TypeError || e.name === 'TimeoutError' ? 'Server belum terjangkau. Isi sendiri dulu.' : e.message;
    }
  }
  const fromLink = () => {
    const address = safeUrl(url.value);
    if (!address || address === last) return;
    last = address;
    fill('Mencari judul dan sampulnya…', async (late, ask) => {
      const got = await ask({ url: address }), page = fromShare({ title: got.title });
      const src = got.image && await shrink(new Blob([Uint8Array.from(atob(got.image), c => c.charCodeAt(0))])).catch(() => '');
      if (late()) return;
      const done = [setTitle(page.title), setCover(src)];
      if (free(chapter, 'chapter')) { chapter.value = own.chapter = String(page.chapter ?? start.chapter ?? ''); done.push(page.chapter != null && `chapter ${page.chapter}`); }
      const filled = new Intl.ListFormat('id').format(done.filter(Boolean));
      return filled ? `${filled[0].toUpperCase()}${filled.slice(1)} terisi. Periksa dulu.` : page.title || src ? 'Isian yang sudah ada tidak diubah.' : 'Judul dan sampulnya tidak ditemukan. Isi sendiri saja.';
    });
  };
  // Tempelan langsung dicari. Alamat yang diketik huruf demi huruf menunggu sampai kolomnya ditinggalkan.
  url.addEventListener('input', e => { if (!/^(insert(Composition)?Text|delete)/.test(e.inputType) || url.value.length - before.length > 8) fromLink(); before = url.value; });
  url.addEventListener('change', fromLink);
  if (item) url.after(hint);
  else {
    const file = h('input', { type: 'file', accept: 'image/*', onchange: () => {
      const [photo] = file.files;
      file.value = '';
      if (photo) fill('Membaca judulnya…', async (late, ask) => {
        let big;
        try { setCover(await shrink(photo)); big = await shrink(photo, 1024); } catch { throw new Error('Foto tidak bisa dibuka. Pakai file JPG atau PNG.'); }
        const got = await ask({ image: big.slice(big.indexOf(',') + 1) });
        if (late()) return;
        return setTitle(got.title) ? 'Judul terisi. Periksa dulu.' : got.title ? 'Isian yang sudah ada tidak diubah.' : 'Judulnya tidak terbaca. Ketik sendiri.';
      });
    } });
    const row = h('div', { className: 'join' });
    url.replaceWith(row);
    row.append(url, h('label', { className: 'upload' }, icon('photo'), 'Isi dari foto', file));
    row.after(hint);
  }
  if (shared && link) { last = ''; fromLink(); } // tanpa sinkron, halaman yang dibagikan cukup tersimpan di perangkat ini
}
const MAX_PHOTOS = 6;
// Foto baru tetap di memori sampai catatannya disimpan. Yang masuk ke catatan hanya nomornya.
function photoField(id, name, label, value) {
  let ids = [...value || []];
  const input = h('input', { type: 'hidden', name }), album = h('div', { className: 'album' }), hint = h('p', { className: 'hint', role: 'status' });
  const file = h('input', { type: 'file', id, accept: 'image/*', multiple: true, onchange: async () => {
    const picked = [...file.files], room = picked.slice(0, MAX_PHOTOS - ids.length);
    file.value = '';
    hint.textContent = room.length < picked.length ? `Paling banyak ${MAX_PHOTOS} foto per catatan.` : '';
    for (const one of room) {
      try { const key = crypto.randomUUID(); shots.set(key, await shrink(one, 1280)); ids.push(key); } catch { hint.textContent = 'Foto tidak bisa dibuka. Pakai file JPG atau PNG.'; }
    }
    if (input.form) input.form.dirty = true;
    show();
  } });
  const pick = h('label', { className: 'upload' }, icon('photo'), label, file);
  const show = () => {
    input.value = JSON.stringify(ids);
    pick.hidden = ids.length >= MAX_PHOTOS;
    // Foto saja sudah cukup: judulnya diisi tanggal hari ini.
    const title = input.form?.elements.title;
    if (title) { title.required = !ids.length; title.placeholder = ids.length ? photoTitle() : 'Judul catatan'; }
    album.replaceChildren(...ids.map((key, n) => {
      const remove = h('button', { type: 'button', 'aria-label': `Hapus foto ${n + 1}`, onclick: () => { ids = ids.filter(k => k !== key); input.form.dirty = true; show(); } }, icon('close'));
      return h('span', { className: 'shot' }, photo(key), remove);
    }), pick);
  };
  show();
  queueMicrotask(show); // judulnya baru ada setelah formulirnya terpasang
  return h('div', { className: 'field' }, album, hint, input);
}
const photoTitle = () => `Foto ${new Date().toLocaleDateString('id', { day: 'numeric', month: 'short', year: 'numeric' })}`;
// Jam sendiri, karena pemilih jam bawaan browser tidak bisa diberi gaya. Menit di luar kelipatan 5 tetap terbaca dari ketikan.
function timeField({ id, name, required }, label, value) {
  const face = h('span'), clock = h('div', { className: 'calendar clock', role: 'group', 'aria-label': 'Pilihan jam', hidden: true });
  const toggle = h('button', { type: 'button', id, className: 'date', 'aria-expanded': 'false', onclick: () => show(clock.hidden) }, face, icon('clock'));
  const input = h('input', { type: 'hidden', name, value, oninput: () => { input.dataset.picked = '1'; sync(); } });
  const two = n => String(n).padStart(2, '0');
  const set = v => { input.value = v; input.dispatchEvent(new Event('input', { bubbles: true })); };
  const pick = (count, step, text, at, choose) => {
    const all = Array.from({ length: count }, (_, i) => h('button', { type: 'button', value: two(i * step), 'aria-label': `${text} ${i * step}`, onclick: () => choose(two(i * step)) }, two(i * step)));
    const row = h('div', { className: 'days', role: 'group', 'aria-label': text, onkeydown: e => {
      const go = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -6, ArrowDown: 6 }[e.key], to = go && all[all.indexOf(document.activeElement) + go];
      if (go) e.preventDefault();
      if (to) { for (const b of all) b.tabIndex = b === to ? 0 : -1; to.focus(); }
    } }, all);
    return { row, mark: () => { const on = all.find(b => b.value === input.value.slice(at, at + 2)); for (const b of all) { b.setAttribute('aria-pressed', String(b === on)); b.tabIndex = b === (on ?? all[0]) ? 0 : -1; } } };
  };
  const hours = pick(24, 1, 'Jam', 0, v => set(`${v}:${input.value.slice(3) || '00'}`));
  const minutes = pick(12, 5, 'Menit', 3, v => { set(`${input.value.slice(0, 2) || clockNow().slice(0, 2)}:${v}`); show(false); });
  const sync = () => {
    face.textContent = input.value ? niceTime(input.value) : 'Pilih jam';
    toggle.setAttribute('aria-label', `${label}: ${face.textContent}`);
    hours.mark(); minutes.mark();
  };
  const show = open => {
    const hadFocus = clock.contains(document.activeElement);
    clock.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    if (open) { hours.row.querySelector('[tabindex="0"]').focus({ preventScroll: true }); clock.scrollIntoView({ block: 'nearest', behavior: glide() }); }
    else if (hadFocus) toggle.focus();
  };
  clock.append(h('strong', null, 'Jam'), hours.row, h('strong', null, 'Menit'), minutes.row, required ? '' : btn('Tanpa jam', () => { set(''); show(false); }, { className: 'quiet' }));
  clock.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); show(false); } });
  input.guess = v => { if (!input.dataset.picked) { input.value = v; sync(); } };
  sync();
  return h('div', { className: 'field' }, h('label', { htmlFor: id }, label), toggle, clock, input);
}
const safeCover = v => /^data:image\/jpeg;base64,/.test(v ?? '') && v;
function field([name, label, opt], value = '') {
  const id = `f-${name}`, { area, options, secret, labels, check, cover, photos, more, ...rest } = opt;
  const base = { id, name, autocomplete: 'off', ...rest };
  if (photos) return photoField(id, name, label, value);
  if (cover) return coverField(id, name, label, value);
  if (check) return h('label', { className: 'check' }, h('input', { id, name, type: 'checkbox', checked: !!value }), icon(check), label);
  if (area) return h('div', { className: 'field' }, h('label', { htmlFor: id }, label), h('textarea', { ...base, rows: area, value }));
  if (options) return h('div', { className: 'field' }, h('label', { htmlFor: id }, label),
    h('select', base, options.map(o => h('option', { selected: o === value }, o))));
  if (labels) return labelField(base, label, value);
  if (rest.type === 'date') return dateField(base, label, value);
  if (rest.type === 'time') return timeField(base, label, value);
  const input = h('input', { ...base, ...(secret && { type: 'password', autocomplete: 'new-password' }), value });
  const [show, reveal] = secret ? peek(input) : [];
  return h('div', { className: 'field' }, h('label', { htmlFor: id }, label),
    secret ? h('div', { className: 'join' }, input, show, btn('Buat acak', async () => {
      if (input.value && !await ask('Ganti password di kolom ini dengan yang baru?', 'Ganti')) return;
      input.value = randomPassword(); input.form.dirty = true; reveal(true);
    })) : input);
}

// Kotak pesan bisa sedang berada di dalam dialog: jangan ikut terbuang bersama isi lamanya.
function fillDialog(content) {
  const el = $('toast');
  if (dialog.open) dialog.replaceChildren(content, ...(dialog.contains(el) ? [el] : []));
  else { document.body.append(el); dialog.replaceChildren(content); }
}
let returnTo;
function openDialog(title, body, submitText, onsubmit, { extra, secret } = {}) {
  const submit = h('button', { className: 'main' }, submitText);
  const error = h('p', { className: 'error', role: 'alert' });
  const form = h('form', {
    'data-secret': secret ? '1' : null,
    oninput: () => { form.dirty = true; },
    onsubmit: async e => {
      e.preventDefault();
      submit.disabled = true;
      error.textContent = '';
      try { await onsubmit(Object.fromEntries(new FormData(form))); dialog.close(); }
      catch (err) { error.textContent = err.message; }
      submit.disabled = false;
    },
  }, h('h2', { id: 'dialog-title' }, title), body, error,
  h('div', { className: 'actions' }, extra, btn('Batal', closeDialog, { className: 'quiet end' }), submit));
  returnTo = document.activeElement?.dataset.k;
  fillDialog(form);
  dialog.showModal();
}
async function closeDialog() {
  if (dialog.querySelector('form')?.dirty && !await ask('Buang perubahan yang belum disimpan?', 'Buang')) return;
  dialog.close();
}
// Pertanyaan ya atau tidak, di atas dialog yang sedang terbuka.
const ask = (text, yes) => new Promise(done => {
  const box = h('dialog', { className: 'ask', 'aria-label': text }, h('p', null, text), h('div', { className: 'actions' },
    btn('Batal', () => box.close(), { className: 'quiet end' }), btn(yes, () => box.close('ya'), { className: 'main' })));
  box.addEventListener('close', () => { done(box.returnValue === 'ya'); setTimeout(() => box.remove(), 200); });
  document.body.append(box);
  box.showModal();
});
dialog.addEventListener('cancel', e => { e.preventDefault(); closeDialog(); });
// Event close datang terlambat: jangan kosongkan dialog yang sudah dibuka lagi.
dialog.addEventListener('close', () => {
  if (dialog.open) return;
  document.body.append($('toast'));
  setTimeout(() => { if (!dialog.open) fillDialog(''); }, calm() ? 0 : 200); // isinya ikut memudar, baru dibuang
  if (document.activeElement === document.body) focusKey(returnTo); // tombol asalnya sudah digambar ulang
});

const spoken = (due, repeat, also = []) => `${[due, ...also].filter(Boolean).map(niceDate).join(' dan ')}${repeat ? `, ${repeat.toLowerCase()}` : ''}`;
// Satu kalimat bisa berisi beberapa hari ("gym tiap senin kamis"): tiap hari menjadi tugasnya sendiri.
function addTasks(title, base, extra = {}) {
  const { due, also = [], ...read } = ('time' in extra ? quickDate : quickTask)(title, today(), base), repeat = extra.repeat || read.repeat, time = extra.time ?? read.time;
  const made = [due, ...also].map(date => {
    const item = { id: crypto.randomUUID(), type: 'task' }, start = date || (repeat || time ? today() : '');
    put(item, { ...extra, title: read.title, due: start, ...(time && { time }), ...(repeat && { repeat, anchor: start }) });
    return item;
  });
  // Bisa salah menebak, jadi hasilnya selalu disebutkan dan bisa dibatalkan.
  if (due !== base || also.length || read.repeat || read.title !== title) toast(`"${read.title}" dijadwalkan ${spoken(due || today(), repeat, also)}${time ? `, jam ${niceTime(time)}` : ''}.`, due !== base || also.length || read.repeat ? 'Bukan tanggal' : 'Bukan jam', () => {
    for (const item of made.slice(1)) drop(latest(item));
    put(latest(made[0]), { title, due: base, repeat: extra.repeat ?? '', time: extra.time ?? '' });
  });
}
// draft: isinya sudah milik pengguna, jadi ditanya dulu sebelum dibuang.
function edit(type, item, preset, draft = !!preset) {
  const { name, fields } = FORMS[type];
  const source = { ...(item ?? { type, status: 'Dibaca', label: filter.note }), ...preset };
  const draw = list => list.map(f => field(f, source[f[0]] ?? '')), rest = fields.filter(f => f[2].more);
  const more = rest.length > 0 && h('details', { open: !!item || draft }, h('summary', null, `${rest.map(f => f[1].split(',')[0]).join(', ')}`), h('div', { className: 'more-fields' }, draw(rest)));
  more && more.addEventListener('invalid', () => { more.open = true; }, true); // kolom yang salah tidak boleh tersembunyi
  openDialog(item ? `Ubah ${name}` : `Tambah ${name}`, [...draw(fields.filter(f => !f[2].more)), more], 'Simpan', async values => {
    values.title = values.title.trim();
    if (type === 'note') {
      values.photos = JSON.parse(values.photos);
      if (values.photos.length) values.title ||= photoTitle();
    }
    if (!values.title) throw new Error('Isi namanya dulu.');
    // Yang baru dibuat langsung terlihat: catatan ada di halaman pertama, komik di urutan abjadnya.
    if (!item && type in find) find[type] = '';
    if (type === 'note') {
      values.pinned = 'pinned' in values;
      if (isList(item?.body) && hasBox(values.body)) values.body = toList(values.body); // baris baru di daftar centang ikut mendapat kotak
    }
    if (type === 'task') {
      if (values.repeat === ONCE) values.repeat = '';
      const { due, time } = form.elements;
      if (!item && !due.dataset.picked) return addTasks(values.title, '', { note: values.note, repeat: values.repeat, ...(time.dataset.picked && { time: values.time }) });
      if (values.repeat || values.time) values.due ||= today();
      values.anchor = item?.anchor && item.due === values.due ? item.anchor : values.due;
    }
    if ('label' in values) {
      const label = (values.newLabel ?? values.label).trim();
      delete values.newLabel;
      if (values.label === NEW_LABEL && !label) throw new Error('Isi nama jenis barunya dulu.');
      values.label = data.labels.find(l => l.toLowerCase() === label.toLowerCase()) ?? label;
    }
    for (const k of ['chapter', 'total']) if (k in values) values[k] = values[k] === '' ? null : Number(values[k]);
    if ('url' in values && (values.url = safeUrl(values.url)) === null) throw new Error('Tautan tidak valid. Contoh: contoh.com/halaman');
    if (values.photos?.length) await keepPhotos(values.photos); // fotonya harus sudah aman sebelum catatannya menunjuk ke sana
    if (type === 'password') filter.password = ''; // yang baru disimpan tidak tersembunyi oleh saringan
    // Yang urut abjad: buka halaman tempat isi barunya berada.
    if (!item) part = type === 'password' || type === 'comic' && !localStorage.getItem(SORT) ? Math.floor(of(type).filter(c => (!filter.comic || type !== 'comic' || c.status === filter.comic) && byName(c, values) < 0).length / PER_PAGE[type]) : 0;
    put(item ?? { type }, values);
  }, {
    secret: type === 'password',
    extra: item && btn('Hapus', () => { dialog.close(); remove(item); }, { className: 'quiet danger' }),
  });
  const form = dialog.querySelector('form');
  if (type === 'note') { form.className = 'note-form'; form.dataset.tint = formTint(source.label ?? ''); }
  if (type === 'task' && !item) {
    const { title, due, time } = form.elements;
    title.placeholder = 'Misalnya: besok ulangan mtk';
    title.oninput = () => { const r = quickTask(title.value, today(), ''); time.guess(r.time ?? ''); due.guess(r.due, r.due || r.repeat || r.time ? spoken(r.due || today(), r.repeat, r.also) : ''); };
    title.oninput();
  }
  if (type === 'comic') autofill(form, item, preset?.url);
  if (draft) form.dirty = true;
}
// Halaman yang dibagikan dari browser. Komik yang sudah ada diperbarui, bukan digandakan.
function openShared(shared) {
  const preset = fromShare(shared);
  const known = of('comic').find(c => c.title.toLowerCase() === preset.title.toLowerCase());
  if (known) preset.title = known.title;
  if (!preset.url) delete preset.url;
  edit('comic', known, preset);
}

// ---------- baris ----------
function opener(type, i, sub) {
  const b = btn('', () => type === 'note' ? readNote(i) : edit(type, i), { className: 'open', 'data-k': `o${i.id}` });
  b.append(h('span', { className: 'title' }, i.title));
  if (sub) b.append(h('span', { className: 'sub' }, sub));
  if (MENU[type]) onHold(b, () => itemMenu(i));
  return b;
}
const visit = i => safeUrl(i.url ?? '') && h('a', { href: safeUrl(i.url), target: '_blank', rel: 'noopener noreferrer', 'aria-label': `Buka ${i.title}` }, 'Buka');

const setStill = () => document.documentElement.toggleAttribute('data-still', !!localStorage.getItem(STILL));
// Rubah bereaksi sekali: arrive saat halaman dibuka, nod saat ada kemajuan, cheer saat semuanya selesai.
function react(how) {
  if (!localStorage.getItem(STILL)) view.querySelector('header')?.classList.add(how);
}
const cheer = () => react('cheer');
// Datanya langsung tersimpan. Hanya gambar ulangnya yang menunggu centang selesai bergerak, jadi baris tidak melompat di bawah jari.
let tickTimer, waiting = false;
function ticked(li, save, last) {
  const still = calm();
  waiting = !still;
  try { save(); } finally { waiting = false; }
  if (still) return last && cheer();
  const title = li.querySelector('.title');
  title.replaceChildren(h('span', null, title.textContent));
  li.classList.add('ticked');
  clearTimeout(tickTimer);
  tickTimer = setTimeout(() => { if (li.isConnected) { render(); react(last ? 'cheer' : 'nod'); } }, 340);
}
function finish(i, done, li) {
  // Dicentang sebelum waktunya, jadwalnya akan terus melompat maju dan tugasnya hilang dari Hari ini.
  if (done && i.repeat && i.due > today()) {
    li.querySelector('input').checked = false;
    return toast(`Belum waktunya. "${i.title}" bisa dicentang mulai ${niceDate(i.due)}.`);
  }
  const last = done && i.due && i.due <= today() && !of('task').some(t => t.id !== i.id && !t.done && t.due && t.due <= today());
  if (!done || !i.repeat) {
    if (!done) return put(i, { done: 0 });
    ticked(li, () => put(i, { done: Date.now() }), last);
    if (last) { toast('Semua tugas hari ini selesai.', 'Urungkan', () => put(i)); }
    return;
  }
  const due = nextDue(i, today());
  ticked(li, () => put(i, { due }), last);
  toast(`"${i.title}" selesai. Berikutnya ${niceDate(due)}.`, 'Urungkan', () => put(i));
}

function read(i) {
  const next = nextChapter(i);
  put(i, next);
  react(next.status === 'Tamat' ? 'cheer' : 'nod');
  turnPage(i, next.chapter);
  toast(`${i.title}: chapter ${next.chapter}${next.status === 'Tamat' ? ', tamat' : ''}.`, 'Urungkan', () => put(i));
}

// Sampul terangkat, angkanya bergulir, dan garis kemajuannya memanjang dari tempat terakhir.
function turnPage(old, chapter) {
  const open = view.querySelector(`.comic [data-k="${CSS.escape(`o${old.id}`)}"]`), time = { duration: 420, easing: HALUS };
  if (!open || calm()) return;
  open.querySelector('.cover').animate([{}, { transform: 'translateY(-6px) rotate(-1.5deg)', offset: .4 }, {}], time);
  const number = open.querySelector('.sub b'), bar = open.querySelector('.bar i');
  if (number && old.chapter) {
    const was = h('i', { 'aria-hidden': 'true' }, String(old.chapter)), now = h('span', null, String(chapter));
    number.className = 'roll';
    number.replaceChildren(was, now);
    was.animate([{}, { transform: 'translateY(-100%)' }], time).onfinish = () => number.replaceChildren(String(chapter));
    now.animate([{ transform: 'translateY(100%)' }, {}], time);
  }
  bar?.animate([{ transform: `scaleX(${Math.min(1, (old.chapter || 0) / old.total)})` }, {}], time);
}

// Tahan (jari atau mouse), klik kanan, atau tombol menu di keyboard.
function onHold(el, open) {
  let timer, x, y;
  const stop = () => clearTimeout(timer);
  // Menu muncul di bawah jari: tanpa ini, mengangkat jari langsung menekan tombol di bawahnya, misalnya Hapus.
  const swallow = e => { if (e.detail) { e.preventDefault(); e.stopPropagation(); } }; // detail 0: dari keyboard
  const start = () => {
    if (dialog.open || !el.isConnected) return;
    addEventListener('click', swallow, true);
    addEventListener('pointerdown', () => removeEventListener('click', swallow, true), { capture: true, once: true });
    open();
  };
  el.addEventListener('pointerdown', e => {
    if (e.button) return;
    [x, y] = [e.clientX, e.clientY];
    stop();
    timer = setTimeout(() => { navigator.vibrate?.(15); start(); }, 500);
  });
  el.addEventListener('pointermove', e => { if (Math.hypot(e.clientX - x, e.clientY - y) > 10) stop(); });
  for (const e of ['pointerup', 'pointercancel', 'pointerleave']) el.addEventListener(e, stop);
  el.addEventListener('contextmenu', e => { e.preventDefault(); stop(); start(); });
}
const latest = note => boxOf(note.type).items.find(i => i.id === note.id) ?? note; // bisa berubah dari tab lain selagi dialognya terbuka
// Catatan dibuka untuk dibaca dulu, supaya isinya tidak berubah tanpa sengaja.
function readNote(note) {
  fillDialog(h('div', { className: 'reader', 'data-tint': tint(note.label) },
    note.label && h('span', { className: 'tag' }, note.label),
    h('h2', { id: 'dialog-title', tabIndex: -1, autofocus: true }, note.title), // fokus di atas, supaya catatan panjang tidak langsung tergulir ke tombolnya
    isList(note.body) ? checklist(note) : note.body && h('p', null, note.body),
    note.photos?.length > 0 && h('div', { className: 'photos' }, note.photos.map((key, n) => photo(key, `Foto ${n + 1} dari ${note.photos.length}`))),
    h('div', { className: 'actions' }, listButton(note), btn('Tutup', () => dialog.close(), { className: 'quiet end' }),
      btn('Ubah', () => { dialog.close(); edit('note', latest(note)); }, { className: 'main' }))));
  returnTo = `o${note.id}`;
  if (!dialog.open) dialog.showModal();
}
function checklist(note) {
  return h('ul', { className: 'checks' }, note.body.split('\n').map((line, n) => line.trim() && h('li', null, h('label', { className: 'check' },
    h('input', { type: 'checkbox', checked: line.startsWith('☑'), onchange: () => {
      const now = latest(note);
      // Isinya diubah tab lain: tampilkan dulu yang baru, jangan mencentang baris yang salah.
      if (now.body?.split('\n')[n]?.slice(1) !== line.slice(1)) return readNote(now);
      put(now, { body: tickLine(now.body, n) });
      dialog.querySelector('.actions').firstChild.replaceWith(listButton(latest(note)));
    } }), h('span', null, line.replace(/^[☐☑] ?/, ''))))));
}
// Teks biasa bisa dijadikan daftar centang. Daftar yang sudah dicentang bisa dipakai lagi dari awal.
function listButton(note) {
  const change = run => { const now = latest(note); put(now, { body: run(now.body) }); readNote(latest(note)); toast(run === toList ? 'Dijadikan daftar centang.' : 'Semua centang dikosongkan.', 'Urungkan', () => { dialog.close(); put(now); }); };
  const [text, run] = !isList(note.body) ? ['Jadikan daftar', toList] : ['Kosongkan', clearList];
  return h('button', { type: 'button', className: 'quiet', hidden: run === toList ? !note.body?.trim() : !note.body.includes('☑'), onclick: () => change(run) }, text);
}
// Tunda atau majukan. Tanggal awal tugas berulang tetap, supaya hari ulangannya tidak ikut bergeser.
function reschedule(tasks, due) {
  for (const i of tasks) put(i, { due, ...(i.repeat && { anchor: i.anchor || i.due || due }) });
  toast(`${tasks.length === 1 ? `"${tasks[0].title}"` : `${tasks.length} tugas`} dipindah ke ${due === today() ? 'hari ini' : niceDate(due)}.`, 'Urungkan', () => { for (const i of tasks) put(i); });
}
// Laci tidak bisa memberi tahu saat tertutup, jadi pengingatnya dititipkan ke kalender.
function toCalendar(task) {
  const GOOGLE = 'Google Kalender', OTHER = 'Kalender lain (file .ics)';
  openDialog('Tambah ke kalender', [
    h('p', null, `"${task.title}", ${niceDate(task.due)}${task.time ? ` jam ${niceTime(task.time)}` : ''}${task.repeat ? `, ${task.repeat.toLowerCase()}` : ''}.`),
    field(['time', 'Jam', { type: 'time', required: true }], task.time || '08:00'),
    field(['where', 'Kalender', { options: 'standalone' in navigator ? [OTHER, GOOGLE] : [GOOGLE, OTHER] }]), // iPhone membuka file .ics langsung
    h('p', { className: 'hint' }, 'Google Kalender menerima judul dan keterangan tugas ini. Jika tugasnya diubah di Laci, kalender tidak ikut berubah.'),
  ], 'Tambahkan', ({ time, where }) => {
    if (where === GOOGLE) return void window.open(calendarLink(task, time), '_blank', 'noopener');
    download(calendarFile(task, time), 'text/calendar', 'laci-tugas.ics');
    toast('File kalender dibuat. Buka filenya untuk menambahkannya ke kalender.');
  });
}
const MENU = {
  // Di HP tombolnya hanya ada di menu ini, di PC tetap terlihat di barisnya.
  password: i => [['copy', 'Salin password', now => copy(now.secret, 'Password', true)], i.user && ['copy', 'Salin user', now => copy(now.user, 'Username')], safeUrl(i.url ?? '') && ['next', 'Buka situs', now => window.open(safeUrl(now.url), '_blank', 'noopener')]].filter(Boolean).map(a => [...a, { className: 'phone' }]),
  note: i => [[i.pinned ? 'unpin' : 'pin', i.pinned ? 'Lepas sematan' : 'Sematkan', now => { put(now, { pinned: !i.pinned }); toast(i.pinned ? 'Sematan dilepas.' : 'Catatan disematkan di atas.'); }]],
  task: i => i.done ? [] : [['today', 'Pindah ke hari ini', 0], ['calendar', 'Pindah ke besok', 1], ['calendar', 'Pindah ke 7 hari lagi', 7]].filter(([, , n]) => today(n) !== i.due).map(([name, text, n]) => [name, text, now => reschedule([now], today(n))]).concat(i.due ? [['calendar', 'Tambah ke kalender', toCalendar]] : []),
  comic: i => STATUS.filter(s => s !== i.status).map(s => ['comic', `Tandai ${s}`, now => { put(now, { status: s }); toast(`${i.title}: ${s}.`, 'Urungkan', () => put(now)); }]),
};
function itemMenu(note, from = `o${note.id}`) {
  const actions = MENU[note.type](latest(note));
  const act = run => () => { dialog.close(); run(latest(note)); };
  returnTo = from;
  const entry = (name, text, run, props) => { const b = btn('', act(run), props); b.append(icon(name), text); return b; };
  fillDialog(h('div', { className: 'menu', 'data-secret': note.type === 'password' ? '1' : null }, h('h2', { id: 'dialog-title' }, note.title),
    actions.map(a => entry(...a)), actions.length > 0 && h('hr'),
    entry('trash', 'Hapus', remove, { className: 'danger' }),
    btn('Batal', () => dialog.close(), { className: 'quiet' })));
  dialog.showModal();
}

const withBar = (i, b) => {
  if (i.chapter && i.total) {
    const fill = h('i');
    fill.style.transform = `scaleX(${Math.min(1, i.chapter / i.total)})`;
    b.append(h('span', { className: 'bar', 'aria-hidden': 'true' }, fill)); // angkanya sudah tertulis di atasnya
  }
  return b;
};
// Hasil cek kebocoran, hanya diingat selama bagian Password terbuka.
const leaks = new Map();
function checkLeaks() {
  openDialog('Cek kebocoran', [
    h('p', null, 'Password dicocokkan dengan daftar kebocoran milik Have I Been Pwned. Butuh internet.'),
    h('p', { className: 'hint' }, 'Password aslinya tidak pernah dikirim. Yang dikirim hanya 5 huruf pertama dari sidik SHA-1-nya, lalu dicocokkan di perangkat ini.')], 'Periksa', async () => {
    const secrets = [...new Set(of('password').map(i => i.secret))].filter(Boolean), held = lock, found = new Map();
    try {
      for (let n = 0; n < secrets.length; n += 8) await Promise.all(secrets.slice(n, n + 8).map(async s => found.set(s, await leakCount(s))));
    } catch (e) { console.error(e); throw new Error('Layanan belum terjangkau. Periksa internet, lalu coba lagi.'); }
    if (lock !== held) return; // terkunci sementara menunggu
    for (const [secret, count] of found) leaks.set(secret, count);
    render();
    const bad = of('password').filter(i => leaks.get(i.secret)).length;
    toast(bad ? `${bad} password pernah bocor. Tandanya ada di daftar.` : 'Tidak ada password yang ditemukan di daftar kebocoran.');
  }, { secret: true });
}
// Dihitung di perangkat ini saja, saat bagian Password terbuka.
const weakness = i => {
  const twin = of('password').find(o => o.id !== i.id && o.secret === i.secret), leaked = leaks.get(i.secret);
  return leaked ? 'Pernah bocor, segera ganti' : twin ? `Sama dengan password ${twin.title}` : i.secret?.length < 12 ? 'Terlalu pendek, kurang dari 12 karakter' : '';
};
const withWarning = (i, b) => {
  const text = weakness(i);
  if (text) b.append(h('span', { className: 'sub late' }, text));
  return b;
};
// Warna dan motif tetap untuk judul yang sama, jadi tiap komik dan akun mudah dikenali.
const hash = text => { const n = [...text].reduce((n, c) => Math.imul(n ^ c.codePointAt(0), 16777619), 2166136261); return (n ^ n >>> 15) >>> 0; };
const COLORS = 10, MOTIFS = 8;
// Dihitung untuk seluruh rak menurut abjad: enam sampul berurutan tidak pernah sewarna, dan pasangan warna dengan motif baru terulang setelah hampir semuanya terpakai.
function looks() {
  const seen = new Set(), last = [], out = new Map();
  for (const i of of('comic').sort(byName)) {
    const n = hash(i.title);
    let look, spare;
    for (let k = 0; k < COLORS * MOTIFS && !look; k++) {
      const c = (n + k) % COLORS, m = ((n >>> 5) + Math.floor(k / COLORS)) % MOTIFS;
      if (last.includes(c)) continue;
      if (seen.has(c * MOTIFS + m)) spare ??= [c, m]; else look = [c, m];
    }
    look ??= spare;
    seen.add(look[0] * MOTIFS + look[1]);
    if (last.push(look[0]) > 5) last.shift();
    out.set(i.id, look);
  }
  return out;
}
let shelfLooks = new Map();
function comicCover(i) {
  const image = safeCover(i.cover), [color, motif] = shelfLooks.get(i.id) ?? [0, 0], longest = Math.max(...i.title.split(/\s/).map(w => w.length));
  return h('span', { className: 'cover', 'data-c': image ? 'photo' : color, 'data-m': image ? null : motif },
    image && h('img', { src: image, alt: '' }),
    h('span', { className: `title${longest > 10 || i.title.length > 32 ? ' tiny' : longest > 7 || i.title.length > 18 ? ' small' : ''}` }, i.title),
    i.status !== 'Dibaca' && h('span', { className: 'state' }, i.status));
}
// Kapan tugasnya. Tanggal yang sudah jelas dari halamannya diganti jamnya; jika tanggalnya tertulis, jamnya di bawah judul supaya judulnya tidak terjepit.
const plainDay = i => !search.value.trim() && i.due === today(page === 'today' ? day : 0);
function when(i) {
  if (!i.due) return null;
  const late = !i.done && i.due < today() || passed(i);
  const text = plainDay(i) ? i.time && niceTime(i.time) + (passed(i) ? ', lewat' : '') : i.due === today() ? 'Hari ini' : page === 'today' && late && i.due < today() ? `${(Date.parse(today()) - Date.parse(i.due)) / DAY} hari lalu` : niceDate(i.due);
  return text && h('span', { className: late ? 'when late' : 'when' }, text);
}
const moreButton = i => h('button', { type: 'button', className: 'quiet more', 'aria-label': `Pilihan untuk ${i.title}`, 'data-k': `m${i.id}`, onclick: () => itemMenu(i, `m${i.id}`) }, icon('more'));
const rows = {
  task: i => h('li', { className: i.done ? 'row done' : 'row' },
    h('label', { className: 'tick' }, h('input', { type: 'checkbox', checked: !!i.done, 'aria-label': `Selesai: ${i.title}`, 'data-k': `c${i.id}`, onchange: e => finish(i, e.target.checked, e.target.closest('li')) })),
    opener('task', i, [i.time && !plainDay(i) && `Jam ${niceTime(i.time)}`, i.repeat, i.note].filter(Boolean).join('. ')),
    when(i),
    !i.done && moreButton(i)),
  comic: i => {
    const b = opener('comic', i, i.chapter ? ['Ch. ', h('b', null, String(i.chapter)), i.total ? ` / ${i.total}` : ''] : 'Belum dibaca');
    b.querySelector('.title').replaceWith(comicCover(i));
    return h('li', { className: 'comic' }, withBar(i, b), h('div', { className: 'acts' },
      i.status !== 'Tamat' && btn('+1', () => read(i), { 'aria-label': `Tambah satu chapter ${i.title}`, 'data-k': `n${i.id}` }),
      visit(i)));
  },
  password: i => h('li', { className: 'row' },
    h('span', { className: 'mark', 'aria-hidden': 'true', 'data-c': hash(i.title) % 6 }, [...i.title][0].toUpperCase()),
    withWarning(i, opener('password', i, i.user)),
    i.user && btn('Salin user', () => copy(i.user, 'Username'), { className: 'quiet' }),
    btn('Salin password', () => copy(i.secret, 'Password', true)),
    visit(i), moreButton(i)),
  note: i => {
    const b = opener('note', i, i.body);
    b.classList.add('note');
    b.dataset.tint = tint(i.label);
    if (isList(i.body)) { // daftar tampil seperti struk belanja, lengkap dengan hitungannya
      const lines = i.body.split('\n').filter(l => l.trim()), ticks = lines.filter(l => l.startsWith('☑')).length;
      b.classList.add('receipt');
      b.append(h('span', { className: 'tally' }, `${ticks} dari ${lines.length} beres`));
    }
    else if (SHAPES.includes(i.label?.toLowerCase())) b.dataset.shape = i.label.toLowerCase();
    if (i.label) b.prepend(h('span', { className: sameTint(i.label) ? 'tag' : 'unseen' }, i.label)); // warna sudah menandai jenisnya, namanya cukup untuk pembaca layar
    if (i.photos?.length) b.prepend(h('span', { className: 'thumb' }, photo(i.photos[0]), i.photos.length > 1 && h('span', null, `+${i.photos.length - 1}`)));
    if (i.pinned) b.append(h('span', { className: 'pin', role: 'img', 'aria-label': 'Disematkan' }, icon('pin')));
    return h('li', null, b);
  },
};
const SHAPES = ['ide', 'resep', 'info', 'penting']; // jenis yang kartunya punya bentuk sendiri
const tint = label => label ? data.labels.indexOf(label) % 8 : 'none';
const sameTint = label => data.labels.some(l => l !== label && tint(l) === tint(label) && of('note').some(n => n.label === l));
function list(type, items) {
  if (type === 'comic') shelfLooks = looks();
  return h('ul', { className: { note: 'notes', comic: 'shelf' }[type] ?? 'list' }, items.map(rows[type]));
}
// Daftar tugas yang panjang dipotong dulu, supaya halamannya tetap cepat di HP lambat.
const whole = new Set();
function some(title, type, items) {
  const first = page === 'task' && find.task.trim() ? 8 : 20; // saat mencari, daftarnya digambar ulang di setiap huruf
  if (type !== 'task' || items.length <= first + 5 || whole.has(title)) return list(type, items);
  return [list(type, items.slice(0, first)), btn(`Tampilkan ${items.length - first} lainnya`, () => { whole.add(title); render(); focusKey(`o${items[first].id}`); }, { className: 'rest' })];
}
const group = (title, type, items, action) => items.length ? h('section', null, action ? h('div', { className: 'headline' }, h('h2', null, title), action) : h('h2', null, title), some(title, type, items)) : null;
const lateGroup = late => group('Terlambat', 'task', late, btn('Pindah ke hari ini', () => reschedule(late, today())));
const doneFold = done => done.length ? h('details', { open: doneOpen, ontoggle: e => { doneOpen = e.target.open; } }, h('summary', null, `Selesai (${done.length})`), some('Selesai', 'task', done)) : null;
const empty = text => h('p', { className: 'empty' }, text);
// Balon ucapan rubah di kepala halaman: menunjukkan langkah pertama di bagian yang masih kosong.
const say = (title, text, ...actions) => h('div', { className: 'say' }, h('h2', null, title), text && h('p', null, text), actions.length > 0 && h('div', { className: 'chips' }, actions));
const start = (type, text, preset, props) => btn(text, () => edit(type, null, preset, false), props);
// Kata yang dicari ditandai di hasilnya.
function markFound(root, q) {
  if (!q) return;
  for (const el of root.querySelectorAll('.title, .sub')) for (const node of [...el.childNodes]) {
    const at = node.nodeType === 3 ? node.data.toLowerCase().indexOf(q) : -1;
    if (at < 0) continue;
    const hit = node.splitText(at);
    hit.splitText(q.length);
    hit.replaceWith(h('mark', null, hit.data));
  }
}
const head = (title, type, pose = type, info = '') => h('header', { 'data-type': pose ?? '' }, sky(), h('div', { className: 'heading' }, h('h1', null, title), info && h('p', null, info)), type && h('button', { type: 'button', className: 'main add', 'data-k': 'add', onclick: () => edit(type) }, icon('plus'), h('span', null, `Tambah ${FORMS[type].name}`)));
const chips = (type, names) => slide(h('div', { className: 'chips slide', role: 'group', 'aria-label': 'Saring', 'data-type': type }, ['', ...names].map(n =>
  btn(n || 'Semua', () => { filter[type] = n; part = 0; render(); }, { 'aria-pressed': String(filter[type] === n), 'data-k': `f${n}`, 'data-tint': type === 'note' && n ? tint(n) : null }))));
// Jari sudah bisa menggeser sendiri, mouse belum.
function slide(bar) {
  let from, moved;
  bar.addEventListener('pointerdown', e => { moved = false; from = e.pointerType === 'mouse' && e.button === 0 ? e.clientX + bar.scrollLeft : null; });
  bar.addEventListener('pointermove', e => {
    if (from == null || !e.buttons) return;
    if (Math.abs(from - e.clientX - bar.scrollLeft) > 4) moved = true;
    if (moved) bar.scrollLeft = from - e.clientX;
  });
  bar.addEventListener('dragstart', e => e.preventDefault()); // kalau tidak, browser menyeret gambar sampulnya
  bar.addEventListener('click', e => { if (moved) { e.stopPropagation(); moved = false; } }, true); // menggeser bukan menekan
  return bar;
}
function placeSlide(left) {
  const bar = view.querySelector('.slide');
  if (!bar) return;
  bar.scrollLeft = left;
  const a = bar.getBoundingClientRect(), b = bar.querySelector('[aria-pressed=true]').getBoundingClientRect();
  const by = b.left < a.left + 48 ? b.left - a.left - 48 : Math.max(0, b.right - a.right + 48);
  if (by) bar.scrollBy({ left: by, behavior: glide() });
}
const PER_PAGE = { note: 6, comic: 10, password: 10 };
let part = 0; // halaman yang terbuka di Catatan, Komik, atau Password, mulai dari 0
// Paling banyak lima angka supaya muat di HP: 1 2 3 … 9
function pager(type, last, go) {
  const n = part;
  const shown = last < 5 ? Array.from({ length: last + 1 }, (_, i) => i) : n < 3 ? [0, 1, 2, null, last] : n > last - 3 ? [0, null, last - 2, last - 1, last] : [0, null, n, null, last];
  return h('div', { className: 'pager', role: 'navigation', 'aria-label': `Halaman ${FORMS[type].name}` },
    h('button', { type: 'button', 'aria-label': 'Halaman sebelumnya', 'data-k': 'prev', disabled: n === 0, onclick: () => go(n - 1, 'prev') }, icon('back')),
    shown.map(i => i === null ? h('span', { 'aria-hidden': 'true' }, '…')
      : btn(String(i + 1), () => go(i, `p${i}`), { 'aria-label': `Halaman ${i + 1}`, 'aria-current': i === n ? 'page' : null, 'data-k': `p${i}` })),
    h('button', { type: 'button', 'aria-label': 'Halaman berikutnya', 'data-k': 'next', disabled: n === last, onclick: () => go(n + 1, 'next') }, icon('next')));
}
const matches = q => i => [i.title, i.user, i.note, i.body, i.label, i.url].some(t => t?.toLowerCase().includes(q));
// Hanya hasilnya yang digambar ulang saat mengetik, supaya keyboard HP tidak terputus.
function finder(type, items, none, draw) {
  const out = h('div', { className: 'found' });
  const input = h('input', { type: 'search', value: find[type], placeholder: `Cari ${FORMS[type].name}`, 'aria-label': `Cari ${FORMS[type].name}`, autocomplete: 'off', 'data-k': 'find', oninput: () => { find[type] = input.value; part = 0; fill(); } });
  const fill = () => {
    const q = input.value.trim().toLowerCase(), hits = q ? items.filter(matches(q)) : items;
    if (draw && hits.length) { out.replaceChildren(...draw(hits, q).filter(Boolean)); return markFound(out, q); }
    const size = PER_PAGE[type], last = Math.max(0, Math.ceil(hits.length / size) - 1);
    part = Math.min(part, last);
    const go = (to, key) => {
      const side = Math.sign(to - part);
      part = to;
      fill();
      focusKey(key);
      if (out.getBoundingClientRect().top < 0) view.querySelector('.find').scrollIntoView({ behavior: glide() });
      move(out.firstElementChild, { opacity: 0, transform: `translateX(${side * 28}px)` }, 400);
    };
    out.replaceChildren(...hits.length ? [list(type, hits.slice(part * size, (part + 1) * size)), last ? pager(type, last, go) : ''] : [empty(items.length ? `Tidak ada ${FORMS[type].name} yang cocok${filter[type] ? ` di ${filter[type]}` : ''}. Coba kata lain.` : none)]);
    markFound(out, q);
  };
  fill();
  return [h('div', { className: 'find' }, icon('search'), input), out];
}

function quickAdd(due) {
  const input = h('input', { name: 'title', placeholder: due === today() ? 'Misalnya: besok beli beras' : `Tambah tugas untuk ${niceDate(due)}`, 'aria-label': 'Tugas baru', autocomplete: 'off', 'data-k': 'quick' });
  return h('form', { className: 'join', onsubmit: e => {
    e.preventDefault();
    const title = input.value.trim();
    if (!title) return input.focus();
    input.value = '';
    addTasks(title, due);
  } }, input, h('button', null, 'Tambah'));
}

const HALUS = 'cubic-bezier(.22, 1, .36, 1)'; // sama dengan --halus di style.css
function move(el, from, duration, options) {
  if (!calm()) el.animate([from, { opacity: 1, transform: 'none' }], { duration, easing: HALUS, ...options });
}
const places = () => new Map([...view.querySelectorAll('li > .open')].map(b => [b.dataset.k, { li: b.parentElement, at: b.parentElement.getBoundingClientRect() }]));
const offscreen = box => box.top > innerHeight || box.bottom < 0 || !box.height;
// Baris yang bergeser meluncur ke tempat barunya, baris baru muncul perlahan.
function settle(before) {
  const after = places(), gone = [...before].filter(([k, { at }]) => !after.has(k) && !offscreen(at));
  if (gone.length === 1) leave(gone[0][1]);
  for (const [k, { li, at: now }] of after) {
    const old = before.get(k)?.at;
    if (offscreen(now)) continue;
    if (!old) move(li, { opacity: 0 }, 360);
    else if (old.top !== now.top || old.left !== now.left) move(li, { transform: `translate(${old.left - now.left}px, ${old.top - now.top}px)` }, 360);
  }
}

// Satu baris yang dihapus atau selesai memudar di tempatnya. Banyak sekaligus, misalnya saat menyaring, langsung diganti.
function leave({ li, at }) {
  if (calm()) return;
  const ghost = h('ul', { className: `ghost ${li.parentElement.className}`, inert: true, 'aria-hidden': 'true' }, li);
  Object.assign(ghost.style, { left: `${at.left}px`, top: `${at.top}px`, width: `${at.width}px`, display: 'block', padding: 0, margin: 0 });
  document.body.append(ghost);
  ghost.animate([{}, { opacity: 0, transform: 'scale(.96)' }], { duration: 180, easing: 'ease-in' }).onfinish = () => ghost.remove();
}

// Laci hari bergeser ke hari yang dipilih, lalu isinya menyusul dari arah yang sama.
function pickDay(n) {
  const x = () => view.querySelector('.week [aria-pressed=true]').getBoundingClientRect().left;
  const before = x(), side = Math.sign(n - day);
  day = n;
  render();
  if (!side) return;
  move(view.querySelector('.week [aria-pressed=true]'), { transform: `translateX(${before - x()}px)` }, 440, { pseudoElement: '::before' });
  move(view.querySelector('h1'), { opacity: 0 }, 440);
  // Hanya daftar hari itu: kolom isian dan "Lanjut baca" tidak berubah, jadi tetap diam.
  move(view.querySelector('.join + *'), { opacity: 0, transform: `translateX(${side * 28}px)` }, 440);
}

// Bintang mengikuti jam, bukan umur elemennya: halaman yang digambar ulang tidak mengulang geraknya dari awal.
function sky() {
  const el = h('div', { className: 'sky', 'aria-hidden': 'true' }, h('i'));
  el.style.setProperty('--since', `${-Math.round(performance.now())}ms`);
  return el;
}

// Pengingat backup: di antara tugas dan komik di Hari ini, tidak menutupi apa pun. Setelah ditutup, baru muncul lagi 14 hari kemudian.
// Di Safari iPhone, cara memasangnya didahulukan karena di sana datanya bisa terhapus lebih cepat.
const inSafari = navigator.standalone === false;
const remindText = h('span'), remindGo = btn('', () => inSafari ? showInstall() : backup());
const remind = h('div', { id: 'remind', role: 'status', hidden: true }, remindText, remindGo,
  h('button', { type: 'button', className: 'quiet', 'aria-label': 'Tutup pengingat', onclick: () => { localStorage.setItem(LATER, String(Date.now())); showRemind(); } }, icon('close')));
document.body.append(remind);
function showRemind() {
  const old = at => Date.now() - at > 14 * DAY;
  remindText.textContent = inSafari ? 'Safari bisa menghapus data Laci setelah 7 hari tidak dibuka.' : data.lastBackup ? 'Backup sudah lebih dari 14 hari.' : 'Data belum dibackup.';
  remindGo.textContent = inSafari ? 'Cegah' : 'Simpan backup';
  remind.hidden = !(page === 'today' && !search.value.trim() && (inSafari || data.items.length && old(data.lastBackup)) && old(Number(localStorage.getItem(LATER))));
  if (remind.hidden) return document.body.append(remind);
  const next = view.querySelector('.strip');
  if (next) next.before(remind); else view.append(remind);
}

// ---------- halaman ----------
const byDue = (a, b) => (a.due || '9').localeCompare(b.due || '9') || (a.time || '9').localeCompare(b.time || '9') || a.updated - b.updated;
const recent = (a, b) => b.updated - a.updated;
// Urutannya tetap selama halamannya terbuka: jika +1 memindahkan barisnya, ketukan kedua mengenai komik lain.
let readOrder;
function lastRead(comics) {
  const at = c => c.read ?? c.updated;
  readOrder ??= comics.toSorted((a, b) => at(b) - at(a)).map(c => c.id);
  return comics.toSorted((a, b) => readOrder.indexOf(a.id) - readOrder.indexOf(b.id)); // yang baru belum punya urutan (-1), jadi di atas
}
const taskCount = (open, now, word) => { const late = open.filter(t => t.due && t.due < now).length; return `${open.length} ${word}${late ? `, ${late} terlambat` : ''}`; };
const fresh = () => !data.items.length && !Object.keys(data.deleted).length && !localStorage.getItem(STORE);
// Rak satu baris yang bisa digeser.
function strip(section) {
  section?.classList.add('strip');
  if (section) slide(section.querySelector('.shelf'));
  return section;
}
const pages = {
  today: { name: 'Hari ini', icon: 'today', draw() {
    const now = today(), shown = today(day), tasks = of('task').filter(t => t.due);
    const on = date => t => t.due === date || (date === now && !t.done && t.due < now); // yang terlambat ikut hari ini
    const due = tasks.filter(on(shown)).sort(byDue), open = due.filter(t => !t.done), done = due.filter(t => t.done), late = open.filter(t => t.due < now);
    return [
      head([new Date(`${shown}T00:00`).toLocaleDateString('id', { weekday: 'long' }), h('span', null, ', '), h('span', { className: 'tanggal' }, new Date(`${shown}T00:00`).toLocaleDateString('id', { day: 'numeric', month: 'long' }))], null, null, open.length ? taskCount(open, now, 'tugas') : done.length ? 'Semua beres' : ''),
      h('div', { className: 'week', role: 'group', 'aria-label': 'Tujuh hari ke depan' }, Array.from({ length: 7 }, (_, n) => {
        const date = today(n), count = tasks.filter(t => !t.done).filter(on(date)).length;
        return h('button', { type: 'button', 'aria-pressed': String(n === day), 'aria-label': `${longDate(date)}, ${count} tugas`, 'data-k': `d${n}`, onclick: () => pickDay(n) },
          h('span', null, new Date(`${date}T00:00`).toLocaleDateString('id', { weekday: 'short' })), h('b', null, String(Number(date.slice(8)))),
          h('span', { className: count ? 'count' : '' }, count ? String(count) : ''));
      })),
      quickAdd(shown),
      fresh() ? say('Halo! Mau simpan apa dulu?', 'Semuanya bisa dipakai langsung, tanpa mendaftar.', start('task', 'Tulis tugas'), start('note', 'Tulis catatan'), start('comic', 'Catat komik'), btn('Simpan password', () => go('password')))
        : late.length ? [lateGroup(late), group('Hari ini', 'task', open.filter(t => t.due >= now))] : open.length ? some('Hari ini', 'task', open) : empty(done.length ? (day ? 'Tugas di tanggal ini sudah beres.' : 'Beres. Tidak ada lagi tugas untuk hari ini.') : day ? 'Belum ada tugas di tanggal ini.' : 'Tidak ada tugas untuk hari ini.'),
      doneFold(done),
      strip(group('Lanjut baca', 'comic', lastRead(of('comic').filter(c => c.status === 'Dibaca')).slice(0, 5))),
    ].flat(2);
  } },
  task: { name: 'Tugas', icon: 'task', draw() {
    const now = today(), all = of('task').sort(byDue);
    if (!all.length) return [head('Tugas', 'task'), say('Belum ada tugas', 'Tulis seperti bicara, tanggalnya terbaca sendiri. Coba salah satu:', ...['Bayar listrik tanggal 20', 'Belanja sabtu', 'Olahraga tiap senin kamis'].map(title => start('task', title, { title })))];
    const left = all.filter(t => !t.done);
    return [head('Tugas', 'task', 'task', left.length ? taskCount(left, now, 'belum selesai') : 'Semua beres'), ...finder('task', all, '', (hits, q) => {
      if (!hits.some(t => !t.done) && q) return [group('Selesai', 'task', hits)];
      const open = hits.filter(t => !t.done), late = open.filter(t => t.due && t.due < now), done = hits.filter(t => t.done).sort((a, b) => b.done - a.done);
      return [
        !open.length && !q && empty('Semua tugas sudah beres.'),
        lateGroup(late),
        group('Hari ini', 'task', open.filter(t => t.due === now)),
        group('Nanti', 'task', open.filter(t => t.due > now)),
        group('Tanpa tanggal', 'task', open.filter(t => !t.due)),
        q ? group('Selesai', 'task', done) // yang dicari tidak disembunyikan di lipatan
          : doneFold(done),
      ];
    })];
  } },
  comic: { name: 'Komik', icon: 'comic', draw() {
    const read = localStorage.getItem(SORT), all = read ? lastRead(of('comic')) : of('comic').sort(byName), shown = all.filter(c => !filter.comic || c.status === filter.comic);
    if (!all.length) return [head('Komik', 'comic'), say('Raknya masih kosong', 'Tambah satu komik, lalu ketuk +1 tiap selesai satu chapter. Sampulnya dibuatkan dari judulnya.', start('comic', 'Isi rak pertama'))];
    const reading = all.filter(c => c.status === 'Dibaca').length, ended = all.filter(c => c.status === 'Tamat').length;
    const [input, out] = finder('comic', shown, `Belum ada komik berstatus ${filter.comic}.`);
    return [head('Komik', 'comic', 'comic', `${reading} dibaca${ended ? `, ${ended} tamat` : ''}`), input, h('div', { className: 'headline' }, chips('comic', STATUS),
      all.length > 1 && h('label', { className: 'sort' }, 'Urutkan', h('select', { 'data-k': 'sort', onchange: e => { if (e.target.value) localStorage.setItem(SORT, '1'); else localStorage.removeItem(SORT); readOrder = null; part = 0; render(); } },
        h('option', { value: '' }, 'Abjad'), h('option', { value: '1', selected: !!read }, 'Terakhir dibaca')))), out];
  } },
  password: { name: 'Password', icon: 'password', draw() {
    const all = of('password').sort(byName);
    if (!lock) return [head('Password', null, 'password', localStorage.getItem(STORE) ? 'Terkunci' : ''), gateForm ??= gate(localStorage.getItem(STORE) ? 'unlock' : 'create')];
    if (!all.length) return [head('Password', 'password', 'password'), say('Brankasnya siap', 'Tambah satu akun, atau pindahkan semuanya dari Chrome atau Edge sekaligus.', start('password', 'Akun pertama'), btn('Impor dari browser', importPasswords))];
    const weak = all.filter(weakness);
    const [input, out] = finder('password', filter.password ? weak : all, 'Tidak ada password yang perlu diganti.');
    input.classList.add('stay');
    return [head('Password', 'password', 'password', `${all.length} akun${weak.length ? `, ${weak.length} perlu diganti` : ''}`), input,
      h('div', { className: 'headline' }, weak.length || filter.password ? chips('password', ['Perlu diganti']) : '', btn('Cek kebocoran', checkLeaks, { 'data-k': 'leak' })), out];
  } },
  note: { name: 'Catatan', icon: 'note', draw() {
    const all = of('note').sort((a, b) => !!b.pinned - !!a.pinned || recent(a, b)), used = data.labels.filter(l => all.some(n => n.label === l));
    if (!used.includes(filter.note)) filter.note = '';
    const shown = all.filter(n => !filter.note || n.label === filter.note);
    if (!all.length) return [head('Catatan', 'note'), say('Mau mencatat apa?', 'Tiap jenis punya warnanya sendiri, jadi mudah dicari lagi.', ...LABEL_HINTS.map((label, n) => start('note', label, { label }, { 'data-tint': n })))];
    const lists = all.filter(n => isList(n.body)).length;
    const [input, out] = finder('note', shown);
    return [head('Catatan', 'note', 'note', `${all.length} catatan${lists ? `, ${lists} daftar` : ''}`), input, used.length ? chips('note', used) : null, out];
  } },
  settings: { name: 'Pengaturan', draw: () => [
    head('Pengaturan', null, null, data.lastBackup ? `Backup terakhir ${niceDate(iso(new Date(data.lastBackup)))}` : 'Belum pernah dibackup'),
    h('div', { className: 'panels' },
      panel('backup', 'Backup', data.lastBackup ? `Terakhir ${new Date(data.lastBackup).toLocaleString('id', { dateStyle: 'medium', timeStyle: 'short' })}` : 'Belum pernah disimpan',
        h('p', null, 'File backup berisi semua bagian dan terenkripsi dengan master password. Pakai juga untuk memindahkan data antara HP dan PC.'),
        btn('Simpan backup', backup, { className: 'main' }), btn('Gabungkan backup', importBackup)),
      server.available && panel('sync', 'Sinkron', link ? syncNote ? h('b', { className: 'error', role: 'status' }, syncNote) : link.at ? `Terakhir ${new Date(link.at).toLocaleString('id', { dateStyle: 'medium', timeStyle: 'short' })}` : 'Terhubung' : 'Belum terhubung',
        h('p', null, link ? `Terhubung sebagai ${link.email}.` : 'HP dan PC memakai data yang sama. Semua isinya dienkripsi di perangkat ini dulu, jadi server tidak bisa membacanya.'),
        h('p', null, 'Hanya pengisian komik otomatis yang tidak dienkripsi: tautannya dibuka server, dan fotonya dibaca Google.'),
        link && photoNote && h('p', { className: 'error' }, photoNote),
        btn(link ? 'Hubungkan lagi' : 'Hubungkan', connect, { className: link ? '' : 'main' }), link && btn('Putuskan', disconnect)),
      'showSaveFilePicker' in window && panel('auto', 'Backup otomatis', autoFile ? autoIssue ? h('b', { className: 'error' }, 'Perlu diizinkan lagi') : `Aktif, ke ${autoFile.name}` : 'Mati',
        h('p', null, autoFile ? `Laci memperbarui ${autoFile.name} setiap ada perubahan selama bagian Password terbuka.` : 'Pilih satu file baru, lalu Laci memperbaruinya sendiri selama bagian Password terbuka. Saat terkunci, Laci tidak bisa mengenkripsi filenya.'),
        autoFile && autoIssue && h('p', { className: 'error' }, 'Backup otomatis terakhir gagal. Izinkan lagi, atau pilih file lain.'),
        autoFile && autoIssue && btn('Izinkan lagi', () => needLock() || askAuto()),
        btn(autoFile ? 'Pilih file lain' : 'Pilih file', pickAuto), autoFile && btn('Hentikan', stopAuto)),
      trashPanel(),
      inSafari && panel('install', 'Pasang di iPhone', 'Supaya data tidak terhapus',
        h('p', null, 'Safari bisa menghapus data Laci setelah 7 hari tidak dibuka. Laci yang dipasang di layar utama tidak terkena aturan itu.'), btn('Lihat caranya', showInstall)),
      panel('import', 'Impor password', 'Dari Chrome atau Edge',
        h('p', null, 'Ekspor dulu dari pengelola password browsernya menjadi file .csv.'), btn('Impor dari browser', importPasswords)),
      panel('master', 'Master password', !localStorage.getItem(STORE) ? 'Belum dibuat' : lock ? 'Terbuka' : 'Terkunci',
        h('p', null, 'Hanya bagian Password yang dikunci dan dienkripsi. Bagian itu terkunci sendiri setelah 5 menit tanpa aktivitas. Master password yang lupa tidak bisa dipulihkan.'),
        lock ? btn('Ganti master password', changePassword) : btn('Buka bagian Password', () => go('password'))),
      panel('look', 'Tampilan', `${petName()} ${localStorage.getItem(STILL) ? 'diam' : 'bergerak'}, warna ${THEMES.find(([v]) => v === (localStorage.getItem(THEME) ?? ''))[1].toLowerCase()}`,
        h('h3', null, 'Hewan'),
        h('div', { className: 'chips', role: 'group', 'aria-label': 'Hewan' }, PETS.map(([value, text]) => btn(text, () => setLook(PET, value), { 'aria-pressed': String(text === petName()), 'data-k': `g${value}` }))),
        h('label', { className: 'check' }, h('input', { type: 'checkbox', checked: !localStorage.getItem(STILL), 'data-k': 'still',
          onchange: e => { if (e.target.checked) localStorage.removeItem(STILL); else localStorage.setItem(STILL, '1'); setStill(); render(); } }), 'Gambar dan latar bergerak'),
        h('p', null, `Gerakan ${petName().toLowerCase()} berbeda di setiap bagian. ${petName()} ${petName() === 'Panda' ? 'berguling' : 'melompat'} saat semua tugas hari ini selesai.`),
        h('div', { className: 'choice' }, h('h3', null, 'Warna'), h('div', { className: 'icons', role: 'group', 'aria-label': 'Warna' }, THEMES.map(([value, text, sign]) => btn(icon(sign), () => setLook(THEME, value), { 'aria-label': text, title: text, 'aria-pressed': String(value === (localStorage.getItem(THEME) ?? '')), 'data-k': `t${value}` })))))),
  ] },
};
const THEMES = [['', 'Ikut perangkat', 'device'], ['terang', 'Terang', 'today'], ['gelap', 'Gelap', 'moon']];
const PETS = [['', 'Rubah'], ['panda', 'Panda']];
const petName = () => PETS.find(([v]) => v === (localStorage.getItem(PET) ?? ''))?.[1] ?? 'Rubah';
function setLook(key, value) {
  if (value) localStorage.setItem(key, value); else localStorage.removeItem(key);
  const change = () => { applyTheme(); render(); };
  if (document.startViewTransition && !calm()) document.startViewTransition(change); else change();
}
// Satu baris per hal: judul dan keadaannya terlihat, penjelasannya dibuka jika perlu. Hanya satu yang terbuka.
let panelOpen = '';
const panel = (key, title, state, ...body) => h('details', { className: 'setting', name: 'atur', open: panelOpen === key, ontoggle: e => { if (e.target.open) panelOpen = key; else if (panelOpen === key) panelOpen = ''; } },
  h('summary', { 'data-k': `s${key}` }, h('h2', null, title), h('span', null, state)), h('div', { className: 'inside' }, body));
let doneOpen = false;
function trashPanel() {
  const all = trash(), shut = !lock && localStorage.getItem(STORE);
  return panel('trash', 'Tempat sampah', all.length ? `${all.length} item` : 'Kosong',
    h('p', null, `Yang dihapus disimpan 30 hari di sini, lalu hilang selamanya.${shut ? ' Password yang terhapus terlihat setelah bagian Password dibuka.' : ''}`),
    all.length > 0 && h('ul', { className: 'bin' }, all.map(i => h('li', null,
      h('span', null, h('span', { className: 'title' }, i.title), h('span', { className: 'sub' }, `${pages[i.type].name}, sisa ${Math.max(1, Math.ceil(30 - (Date.now() - i.trashed) / DAY))} hari`)),
      btn('Kembalikan', () => { put(latest(i), { trashed: 0 }); focusKey('strash'); toast(`"${i.title}" dikembalikan.`); }, { 'aria-label': `Kembalikan ${i.title}` })))),
    all.length > 0 && btn('Kosongkan tempat sampah', emptyTrash));
}

function results(q) {
  const found = SECTIONS.map(t => group(pages[t].name, t, of(t).filter(matches(q)).sort(byName)));
  return [head('Hasil pencarian', null, null, `${SECTIONS.reduce((n, t) => n + of(t).filter(matches(q)).length, 0)} cocok`), !lock && localStorage.getItem(STORE) && h('p', { className: 'hint' }, 'Bagian Password terkunci, jadi isinya tidak ikut dicari.'), ...(found.some(Boolean) ? found : [empty('Tidak ada yang cocok. Coba kata lain.')])];
}
const focusKey = key => [...view.querySelectorAll('[data-k]')].find(e => e.dataset.k === key)?.focus();
let badge;
// Jumlah tugas hari ini di ikon aplikasi yang terpasang. Tidak semua perangkat mendukungnya.
function showBadge() {
  const count = of('task').filter(t => !t.done && t.due && t.due <= today()).length;
  if (count !== badge) navigator.setAppBadge?.(badge = count).catch(() => {});
}
function render() {
  if (waiting) return;
  drawnOn = today();
  drawnPassed = of('task').filter(passed).length;
  $('lock').hidden = !lock;
  const key = view.contains(document.activeElement) && document.activeElement.dataset.k;
  const typed = view.querySelector('[data-k=quick]')?.value, bar = view.querySelector('.slide');
  const barType = bar?.dataset.type, left = bar?.scrollLeft;
  const q = search.value.trim().toLowerCase(), before = !q && drawn === page && places();
  drawn = q ? null : page;
  const shelfAt = view.querySelector('.strip .shelf')?.scrollLeft;
  view.replaceChildren(...(q ? results(q) : pages[page].draw()).filter(Boolean));
  if (q) markFound(view, q);
  if (shelfAt) view.querySelector('.strip .shelf')?.scrollTo(shelfAt, 0);
  const quick = view.querySelector('[data-k=quick]');
  if (quick && typed) quick.value = typed;
  if (key) focusKey(key);
  placeSlide(view.querySelector('.slide')?.dataset.type === barType ? left : 0);
  if (before) settle(before);
  showRemind();
  showBadge();
  for (const b of document.querySelectorAll('[data-page]')) {
    if (!q && b.dataset.page === page) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  }
}
// Isi masuk dari arah menunya: ke samping di HP, ke atas atau bawah di PC. Kepala halaman diam karena memuat tombol + yang melayang.
function show(name) {
  const order = [...document.querySelectorAll('nav [data-page]')].map(b => b.dataset.page).concat('settings');
  const side = Math.sign(order.indexOf(name) - order.indexOf(page)), axis = matchMedia('(max-width: 720px)').matches ? 'X' : 'Y';
  whole.clear();
  page = name; day = part = 0; readOrder = null; search.value = find.task = find.comic = find.note = find.password = '';
  render();
  react('arrive');
  scrollTo(0, 0);
  if (side) for (const el of view.querySelectorAll(':scope > :not(header, .find)')) move(el, { opacity: 0, transform: `translate${axis}(${side * 28}px)` }, 400);
}
function go(name) {
  if (name !== page) history.pushState({ page: name }, '');
  show(name);
}
// Di HP tombol + menyingkir saat menggulir ke bawah, lalu muncul lagi saat ke atas atau di ujung daftar.
let lastY = 0;
addEventListener('scroll', () => {
  const end = scrollY + innerHeight >= document.documentElement.scrollHeight - 8;
  if (!end && Math.abs(scrollY - lastY) < 8) return;
  document.documentElement.toggleAttribute('data-down', !end && scrollY > lastY && scrollY > 0);
  lastY = scrollY;
}, { passive: true });
// Tombol Kembali di HP: tutup formulir dulu, lalu ke bagian sebelumnya, bukan keluar dari Laci.
addEventListener('popstate', e => {
  const asking = document.querySelector('.ask[open]');
  if (asking || dialog.open) { history.pushState({ page }, ''); return asking ? asking.close() : closeDialog(); }
  show(e.state?.page ?? 'today');
});

// ---------- backup dan master password ----------
function needLock(why = 'Buka bagian Password dulu. Backup dikunci dengan master password.') {
  if (lock) return false;
  go('password');
  toast(why);
  return true;
}
function download(text, type, name) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  h('a', { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
async function backup() {
  if (needLock()) return;
  if (!await save()) return;
  const lastBackup = Date.now();
  download(await backupOf(lastBackup), 'application/json', `laci-backup-${today()}.json`);
  data.lastBackup = lastBackup;
  save();
  toast('Backup dibuat. Simpan filenya di luar perangkat ini.');
}
// Backup otomatis ke satu file. Izin filenya hanya bisa disimpan di IndexedDB, bukan localStorage.
const WRITE = { mode: 'readwrite' };
let autoFile, autoIssue = false;
const autoStore = (mode, run, name = 'file') => new Promise((resolve, reject) => {
  const open = indexedDB.open('laci', 2);
  open.onupgradeneeded = () => { for (const s of ['file', 'photo']) if (!open.result.objectStoreNames.contains(s)) open.result.createObjectStore(s); };
  open.onerror = () => reject(open.error);
  open.onsuccess = () => {
    const db = open.result, tx = db.transaction(name, mode), request = run(tx.objectStore(name));
    tx.oncomplete = () => { db.close(); resolve(request.result); };
    tx.onabort = () => { db.close(); reject(tx.error); };
  };
});
// Foto disimpan di IndexedDB karena localStorage hanya memuat sekitar 5 MB. Kuncinya nomor foto yang tertulis di catatan.
const shots = new Map(); // yang sudah dibaca atau baru dipilih
const photoStore = (mode, run) => autoStore(mode, run, 'photo');
const usedPhotos = () => new Set(data.items.flatMap(i => i.photos ?? []));
async function readPhoto(id) {
  if (!shots.has(id)) { const src = safeCover(await photoStore('readonly', s => s.get(id))); if (src) shots.set(id, src); }
  return shots.get(id);
}
async function keepPhotos(ids) {
  try { for (const id of ids) if (shots.has(id)) await photoStore('readwrite', s => s.put(shots.get(id), id)); }
  catch (e) { console.error(e); throw new Error('Foto belum tersimpan. Penyimpanan perangkat mungkin penuh.'); }
}
function photo(id, alt = '') {
  const img = h('img', { alt });
  if (shots.has(id)) img.src = shots.get(id);
  else readPhoto(id).catch(console.error).then(src => { if (src) img.src = src; else img.replaceWith(h('span', { className: 'missing' }, 'Foto belum ada di perangkat ini.')); });
  return img;
}
// Isi file backup: semua bagian beserta fotonya.
// shortcut: seluruh foto ditulis ulang setiap backup, jadi mulai lambat di atas kira-kira 100 foto. Pisahkan file fotonya jika itu terjadi.
async function backupOf(lastBackup) {
  const key = lock, photos = {};
  for (const id of usedPhotos()) { const src = await readPhoto(id); if (src) photos[id] = src; }
  return seal({ ...merge({ ...data, lastBackup }, vault), photos }, key);
}
async function restorePhotos(photos = {}) {
  const good = Object.entries(photos).filter(([, src]) => safeCover(src));
  for (const [id, src] of good) shots.set(id, src);
  await keepPhotos(good.map(([id]) => id));
}
// Foto yang tidak dipakai catatan mana pun baru dibuang setelah 7 hari, supaya Urungkan dan tab lain tetap aman.
async function tidyPhotos() {
  const used = usedPhotos(), old = await autoStore('readonly', s => s.get('lepas')) ?? {}, loose = {};
  for (const id of await photoStore('readonly', s => s.getAllKeys())) {
    if (used.has(id)) continue;
    if (Date.now() - (loose[id] = old[id] ?? Date.now()) > 7 * DAY) { await photoStore('readwrite', s => s.delete(id)); delete loose[id]; }
  }
  await autoStore('readwrite', s => s.put(loose, 'lepas'));
}
// Dipanggil dari antrean simpan. Kegagalannya tidak boleh dianggap gagal menyimpan data.
async function writeAuto() {
  if (!autoFile) return;
  const before = autoIssue;
  try {
    if (await autoFile.queryPermission(WRITE) !== 'granted') { autoIssue = true; return; } // izinnya diminta oleh askAuto
    const lastBackup = Date.now(), out = await autoFile.createWritable(); // file lama baru diganti setelah close berhasil
    await out.write(await backupOf(lastBackup));
    await out.close();
    autoIssue = false;
    data = merge({ ...data, lastBackup }, JSON.parse(localStorage.getItem(OPEN)) ?? emptyData());
    localStorage.setItem(OPEN, JSON.stringify(data));
    showRemind();
  } catch (e) {
    console.error(e);
    autoIssue = true;
    if (!before) toast('Backup otomatis gagal. File mungkin dipindah atau dihapus.', 'Atur', () => { panelOpen = 'auto'; go('settings'); });
  }
  if (page === 'settings' && !dialog.open) render();
}
// Hanya boleh dipanggil dari ketukan: browser menolak meminta izin tanpa itu.
async function askAuto() {
  if (!autoFile) return;
  const state = await autoFile.requestPermission(WRITE).catch(() => 'denied');
  if (state === 'granted') save(); else toast('Backup otomatis belum diizinkan.', 'Izinkan', askAuto);
}
async function pickAuto() {
  if (needLock()) return;
  let file;
  try { file = await showSaveFilePicker({ suggestedName: 'laci-backup-otomatis.json', types: [{ accept: { 'application/json': ['.json'] } }] }); }
  catch (e) { if (e.name !== 'AbortError') toast('File tidak bisa dipakai. Pilih lokasi lain.'); return; }
  autoFile = file; autoIssue = false;
  try { await autoStore('readwrite', s => s.put(file, 'auto')); } catch (e) { console.error(e); return toast('Pilihan file tidak bisa diingat oleh browser ini.'); }
  await save();
  if (!autoIssue) toast(lock ? 'Backup otomatis aktif.' : 'File dipilih. Diisi saat bagian Password dibuka lagi.');
}
async function stopAuto() {
  await autoStore('readwrite', s => s.delete('auto'));
  autoFile = undefined; autoIssue = false;
  render();
  toast('Backup otomatis dihentikan. File yang sudah ada tidak dihapus.');
}

function showInstall() {
  const steps = [data.items.length || localStorage.getItem(STORE) ? 'Simpan backup dulu lewat Pengaturan. Data di Safari tidak ikut pindah.' : '',
    'Ketuk tombol Bagikan di Safari.', 'Pilih "Tambah ke Layar Utama".', 'Mulai sekarang buka Laci dari layar utama.'].filter(Boolean);
  if (steps.length > 3) steps.push('Di sana, buka Pengaturan, lalu Gabungkan backup.');
  fillDialog(h('div', { className: 'menu' }, h('h2', { id: 'dialog-title' }, 'Pasang Laci di iPhone'),
    h('ol', null, steps.map(s => h('li', null, s))), btn('Tutup', () => dialog.close(), { className: 'quiet' })));
  returnTo = null;
  dialog.showModal();
}

function importPasswords() {
  if (needLock('Buka bagian Password dulu, lalu ulangi impornya.')) return;
  openDialog('Impor password', [
    h('p', null, 'Di Chrome atau Edge, buka pengelola password, lalu pengaturannya, dan pilih ekspor. Pilih file .csv hasilnya di sini.'),
    fileField('File .csv', '.csv,text/csv'),
    h('p', { className: 'notice' }, 'File .csv itu tidak terenkripsi. Hapus filenya setelah impor selesai.')], 'Impor', async v => {
    const found = fromCsv(await v.file.text());
    if (!lock) throw new Error('Bagian Password sudah terkunci. Buka lagi, lalu ulangi.');
    const key = i => JSON.stringify([i.title, i.user ?? '', i.secret]), known = new Set(of('password').map(key));
    const fresh = found.filter(i => !known.has(key(i)) && known.add(key(i)));
    vault.items = [...vault.items, ...fresh.map(i => ({ ...i, type: 'password', id: crypto.randomUUID(), updated: Date.now() }))];
    if (fresh.length && !await save()) throw new Error('Password sudah dibaca tetapi belum tersimpan.');
    toast(`${fresh.length} password diimpor${found.length > fresh.length ? `, ${found.length - fresh.length} sudah ada` : ''}. Sekarang hapus file .csv-nya.`);
  }, { secret: true });
}
const secretField = (name, label, props) => {
  const input = h('input', { id: `f-${name}`, name, type: 'password', required: true, autocomplete: 'current-password', ...props });
  return h('div', { className: 'field' }, h('label', { htmlFor: input.id }, label), h('div', { className: 'join' }, input, peek(input)[0]));
};
const fileField = (label = 'File backup', accept = '.json,application/json') => {
  const face = h('span', null, 'Pilih file'), input = h('input', { id: 'f-file', name: 'file', type: 'file', required: true, accept, onchange: () => { face.textContent = input.files[0]?.name ?? 'Pilih file'; } });
  return h('div', { className: 'field' }, h('span', { className: 'name' }, label), h('label', { className: 'upload' }, face, input));
};
const newFields = () => [
  secretField('fresh', 'Master password baru', { autocomplete: 'new-password', minLength: 12, 'aria-describedby': 'hint' }),
  h('p', { className: 'hint', id: 'hint' }, 'Minimal 12 karakter. Beberapa kata acak lebih mudah diingat dan sulit ditebak.'),
  secretField('again', 'Ulangi master password', { autocomplete: 'new-password' })];
const checkNew = v => {
  if (v.fresh.length < 12) throw new Error('Master password minimal 12 karakter.');
  if (v.fresh !== v.again) throw new Error('Kedua master password tidak sama.');
};

function importBackup() {
  if (localStorage.getItem(STORE) && needLock()) return;
  openDialog('Gabungkan backup', [h('p', null, 'Isi backup ditambahkan ke data di sini. Jika item yang sama berbeda, versi terbaru dipakai.'), fileField(), secretField('old', 'Master password file backup')], 'Gabungkan', async v => {
    const opened = await openVault(await v.file.text(), v.old);
    // Tanpa pemeriksaan ini, brankas yang dibuat tab lain bisa tertimpa.
    if (!lock && localStorage.getItem(STORE)) throw new Error('Buka bagian Password dulu, lalu ulangi.');
    await restorePhotos(opened.data.photos);
    lock ??= opened.lock; // belum ada brankas: pakai master password dari backup
    absorb(opened.data);
    if (!await save()) throw new Error('Data sudah digabung tetapi belum tersimpan.');
    toast('Backup digabungkan.');
  });
}
function changePassword() {
  openDialog('Ganti master password', [secretField('old', 'Master password sekarang'), ...newFields()], 'Ganti', async v => {
    checkNew(v);
    if (link) {
      await sync();
      if (syncNote) throw new Error('Master password hanya bisa diganti saat sinkron berjalan. Periksa internet, lalu coba lagi.');
    }
    await queue;
    const opened = await openVault(localStorage.getItem(STORE), v.old);
    const next = await createLock(v.fresh);
    await queue;
    if (!lock) throw new Error('Bagian Password sudah terkunci. Buka lagi, lalu ulangi.');
    absorb(opened.data);
    if (link) writeLink({ keys: await seal({ key: link.key }, next) }); // harus lebih dulu dari brankasnya
    localStorage.setItem(STORE, await seal(vault, next));
    lock = next;
    save(); // backup otomatis ikut memakai master password baru
    toast('Master password diganti. Backup lama tetap memakai yang lama.', 'Simpan backup baru', backup);
  }, { secret: true });
}

// ---------- sinkron ----------
let link = server.available ? JSON.parse(localStorage.getItem(LINK)) : null, syncNote = '', photoNote = '', syncTimer;
const ivOf = text => text ? parseFile(text).iv : null;
function writeLink(changes) {
  const now = JSON.parse(localStorage.getItem(LINK));
  link = now && { ...now, ...changes }; // null: sudah diputuskan di tab lain
  if (link) localStorage.setItem(LINK, JSON.stringify(link));
}
function syncSoon() {
  if (!link) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(sync, 1500);
}
async function access() {
  if (link.expires > Date.now() + 60_000) return link.access;
  try { writeLink(await server.refresh(link.refresh)); }
  catch (e) { throw [400, 401, 403].includes(e.status) ? new Error('Login sudah berakhir. Hubungkan lagi.') : e; }
  if (!link) throw new Error('Sinkron sudah diputuskan.');
  return link.access;
}
// Satu per satu, juga antar tab, supaya sesi login tidak diperbarui dua kali bersamaan.
async function sync() {
  if (!link) return;
  await navigator.locks.request(LINK, async () => {
    link = JSON.parse(localStorage.getItem(LINK));
    if (!link) return;
    try {
      const there = await server.photoIds(await access()); // sebelum catatannya diambil: foto yang ada di daftar ini pasti sudah punya catatan
      const blocked = await exchange();
      syncNote = !blocked ? '' : lock ? 'Master password diganti di perangkat lain. Hubungkan lagi dengan master password yang baru.' : 'Password belum tersinkron. Buka bagian Password sekali.';
      if (!blocked) writeLink({ at: Date.now() });
      await exchangePhotos(there);
    } catch (e) {
      const offline = e instanceof TypeError || e.name === 'TimeoutError' || e.status >= 500;
      if (!offline) console.error(e);
      syncNote = offline ? 'Server belum terjangkau. Dicoba lagi otomatis.' : e.message;
    }
  });
  if (page === 'settings' && !dialog.open) render();
}
// Hasilnya true jika bagian Password menunggu pengguna.
async function exchange() {
  for (let n = 0; n < 4; n++) {
    const mark = localStorage.getItem(DIRTY), token = await access();
    if (!mark && await server.version(token) === link.version) return false;
    const row = await server.row(token);
    if (!row) throw new Error('Data di server tidak ditemukan. Putuskan, lalu hubungkan lagi.');
    const key = await syncLock(link.key), remote = await openWithKey(row.open, key.key), patch = {};
    const before = data;
    data = merge(merge(data, JSON.parse(localStorage.getItem(OPEN)) ?? emptyData()), remote);
    if (!same(data, before)) { localStorage.setItem(OPEN, JSON.stringify(data)); render(); }
    if (!same(data, remote)) patch.open = await seal(data, key);
    const run = queue.then(() => exchangeVault(row, patch));
    queue = run.then(() => true, () => true);
    const blocked = await run;
    const sent = Object.keys(patch).length > 0;
    if (sent && !await server.update(token, row.version, patch)) continue; // perangkat lain lebih dulu: ambil lagi, gabungkan lagi
    writeLink({ version: row.version + (sent ? 1 : 0), ...(patch.vault && { iv: ivOf(patch.vault) }), ...(patch.keys && { keys: null }) });
    if (!blocked && localStorage.getItem(DIRTY) === mark) localStorage.removeItem(DIRTY);
    return blocked;
  }
  throw new Error('Perangkat lain sedang menyimpan. Dicoba lagi otomatis.');
}
// Catatannya selalu dikirim lebih dulu, fotonya menyusul. Sepuluh foto per putaran supaya sinkron lain tidak lama menunggu.
async function exchangePhotos(there) {
  const used = usedPhotos();
  photoNote = there || !used.size ? '' : 'Foto belum ikut tersinkron, karena tempatnya di server belum dibuat.';
  if (!there || !link) return;
  const here = new Set(await photoStore('readonly', s => s.getAllKeys())), key = await syncLock(link.key), stored = new Set(there);
  const up = [...used].filter(id => here.has(id) && !stored.has(id)), down = [...used].filter(id => !here.has(id) && stored.has(id)), gone = there.filter(id => !used.has(id));
  for (const id of up.slice(0, 10)) await server.addPhoto(await access(), id, await seal({ id, src: await readPhoto(id) }, key));
  for (const id of down.slice(0, 10)) {
    const box = await server.photo(await access(), id);
    if (!box) continue; // baru saja dihapus perangkat lain
    const got = await openWithKey(box, key.key);
    if (got.id !== id || !safeCover(got.src)) throw new Error('Foto dari server rusak.');
    shots.set(id, got.src);
    await keepPhotos([id]);
  }
  if (gone.length) await server.dropPhotos(await access(), gone.slice(0, 100));
  if (down.length && !dialog.open) render();
  if (up.length > 10 || down.length > 10) syncSoon();
}
// link.iv menandai brankas terakhir yang sama di kedua sisi, jadi terlihat sisi mana yang berubah tanpa membukanya.
async function exchangeVault(row, patch) {
  const local = localStorage.getItem(STORE), mine = ivOf(local), theirs = ivOf(row.vault), clean = !local || mine === link.iv, held = lock;
  const adopt = () => { localStorage.setItem(STORE, row.vault); writeLink({ iv: theirs }); };
  if (mine === theirs) { writeLink({ iv: theirs }); return false; }
  if (local && theirs === link.iv) {
    if (parseFile(local).salt !== parseFile(row.keys).salt) {
      if (!link.keys) return true;
      patch.keys = link.keys;
    }
    patch.vault = local;
    return false;
  }
  if (held && parseFile(row.vault).salt === held.salt) {
    const [remote, stored] = [await openWithKey(row.vault, held.key), await openWithKey(local, held.key)];
    if (lock !== held) return true; // terkunci sementara menunggu
    vault = merge(merge(vault, stored), remote);
    if (same(vault, remote)) adopt();
    else { patch.vault = await seal(vault, held); localStorage.setItem(STORE, patch.vault); }
    render();
    return false;
  }
  if (!clean) return true;
  adopt();
  if (held) { lockVault(); toast('Master password diganti di perangkat lain. Buka lagi dengan yang baru.'); } else { gateForm = null; render(); }
  return false;
}
function connect() {
  if (localStorage.getItem(STORE) && needLock('Buka bagian Password dulu, lalu hubungkan lagi.')) return;
  openDialog('Hubungkan sinkron', [
    field(['email', 'Email akun', { type: 'email', required: true, autocomplete: 'username' }], link?.email),
    secretField('account', 'Kata sandi akun'),
    secretField('master', 'Master password'),
    h('p', { className: 'hint' }, 'Jika akun ini sudah berisi data, pakai master password dari perangkat pertama. Data di sini digabungkan, lalu kedua perangkat memakai master password yang sama.')], 'Hubungkan', async v => {
    const email = v.email.trim(), session = await server.login(email, v.account);
    await navigator.locks.request(LINK, async () => {
      let row = await server.row(session.access), key;
      if (!row) {
        if (!lock) throw new Error('Akun ini masih kosong. Buat master password dulu di bagian Password.');
        await queue;
        const stored = localStorage.getItem(STORE), opened = await openVault(stored, v.master);
        key = newSyncKey();
        row = { version: 1, open: await seal(data, await syncLock(key)), vault: stored, keys: await seal({ key }, opened.lock) };
        await server.create(session.access, row);
      } else {
        const opened = await openVault(row.vault, v.master);
        ({ key } = await openWithKey(row.keys, opened.lock.key));
        if (!lock && localStorage.getItem(STORE)) throw new Error('Bagian Password sudah terkunci. Buka lagi, lalu ulangi.');
        await queue;
        lock = opened.lock; gateForm = null; lastActive = Date.now();
        absorb(opened.data);
        localStorage.setItem(STORE, row.vault);
      }
      link = { ...session, email, key, version: 0, iv: ivOf(row.vault) };
      localStorage.setItem(LINK, JSON.stringify(link));
    });
    if (!await save()) throw new Error('Sudah terhubung, tetapi datanya belum tersimpan di perangkat ini.');
    await sync();
    toast(syncNote || 'Terhubung. Data tersinkron otomatis.');
  }, { secret: true });
}
async function disconnect() {
  if (!await ask('Putuskan sinkron di perangkat ini? Data di sini dan di server tidak dihapus.', 'Putuskan')) return;
  server.logout(link.access).catch(() => {}); // tanpa internet pun tetap diputuskan di sini
  localStorage.removeItem(LINK); localStorage.removeItem(DIRTY);
  link = null; syncNote = '';
  render();
}
addEventListener('online', syncSoon);
document.addEventListener('visibilitychange', () => { if (!document.hidden) syncSoon(); });
setInterval(() => { if (!document.hidden) sync(); }, 60_000);

// ---------- gerbang bagian Password ----------
function gate(mode, begun) {
  if (!globalThis.crypto?.subtle) return h('p', { className: 'error' }, 'Bagian Password hanya bisa dibuka lewat HTTPS atau localhost.');
  if (mode === 'create' && !begun) return h('div', { className: 'gate' }, say('Satu kunci untuk semua akun'),
    h('ul', { className: 'points' }, [['copy', 'Salin user dan password dengan satu ketukan.'], ['lock', 'Dienkripsi di perangkat ini sebelum disimpan.'], ['password', 'Password acak dibuatkan, yang kembar atau terlalu pendek diberi tanda.']].map(([name, text]) => h('li', null, icon(name), text))),
    btn('Buat kunci', () => { gateForm = gate('create', true); render(); view.querySelector('[name=fresh]').focus(); }, { className: 'main' }),
    btn('Sudah punya backup', importBackup, { className: 'quiet' }));
  const kinds = {
    unlock: [[secretField('old', 'Master password', { 'data-k': 'old' })], 'Buka', v => openVault(localStorage.getItem(STORE), v.old)],
    create: [[
      h('p', null, 'Kuncinya satu master password. Hanya bagian ini yang dikunci, bagian lain tetap terbuka.'), ...newFields(),
      h('p', { className: 'notice' }, 'Master password tidak bisa dipulihkan. Catat di tempat aman.')], 'Buat master password', async v => {
      checkNew(v);
      const made = await createLock(v.fresh);
      if (localStorage.getItem(STORE)) throw new Error('Master password sudah dibuat di tab lain. Muat ulang halaman ini.');
      return { data: emptyData(), lock: made };
    }],
  };
  const [body, action, run] = kinds[mode];
  const error = h('p', { className: 'error', role: 'alert' });
  const submit = h('button', { className: 'main' }, action);
  const form = h('form', { className: 'gate', onsubmit: async e => {
    e.preventDefault();
    const values = Object.fromEntries(new FormData(form));
    submit.disabled = true; error.textContent = '';
    try {
      const opened = await run(values);
      lock = opened.lock;
      absorb(opened.data);
      purge(vault, Date.now());
      lastActive = Date.now();
      gateForm = null;
      save();
      askAuto();
    } catch (err) { error.textContent = err.message; submit.disabled = false; form.querySelector('input').focus(); }
  } }, body, error, submit, mode === 'create' && btn('Sudah punya backup', importBackup, { className: 'quiet' }));
  return form;
}

for (const key of ['today', ...SECTIONS]) document.querySelector('nav').append(h('button', { type: 'button', 'data-page': key, onclick: () => go(key) }, icon(pages[key].icon), h('span', null, pages[key].name)));
$('settings').dataset.page = 'settings';
$('settings').onclick = () => go('settings');
$('lock').onclick = lockVault;
search.oninput = render;

if ('showSaveFilePicker' in window) autoStore('readonly', s => s.get('auto')).then(f => { autoFile = f; if (page === 'settings') render(); }).catch(console.error);
navigator.storage?.persist?.(); // minta browser tidak membuang data saat penyimpanan penuh
setStill();
sync();
tidyPhotos().catch(console.error);
if (location.hash.startsWith('#bagikan?')) {
  const shared = Object.fromEntries(new URLSearchParams(location.hash.slice(9)));
  page = 'comic';
  history.replaceState({ page }, '', location.pathname); // muat ulang tidak membuka formulirnya lagi
  render();
  openShared(shared);
} else render();
// Pintasan saat ikon Laci ditahan: #tambah-task, #tambah-note, #tambah-comic.
function shortcut() {
  const type = location.hash.match(/^#tambah-(task|note|comic)$/)?.[1];
  if (!type) return;
  history.replaceState({ page }, '', location.pathname);
  if (dialog.open) return; // tulisan yang sedang dibuat tidak ditimpa
  go(type);
  edit(type);
}
tidyTrash();
addEventListener('hashchange', shortcut);
shortcut();
// Bagian lain digambar sekali saat senggang, hampir tembus pandang di balik halaman, supaya kunjungan pertama ke sana tidak tersendat.
const senggang = window.requestIdleCallback ?? (run => setTimeout(run, 500));
const warm = names => senggang(() => {
  const [name, ...rest] = names, stage = h('div', { className: 'warm', 'aria-hidden': 'true', inert: true });
  stage.append(...pages[name].draw().filter(Boolean), h('img', { alt: '', src: `${petName().toLowerCase()}-${{ task: 'tugas', note: 'catatan', comic: 'komik', password: 'password' }[name]}.svg#gerak` }));
  document.body.append(stage);
  setTimeout(() => { stage.remove(); if (rest.length) warm(rest); }, 250);
});
warm(['task', 'note', 'comic']);
navigator.serviceWorker?.register('sw.js').catch(console.error);
