import { createLock, seal, openVault, openWithKey, parseFile, merge, emptyData, randomPassword, safeUrl, nextChapter, nextDue, REPEATS, split } from './vault.js';

const STORE = 'laci-vault'; // password, terenkripsi
const OPEN = 'laci-open'; // tugas, komik, catatan: tanpa enkripsi supaya terbuka tanpa password
const IDLE = 5 * 60_000;
const CLIP = 30_000;
const DAY = 86_400_000;
const STATUS = ['Dibaca', 'Rencana', 'Jeda', 'Tamat', 'Berhenti'];
const SECTIONS = ['task', 'note', 'comic', 'password']; // urutan menu dan hasil pencarian
const ONCE = 'Tidak berulang';
const LABEL_HINTS = ['Ide', 'Penting', 'Belanja', 'Resep'];

const $ = id => document.getElementById(id);
const dialog = $('dialog'), view = $('view'), search = $('search');

let data = JSON.parse(localStorage.getItem(OPEN)) ?? emptyData();
let vault, lock, gateForm; // vault dan lock hanya terisi saat bagian Password terbuka
let page = history.state?.page ?? 'today', day = 0, lastActive = Date.now(), clipDue = 0, drawnOn;
let queue = Promise.resolve(true), unsaved = false; // unsaved: password terbaru belum tertulis ke penyimpanan
const filter = { comic: '', note: '' };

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
const niceDate = d => new Date(`${d}T00:00`).toLocaleDateString('id', { weekday: 'short', day: 'numeric', month: 'short' });
const boxOf = type => type === 'password' ? vault : data;
const of = type => (boxOf(type)?.items ?? []).filter(i => i.type === type);
const byName = (a, b) => a.title.localeCompare(b.title, 'id');

let toastTimer;
function toast(text, action, run) {
  clearTimeout(toastTimer);
  $('toast').replaceChildren(h('span', null, text), action ? btn(action, () => { $('toast').replaceChildren(); run(); }) : '');
  // Dialog modal menutupi elemen lain, jadi pesan ikut masuk ke dalamnya.
  (dialog.open ? dialog : document.body).append($('toast'));
  toastTimer = setTimeout(() => $('toast').replaceChildren(), 7000);
}

// ---------- simpan ----------
const saveFailed = e => {
  console.error(e);
  toast(e instanceof DOMException ? 'Perubahan belum tersimpan. Penyimpanan perangkat mungkin penuh.' : e.message, 'Coba lagi', save);
  return false;
};
// Selalu gabungkan dengan isi penyimpanan sebelum menulis: sinyal dari tab lain bisa terlewat.
function save() {
  data = merge(data, JSON.parse(localStorage.getItem(OPEN)) ?? emptyData());
  render();
  let failed;
  try { localStorage.setItem(OPEN, JSON.stringify(data)); } catch (e) { failed = e; }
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
  box.items = [...box.items.filter(i => i.id !== next.id), next];
  if (next.label && !data.labels.includes(next.label)) data.labels.push(next.label);
  return save();
}
function remove(item) {
  const box = boxOf(item.type);
  box.items = box.items.filter(i => i.id !== item.id);
  box.deleted[item.id] = Math.max(Date.now(), item.updated);
  save();
  toast(`"${item.title}" dihapus.`, 'Urungkan', () => {
    const { deleted } = boxOf(item.type), at = deleted[item.id];
    delete deleted[item.id];
    put({ ...item, updated: at }); // harus lebih baru dari tanda hapusnya
  });
}

// Tab lain menulis data: gabungkan supaya tidak saling menimpa.
addEventListener('storage', async e => {
  if (e.key === null) return location.reload();
  if (e.key === OPEN) { data = merge(data, JSON.parse(e.newValue) ?? emptyData()); return render(); }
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
  if (dialog.querySelector('form')?.dataset.secret) dialog.close();
  $('toast').replaceChildren(); // tombol Urungkan bisa memegang password
  render();
}
const checkClock = () => {
  if (lock && Date.now() - lastActive > IDLE) lockVault();
  if (drawnOn !== today()) { day = 0; render(); } // lewat tengah malam saat Laci tetap terbuka
};
setInterval(checkClock, 10_000);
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
const FORMS = {
  task: { name: 'tugas', fields: [['title', 'Tugas', { required: true }], ['due', 'Tanggal', { type: 'date' }], ['repeat', 'Ulangi', { options: [ONCE, ...REPEATS] }], ['note', 'Keterangan', { area: 3 }]] },
  comic: { name: 'komik', fields: [
    ['title', 'Judul', { required: true }],
    ['status', 'Status', { options: STATUS }],
    ['chapter', 'Chapter terakhir dibaca', { type: 'number', min: 0, step: 'any', inputMode: 'decimal' }],
    ['total', 'Jumlah chapter, jika sudah tamat', { type: 'number', min: 1, step: 'any', inputMode: 'decimal' }],
    ['url', 'Tautan baca', { inputMode: 'url' }]] },
  password: { name: 'password', fields: [
    ['title', 'Nama layanan', { required: true }],
    ['user', 'Email atau username', { autocapitalize: 'none', spellcheck: false }],
    ['secret', 'Password', { secret: true, required: true }],
    ['url', 'Situs', { inputMode: 'url' }],
    ['note', 'Keterangan', { area: 2 }]] },
  note: { name: 'catatan', fields: [
    ['title', 'Judul', { required: true }],
    ['label', 'Jenis catatan', { hints: true, maxLength: 24, placeholder: 'Pilih atau tulis jenis baru' }],
    ['body', 'Isi', { area: 10 }],
    ['pinned', 'Sematkan di atas', { check: true }]] },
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
  let cursor;

  const pick = date => {
    input.value = date;
    if (input.form) input.form.dirty = true;
    sync();
    show(false);
  };
  const sync = () => {
    face.textContent = input.value ? longDate(input.value) : 'Pilih tanggal';
    toggle.setAttribute('aria-label', `${label}: ${face.textContent}`);
    for (const b of quick) b.setAttribute('aria-pressed', String(b.value === input.value));
  };
  const show = open => {
    const hadFocus = cal.contains(document.activeElement);
    cal.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    if (open) { cursor = new Date(`${input.value || today()}T00:00`); draw(true); cal.scrollIntoView({ block: 'nearest' }); }
    else if (hadFocus) toggle.focus();
  };
  const move = (days, months = 0) => {
    if (months) {
      const last = new Date(cursor.getFullYear(), cursor.getMonth() + months + 1, 0).getDate();
      cursor = new Date(cursor.getFullYear(), cursor.getMonth() + months, Math.min(cursor.getDate(), last));
    } else cursor = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate() + days);
  };
  const draw = focusDay => {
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
    if (focusDay) cal.querySelector('.days [tabindex="0"]').focus();
  };
  cal.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); show(false); } });
  sync();
  return h('div', { className: 'field' }, h('label', { htmlFor: id }, label),
    h('div', { className: 'chips', role: 'group', 'aria-label': 'Pilihan cepat tanggal' }, quick), toggle, cal, input);
}
function field([name, label, opt], value = '') {
  const id = `f-${name}`, { area, options, secret, hints, check, ...rest } = opt;
  const base = { id, name, autocomplete: 'off', ...rest };
  if (check) return h('label', { className: 'check' }, h('input', { id, name, type: 'checkbox', checked: !!value }), label);
  if (area) return h('div', { className: 'field' }, h('label', { htmlFor: id }, label), h('textarea', { ...base, rows: area, value }));
  if (options) return h('div', { className: 'field' }, h('label', { htmlFor: id }, label),
    h('select', base, options.map(o => h('option', { selected: o === value }, o))));
  if (rest.type === 'date') return dateField(base, label, value);
  const input = h('input', { ...base, ...(secret && { type: 'password', autocomplete: 'new-password' }), value, list: hints && 'labels' });
  const extra = hints && h('datalist', { id: 'labels' }, [...new Set([...data.labels, ...LABEL_HINTS])].map(l => h('option', { value: l })));
  const show = secret && btn('Lihat', () => reveal(input.type === 'password'));
  const reveal = on => { input.type = on ? 'text' : 'password'; show.textContent = on ? 'Tutup' : 'Lihat'; };
  return h('div', { className: 'field' }, h('label', { htmlFor: id }, label),
    secret ? h('div', { className: 'join' }, input, show, btn('Buat acak', () => {
      if (input.value && !confirm('Ganti password di kolom ini dengan yang baru?')) return;
      input.value = randomPassword(); input.form.dirty = true; reveal(true);
    })) : input, extra);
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
  document.body.append($('toast'));
  dialog.replaceChildren(form);
  dialog.showModal();
}
function closeDialog() {
  if (dialog.querySelector('form')?.dirty && !confirm('Buang perubahan yang belum disimpan?')) return;
  dialog.close();
}
dialog.addEventListener('cancel', e => { e.preventDefault(); closeDialog(); });
// Event close datang terlambat: jangan kosongkan dialog yang sudah dibuka lagi.
dialog.addEventListener('close', () => {
  if (dialog.open) return;
  document.body.append($('toast'));
  dialog.replaceChildren();
  if (document.activeElement === document.body) focusKey(returnTo); // tombol asalnya sudah digambar ulang
});

function edit(type, item) {
  const { name, fields } = FORMS[type];
  const source = item ?? { type, status: 'Dibaca', label: filter.note };
  openDialog(item ? `Ubah ${name}` : `Tambah ${name}`, fields.map(f => field(f, source[f[0]] ?? '')), 'Simpan', values => {
    values.title = values.title.trim();
    if (!values.title) throw new Error('Isi namanya dulu.');
    if (type === 'note') values.pinned = 'pinned' in values;
    if (type === 'task') {
      if (values.repeat === ONCE) values.repeat = '';
      if (values.repeat) values.due ||= today();
      values.anchor = item?.anchor && item.due === values.due ? item.anchor : values.due;
    }
    if ('label' in values) {
      const label = values.label.trim();
      values.label = data.labels.find(l => l.toLowerCase() === label.toLowerCase()) ?? label;
    }
    for (const k of ['chapter', 'total']) if (k in values) values[k] = values[k] === '' ? null : Number(values[k]);
    if ('url' in values && (values.url = safeUrl(values.url)) === null) throw new Error('Tautan tidak valid. Contoh: contoh.com/halaman');
    put(item ?? { type }, values);
  }, {
    secret: type === 'password',
    extra: item && btn('Hapus', () => { dialog.close(); remove(item); }, { className: 'quiet danger' }),
  });
}

// ---------- baris ----------
function opener(type, i, sub) {
  const b = btn('', () => edit(type, i), { className: 'open', 'data-k': `o${i.id}` });
  b.append(h('span', { className: 'title' }, i.title));
  if (sub) b.append(h('span', { className: 'sub' }, sub));
  return b;
}
const link = i => safeUrl(i.url ?? '') && h('a', { href: safeUrl(i.url), target: '_blank', rel: 'noopener noreferrer', 'aria-label': `Buka ${i.title}` }, 'Buka');

function finish(i, done) {
  if (!done || !i.repeat) return put(i, { done: done ? Date.now() : 0 });
  const due = nextDue(i, today());
  put(i, { due });
  toast(`"${i.title}" selesai. Berikutnya ${niceDate(due)}.`, 'Urungkan', () => put(i));
}

function read(i) {
  const next = nextChapter(i);
  put(i, next);
  toast(`${i.title}: chapter ${next.chapter}${next.status === 'Tamat' ? ', tamat' : ''}.`, 'Urungkan', () => put(i));
}

const rows = {
  task: i => h('li', { className: i.done ? 'row done' : 'row' },
    h('label', { className: 'tick' }, h('input', { type: 'checkbox', checked: !!i.done, 'aria-label': `Selesai: ${i.title}`, 'data-k': `c${i.id}`, onchange: e => finish(i, e.target.checked) })),
    opener('task', i, [i.repeat, i.note].filter(Boolean).join('. ')),
    i.due && (search.value.trim() || i.due !== today(page === 'today' ? day : 0)) && h('span', { className: !i.done && i.due < today() ? 'when late' : 'when' }, i.due === today() ? 'Hari ini' : page === 'today' && !i.done && i.due < today() ? `Terlambat ${(Date.parse(today()) - Date.parse(i.due)) / DAY} hari` : niceDate(i.due))),
  comic: i => h('li', { className: 'row' },
    opener('comic', i, i.chapter ? [`${i.status}, chapter `, h('b', null, String(i.chapter)), i.total ? ` dari ${i.total}` : ''] : i.status),
    i.status !== 'Tamat' && btn('+1', () => read(i), { 'aria-label': `Tambah satu chapter ${i.title}`, 'data-k': `n${i.id}` }),
    link(i)),
  password: i => h('li', { className: 'row' },
    opener('password', i, i.user),
    i.user && btn('Salin user', () => copy(i.user, 'Username'), { className: 'quiet' }),
    btn('Salin password', () => copy(i.secret, 'Password', true)),
    link(i)),
  note: i => {
    const b = opener('note', i, i.body);
    b.classList.add('note');
    b.dataset.tint = tint(i.label);
    if (i.label) b.prepend(h('span', { className: 'tag' }, i.label));
    if (i.pinned) b.append(h('span', { className: 'pin', role: 'img', 'aria-label': 'Disematkan' }, icon('pin')));
    return h('li', null, b);
  },
};
const tint = label => label ? data.labels.indexOf(label) % 8 : 'none';
const list = (type, items) => h('ul', { className: type === 'note' ? 'notes' : 'list' }, items.map(rows[type]));
const group = (title, type, items) => items.length ? h('section', null, h('h2', null, title), list(type, items)) : null;
const empty = text => h('p', { className: 'empty' }, text);
const head = (title, type) => h('header', null, h('h1', null, title), type && h('button', { type: 'button', className: 'main add', 'data-k': 'add', onclick: () => edit(type) }, icon('plus'), h('span', null, `Tambah ${FORMS[type].name}`)));
const chips = (type, names) => h('div', { className: 'chips', role: 'group', 'aria-label': 'Saring' }, ['', ...names].map(n =>
  btn(n || 'Semua', () => { filter[type] = n; render(); }, { 'aria-pressed': String(filter[type] === n), 'data-k': `f${n}`, 'data-tint': type === 'note' && n ? tint(n) : null })));

function quickAdd(due) {
  const input = h('input', { name: 'title', placeholder: due ? `Tambah tugas untuk ${due === today() ? 'hari ini' : niceDate(due)}` : 'Tugas baru tanpa tanggal', 'aria-label': 'Tugas baru', autocomplete: 'off', 'data-k': 'quick' });
  return h('form', { className: 'join', onsubmit: e => {
    e.preventDefault();
    const title = input.value.trim();
    if (title) { input.value = ''; put({ type: 'task' }, { title, due }); }
  } }, input, h('button', null, 'Tambah'));
}

// ---------- halaman ----------
const byDue = (a, b) => (a.due || '9').localeCompare(b.due || '9') || a.updated - b.updated;
const recent = (a, b) => b.updated - a.updated;
const pages = {
  today: { name: 'Hari ini', icon: 'today', draw() {
    const now = today(), shown = today(day), tasks = of('task').filter(t => t.due);
    const on = date => t => t.due === date || (date === now && !t.done && t.due < now); // yang terlambat ikut hari ini
    const due = tasks.filter(on(shown)).sort((a, b) => !!a.done - !!b.done || byDue(a, b));
    const stale = data.items.length && Date.now() - data.lastBackup > 14 * DAY;
    return [
      head(new Date(`${shown}T00:00`).toLocaleDateString('id', { weekday: 'long', day: 'numeric', month: 'long' })),
      h('div', { className: 'week', role: 'group', 'aria-label': 'Tujuh hari ke depan' }, Array.from({ length: 7 }, (_, n) => {
        const date = today(n), count = tasks.filter(t => !t.done).filter(on(date)).length;
        return h('button', { type: 'button', 'aria-pressed': String(n === day), 'aria-label': `${longDate(date)}, ${count} tugas`, 'data-k': `d${n}`, onclick: () => { day = n; render(); } },
          h('span', null, new Date(`${date}T00:00`).toLocaleDateString('id', { weekday: 'short' })), h('b', null, String(Number(date.slice(8)))),
          h('span', { className: count ? 'count' : '' }, count ? String(count) : ''));
      })),
      quickAdd(shown),
      due.length ? list('task', due) : empty(day ? 'Belum ada tugas di tanggal ini.' : 'Tidak ada tugas untuk hari ini.'),
      group('Lanjut baca', 'comic', of('comic').filter(c => c.status === 'Dibaca').sort(recent).slice(0, 5)),
      stale && h('p', { className: 'notice' }, data.lastBackup ? 'Backup terakhir sudah lebih dari 14 hari.' : 'Data ini hanya ada di perangkat ini.', btn('Simpan backup', backup)),
    ];
  } },
  task: { name: 'Tugas', icon: 'task', draw() {
    const now = today(), all = of('task').sort(byDue), open = all.filter(t => !t.done);
    const done = all.filter(t => t.done).sort((a, b) => b.done - a.done);
    return [
      head('Tugas', 'task'), quickAdd(''),
      !open.length && empty('Semua tugas sudah beres.'),
      group('Terlambat', 'task', open.filter(t => t.due && t.due < now)),
      group('Hari ini', 'task', open.filter(t => t.due === now)),
      group('Nanti', 'task', open.filter(t => t.due > now)),
      group('Tanpa tanggal', 'task', open.filter(t => !t.due)),
      done.length ? h('details', { open: doneOpen, ontoggle: e => { doneOpen = e.target.open; } }, h('summary', null, `Selesai (${done.length})`), list('task', done)) : null,
    ];
  } },
  comic: { name: 'Komik', icon: 'comic', draw() {
    const all = of('comic').sort(byName), shown = all.filter(c => !filter.comic || c.status === filter.comic);
    return [head('Komik', 'comic'), all.length ? chips('comic', STATUS) : null,
      shown.length ? list('comic', shown) : empty(all.length ? `Belum ada komik berstatus ${filter.comic}.` : 'Tambahkan komik yang sedang dibaca. Tombol +1 mencatat chapter berikutnya.')];
  } },
  password: { name: 'Password', icon: 'password', draw() {
    const all = of('password').sort(byName);
    if (!lock) return [head('Password'), gateForm ??= gate(localStorage.getItem(STORE) ? 'unlock' : 'create')];
    return [head('Password', 'password'), all.length ? list('password', all) : empty('Tambahkan akun pertama. Password acak bisa dibuat langsung di formulirnya.')];
  } },
  note: { name: 'Catatan', icon: 'note', draw() {
    const all = of('note').sort((a, b) => !!b.pinned - !!a.pinned || recent(a, b)), used = data.labels.filter(l => all.some(n => n.label === l));
    if (!used.includes(filter.note)) filter.note = '';
    const shown = all.filter(n => !filter.note || n.label === filter.note);
    return [head('Catatan', 'note'), used.length ? chips('note', used) : null,
      shown.length ? list('note', shown) : empty('Tulis catatan pertama. Beri jenis, misalnya Ide atau Resep, supaya warnanya berbeda.')];
  } },
  settings: { name: 'Pengaturan', draw: () => [
    head('Pengaturan'),
    h('section', { className: 'setting' }, h('h2', null, 'Backup'),
      h('p', null, 'File backup berisi semua bagian dan terenkripsi dengan master password. Pakai juga untuk memindahkan data antara HP dan PC.'),
      h('p', null, data.lastBackup ? `Terakhir: ${new Date(data.lastBackup).toLocaleString('id', { dateStyle: 'long', timeStyle: 'short' })}` : 'Belum pernah disimpan.'),
      btn('Simpan backup', backup, { className: 'main' }), btn('Gabungkan backup', importBackup)),
    h('section', { className: 'setting' }, h('h2', null, 'Master password'),
      h('p', null, 'Hanya bagian Password yang dikunci dan dienkripsi. Bagian itu terkunci sendiri setelah 5 menit tanpa aktivitas. Master password yang lupa tidak bisa dipulihkan.'),
      lock ? btn('Ganti master password', changePassword) : btn('Buka bagian Password', () => go('password'))),
  ] },
};
let doneOpen = false;

function results(q) {
  const hit = i => [i.title, i.user, i.note, i.body, i.label, i.url].some(t => t?.toLowerCase().includes(q));
  const found = SECTIONS.map(t => group(pages[t].name, t, of(t).filter(hit).sort(byName)));
  return [head('Hasil pencarian'), !lock && localStorage.getItem(STORE) && h('p', { className: 'hint' }, 'Bagian Password terkunci, jadi isinya tidak ikut dicari.'), ...(found.some(Boolean) ? found : [empty('Tidak ada yang cocok. Coba kata lain.')])];
}
const focusKey = key => [...view.querySelectorAll('[data-k]')].find(e => e.dataset.k === key)?.focus();
function render() {
  drawnOn = today();
  $('lock').hidden = !lock;
  const key = view.contains(document.activeElement) && document.activeElement.dataset.k;
  const typed = view.querySelector('[data-k=quick]')?.value;
  const q = search.value.trim().toLowerCase();
  view.replaceChildren(...(q ? results(q) : pages[page].draw()).filter(Boolean));
  const quick = view.querySelector('[data-k=quick]');
  if (quick && typed) quick.value = typed;
  if (key) focusKey(key);
  for (const b of document.querySelectorAll('[data-page]')) {
    if (!q && b.dataset.page === page) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  }
}
function show(name) { page = name; day = 0; search.value = ''; render(); scrollTo(0, 0); }
function go(name) {
  if (name !== page) history.pushState({ page: name }, '');
  show(name);
}
// Tombol Kembali di HP: tutup formulir dulu, lalu ke bagian sebelumnya, bukan keluar dari Laci.
addEventListener('popstate', e => {
  if (dialog.open) { history.pushState({ page }, ''); return closeDialog(); }
  show(e.state?.page ?? 'today');
});

// ---------- backup dan master password ----------
function needLock() {
  if (lock) return false;
  go('password');
  toast('Buka bagian Password dulu. Backup dikunci dengan master password.');
  return true;
}
async function backup() {
  if (needLock()) return;
  if (!await save()) return;
  const lastBackup = Date.now();
  const url = URL.createObjectURL(new Blob([await seal(merge({ ...data, lastBackup }, vault), lock)], { type: 'application/json' }));
  h('a', { href: url, download: `laci-backup-${today()}.json` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  data.lastBackup = lastBackup;
  save();
  toast('Backup dibuat. Simpan filenya di luar perangkat ini.');
}
const secretField = (name, label, props) => h('div', { className: 'field' }, h('label', { htmlFor: `f-${name}` }, label),
  h('input', { id: `f-${name}`, name, type: 'password', required: true, autocomplete: 'current-password', ...props }));
const fileField = () => h('div', { className: 'field' }, h('label', { htmlFor: 'f-file' }, 'File backup'), h('input', { id: 'f-file', name: 'file', type: 'file', required: true, accept: '.json,application/json' }));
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
    lock ??= opened.lock; // belum ada brankas: pakai master password dari backup
    absorb(opened.data);
    if (!await save()) throw new Error('Data sudah digabung tetapi belum tersimpan.');
    toast('Backup digabungkan.');
  });
}
function changePassword() {
  openDialog('Ganti master password', [secretField('old', 'Master password sekarang'), ...newFields()], 'Ganti', async v => {
    checkNew(v);
    await queue;
    const opened = await openVault(localStorage.getItem(STORE), v.old);
    const next = await createLock(v.fresh);
    await queue;
    if (!lock) throw new Error('Bagian Password sudah terkunci. Buka lagi, lalu ulangi.');
    absorb(opened.data);
    localStorage.setItem(STORE, await seal(vault, next));
    lock = next;
    toast('Master password diganti. Backup lama tetap memakai yang lama.', 'Simpan backup baru', backup);
  }, { secret: true });
}

// ---------- gerbang bagian Password ----------
function gate(mode) {
  if (!globalThis.crypto?.subtle) return h('p', { className: 'error' }, 'Bagian Password hanya bisa dibuka lewat HTTPS atau localhost.');
  const kinds = {
    unlock: [[secretField('old', 'Master password', { 'data-k': 'old' })], 'Buka', v => openVault(localStorage.getItem(STORE), v.old)],
    create: [[
      h('p', null, 'Buat satu master password untuk mengunci bagian ini. Bagian lain tetap terbuka.'), ...newFields(),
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
      lastActive = Date.now();
      gateForm = null;
      save();
    } catch (err) { error.textContent = err.message; submit.disabled = false; form.querySelector('input').focus(); }
  } }, body, error, submit, mode === 'create' && btn('Sudah punya backup', importBackup, { className: 'quiet' }));
  return form;
}

for (const key of ['today', ...SECTIONS]) document.querySelector('nav').append(h('button', { type: 'button', 'data-page': key, onclick: () => go(key) }, icon(pages[key].icon), h('span', null, pages[key].name)));
$('settings').dataset.page = 'settings';
$('settings').onclick = () => go('settings');
$('lock').onclick = lockVault;
search.oninput = render;

navigator.storage?.persist?.(); // minta browser tidak membuang data saat penyimpanan penuh
render();
navigator.serviceWorker?.register('sw.js').catch(console.error);
