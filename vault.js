// Enkripsi, penggabungan, dan pembuat password. Tidak menyentuh DOM supaya bisa diuji di Node.
export const ITERATIONS = 600000; // angka OWASP untuk PBKDF2-HMAC-SHA256
const LIMIT = 10_000_000;

// Sepotong demi sepotong, karena backup berisi foto bisa puluhan MB.
function toB64(bytes) {
  let text = '';
  for (let n = 0; n < bytes.length; n += 32768) text += String.fromCharCode(...bytes.subarray(n, n + 32768));
  return btoa(text);
}
const fromB64 = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));

export const emptyData = () => ({ items: [], deleted: {}, labels: [], lastBackup: 0 });

async function deriveKey(password, salt, iterations) {
  const raw = await crypto.subtle.importKey('raw', new TextEncoder().encode(password.normalize('NFKC')), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, raw, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export async function createLock(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return { salt: toB64(salt), iterations: ITERATIONS, key: await deriveKey(password, salt, ITERATIONS) };
}

export async function seal(data, lock) {
  const iv = crypto.getRandomValues(new Uint8Array(12)); // wajib baru di setiap penyimpanan
  const plain = new TextEncoder().encode(JSON.stringify(data));
  const box = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, lock.key, plain);
  return JSON.stringify({ app: 'laci', v: 1, iterations: lock.iterations, salt: lock.salt, iv: toB64(iv), box: toB64(new Uint8Array(box)) });
}

export function parseFile(text) {
  let file;
  try { file = JSON.parse(text); } catch { /* ditangani di bawah */ }
  const ok = file?.app === 'laci' && file.v === 1
    && ['salt', 'iv', 'box'].every(k => typeof file[k] === 'string')
    && Number.isInteger(file.iterations) && file.iterations >= ITERATIONS && file.iterations <= LIMIT;
  if (!ok) throw new Error('File ini bukan backup Laci.');
  return file;
}

export async function openWithKey(text, key) {
  const file = parseFile(text);
  let plain;
  try {
    plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(file.iv) }, key, fromB64(file.box));
  } catch { throw new Error('Master password salah, atau file rusak.'); }
  return JSON.parse(new TextDecoder().decode(plain));
}

export async function openVault(text, password) {
  const { salt, iterations } = parseFile(text);
  const key = await deriveKey(password, fromB64(salt), iterations);
  return { data: await openWithKey(text, key), lock: { salt, iterations, key } };
}

// Versi terbaru menang per item. Catatan hapus ikut digabung supaya item yang dihapus tidak muncul lagi.
export function merge(a, b) {
  const deleted = { ...a.deleted };
  for (const [id, time] of Object.entries(b.deleted)) deleted[id] = Math.max(time, deleted[id] ?? 0);
  const items = new Map(a.items.map(i => [i.id, i]));
  for (const i of b.items) if (!items.has(i.id) || i.updated > items.get(i.id).updated) items.set(i.id, i);
  return {
    items: [...items.values()].filter(i => !(deleted[i.id] >= i.updated)),
    deleted,
    labels: [...new Set([...a.labels, ...b.labels])],
    lastBackup: Math.max(a.lastBackup, b.lastBackup),
  };
}

// Dua data berisi sama jika semua item dan hapusannya bertanda waktu sama, apa pun urutannya.
export const same = (a, b) => {
  const print = d => JSON.stringify([d.items.map(i => `${i.id} ${i.updated}`).sort(), Object.entries(d.deleted).map(String).sort(), [...d.labels].sort(), d.lastBackup]);
  return print(a) === print(b);
};

// Kunci sinkron: acak, bukan dari kata sandi, supaya tugas dan catatan tersinkron juga saat bagian Password terkunci.
export const newSyncKey = () => toB64(crypto.getRandomValues(new Uint8Array(32)));
export const syncLock = async raw => ({ salt: '', iterations: ITERATIONS, key: await crypto.subtle.importKey('raw', fromB64(raw), 'AES-GCM', false, ['encrypt', 'decrypt']) });

const CHARS = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789!@#$%&*-_=+?';
const KINDS = [/[a-z]/, /[A-Z]/, /\d/, /[^a-zA-Z0-9]/];
export function randomPassword(length = 20) {
  const max = 256 - (256 % CHARS.length); // buang sisa supaya semua huruf berpeluang sama
  for (;;) {
    let out = '';
    while (out.length < length) {
      const [n] = crypto.getRandomValues(new Uint8Array(1));
      if (n < max) out += CHARS[n % CHARS.length];
    }
    if (KINDS.every(k => k.test(out))) return out;
  }
}

export function safeUrl(text) {
  const value = text.trim();
  if (!value) return '';
  try {
    const url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(value) ? value : `https://${value}`);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : null;
  } catch { return null; }
}

// Chrome di Android sering menaruh tautan di "text", bukan "url". Chapter diambil dari judul halaman jika tertulis.
export function fromShare({ title = '', text = '', url = '' }) {
  const link = safeUrl(url) || safeUrl(text.match(/https?:\/\/\S+/i)?.[0] ?? '') || '';
  const name = (title.trim() || text.replace(/https?:\/\/\S+/gi, '').trim()).replace(/\s+/g, ' ').slice(0, 200);
  const [, before, chapter] = name.match(/^(.+?)[\s,:|–-]+(?:chapter|chap|ch|bab)\.?\s*(\d+(?:\.\d+)?)/i) ?? [];
  return { title: before ?? name, url: link, ...(chapter && { chapter: Number(chapter) }) };
}

export function nextChapter(comic) {
  if (comic.total && comic.chapter >= comic.total) return { chapter: comic.chapter, status: 'Tamat' };
  const chapter = Math.floor(comic.chapter || 0) + 1;
  return { chapter, status: comic.total && chapter >= comic.total ? 'Tamat' : 'Dibaca' };
}

// Dihitung dari tanggal awal supaya tugas tanggal 31 kembali ke 31 setelah bulan yang pendek.
const REPEAT_DAYS = { Harian: 1, Mingguan: 7 }, REPEAT_MONTHS = { Bulanan: 1, Tahunan: 12 };
export const REPEATS = [...Object.keys(REPEAT_DAYS), ...Object.keys(REPEAT_MONTHS)];
export function nextDue({ due, repeat, anchor = due }, today) {
  const after = due > today ? due : today;
  const [y, m, d] = anchor.split('-').map(Number);
  for (let n = 1; ; n++) {
    const months = m - 1 + n * (REPEAT_MONTHS[repeat] ?? 0);
    const lastDay = new Date(Date.UTC(y, months + 1, 0)).getUTCDate();
    const day = REPEAT_DAYS[repeat] ? d + n * REPEAT_DAYS[repeat] : Math.min(d, lastDay);
    const next = new Date(Date.UTC(y, months, day)).toISOString().slice(0, 10);
    if (next > after) return next;
  }
}

// Tanggal di dalam tugas yang diketik: "besok ulangan mtk jam 7", "Konser 14 feb", "Gym tiap senin kamis".
const DAYS = ['minggu', 'senin', 'selasa', 'rabu', 'kamis', 'jumat', 'sabtu'];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'mei', 'jun', 'jul', 'agu', 'sep', 'okt', 'nov', 'des'];
const DAY_NAME = "(?:minggu|senin|selasa|rabu|kamis|jum'?at|sabtu)";
const MONTH_NAME = 'jan(?:uari)?|feb(?:ruari)?|mar(?:et)?|apr(?:il)?|mei|juni?|juli?|agu(?:stus)?|sept?(?:ember)?|okt(?:ober)?|nov(?:ember)?|des(?:ember)?';
const EVERY = '(?<every>(?:se)?tiap )?';
const WHEN = new RegExp("(?<![\\p{L}\\d'-])(?:pada )?(?:" + [
  '(?<word>hari ini|besok lusa|besok|bsk|lusa|minggu depan)',
  '(?<count>\\d{1,3}) (?<step>hari|minggu) lagi',
  '(?:hari )?(?<this>' + DAY_NAME.replace('minggu|', '') + ') ini',
  'hari (?<sunday>minggu) ini',
  '(?<end>akhir bulan)(?: (?<far>depan)| ini)?|(?<far2>bulan depan)',
  // "12/1" di ujung kalimat. Pecahan dan nilai seperti 1/2, 3/4, 8/10 bukan tanggal.
  '(?:(?:tanggal|tgl) |(?:(?<=^)|(?=\\S+$))(?!(?:1/[234]|2/3|3/4|24/7|\\d/10|10/10)(?![\\d/])))(?<date3>\\d{1,2})/(?<month3>0?[1-9]|1[0-2])(?:/(?<year3>\\d{4}))?(?!/)',
  EVERY + 'mal[ae]m (?<eve>' + DAY_NAME + ')',
  EVERY.replace('every', 'every2') + '(?:(?:bulan )?(?:tanggal|tgl) )(?<date>\\d{1,2})(?: (?<month>' + MONTH_NAME + ')(?: (?<year>\\d{4}))?)?',
  EVERY.replace('every', 'every3') + '(?<date2>\\d{1,2}) (?<month2>' + MONTH_NAME + ')(?: (?<year2>\\d{4}))?',
  // "2 minggu", "akhir minggu", dan "senin sampai jumat" bukan satu hari tertentu.
  '(?<!(?:\\d|akhir|awal|satu|per|sampai|hingga) )' + EVERY.replace('every', 'every4') + '(?:hari )?(?<days>' + DAY_NAME + '(?:(?:, ?| dan | )' + DAY_NAME + ')*)(?: depan)?(?! ?(?:-|–|sampai|hingga|s/d))(?! (?:ini|lalu|kemarin))',
  '(?:se)?tiap (?<unit>hari|bulan|tahun)',
].join('|') + ")(?![\\p{L}\\d-])", 'giu');
export function quickDate(text, today, base = today) {
  const clean = text.trim().replace(/\s+/g, ' '), none = { title: clean, due: base };
  // Yang di ujung paling mungkin memang tanggalnya, lalu yang di depan, baru yang di tengah.
  const all = [...clean.matchAll(WHEN)], found = all.find(m => m.index + m[0].length === clean.length) ?? all[0];
  if (!found) return none;
  const g = found.groups, every = g.every ?? g.every2 ?? g.every3 ?? g.every4, date = Number(g.date ?? g.date2 ?? g.date3), month = g.month ?? g.month2 ?? (g.month3 && MONTHS[g.month3 - 1]), year = Number(g.year ?? g.year2 ?? g.year3);
  const before = clean.slice(0, found.index).replace(/[\s,]+$/, ''), after = clean.slice(found.index + found[0].length).replace(/^[\s,]+/, '');
  if (!before && !after) return none;
  // "kumpul sebelum jumat" tetap ditulis utuh, supaya judulnya tidak terpotong di kata penghubung.
  const title = (g.end && before) || /(?:^|\s)(?:untuk|buat|sebelum|sampai|dari|sejak|di|ke)$/i.test(before) ? clean : [before, g.eve && 'malam', after].filter(Boolean).join(' ');
  const [y, m, d] = today.split('-').map(Number), at = n => new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
  if (g.unit) return { title, due: base, repeat: { hari: 'Harian', bulan: 'Bulanan', tahun: 'Tahunan' }[g.unit.toLowerCase()] };
  if (g.word) return { title, due: at({ 'hari ini': 0, besok: 1, bsk: 1, lusa: 2, 'besok lusa': 2, 'minggu depan': 7 }[g.word.toLowerCase()]) };
  if (g.count) return { title, due: at(Number(g.count) * (g.step.toLowerCase() === 'hari' ? 1 : 7)) };
  if (g.end || g.far2) {
    const months = m - 1 + (g.far || g.far2 ? 1 : 0), last = new Date(Date.UTC(y, months + 1, 0)).getUTCDate();
    return { title, due: new Date(Date.UTC(y, months, g.end ? last : Math.min(d, last))).toISOString().slice(0, 10) };
  }
  const names = g.eve ?? g.days ?? g.this ?? g.sunday;
  if (names) {
    const now = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    // Malam Minggu adalah malam sebelum hari Minggu.
    const dates = [...new Set(names.toLowerCase().replaceAll("'", '').match(/[a-z]{4,}/g))].map(n => at((DAYS.indexOf(n) - (g.eve ? 1 : 0) - now + 14) % 7 || (every || g.eve || g.this || g.sunday ? 0 : 7))).sort();
    return { title, due: dates[0], ...(dates.length > 1 && { also: dates.slice(1) }), ...(every && { repeat: 'Mingguan' }) };
  }
  if (date < 1 || date > 31) return none;
  const on = (year, month) => { const t = new Date(Date.UTC(year, month, date)); return t.getUTCDate() === date ? t.toISOString().slice(0, 10) : ''; }; // bulan yang tidak punya tanggal itu dilewati
  const wanted = month && MONTHS.indexOf(month.toLowerCase().slice(0, 3));
  let due = '';
  if (year) due = on(year, wanted);
  else for (let n = 0; n < 9 && !(due >= today); n++) due = month ? on(y + n, wanted) : on(y, m - 1 + n); // 9: jarak terjauh antara dua 29 Februari
  return due >= today ? { title, due, ...(every && { repeat: month ? 'Tahunan' : 'Bulanan' }) } : none;
}

// Jam di dalam tugas: "rapat jam 3 sore", "jam 07.30", "jam setengah 8 malam". Yang meragukan dibiarkan sebagai tulisan.
const PART = 'subuh|pagi|siang|sore|mal[ae]m|mlm';
const CLOCK = new RegExp("(?<![\\p{L}\\d'-]|(?<!(?:tgl|tanggal) |[\\d/-])\\d{1,2} )(?:(?:nanti |(?<=(?:besok|bsk|lusa|" + DAY_NAME + ") ))(?<early>" + PART + ') |(?<now>' + PART + ') ini )?(?:jam|jm|pukul|pkl\\.?) (?<half>setengah )?(?<hour>\\d{1,2})(?:[.:](?<min>[0-5]\\d))?'
  + '(?: (?<late>' + PART + ')(?! ' + DAY_NAME + '))?(?: ini| nanti)?(?![\\p{L}\\d-]|[.:]\\d)(?! ?(?:-|–|sampai|hingga|s/d|menit|kali|orang|buah))', 'iu');
function clock(hour, part, written) {
  if (hour > 23) return null;
  if (hour > 12 || !hour || !part) return !part && hour && hour < 6 && !written.startsWith('0') ? hour + 12 : hour; // "jam 3" hampir selalu sore
  const [from, to] = { subuh: [2, 5], pagi: [1, 11], siang: [10, 15], sore: [14, 18] }[part.toLowerCase()] ?? [18, 23]; // malam, malem, mlm
  return [hour, hour + 12].find(h => h >= from && h <= to) ?? null; // "jam 2 malam" bisa berarti dua tanggal, jadi tidak ditebak
}
export function quickTask(text, today, base = today) {
  const clean = text.trim().replace(/\s+/g, ' '), found = clean.match(CLOCK), plain = quickDate(text, today, base);
  if (!found) return plain;
  const { half, hour, min = half ? '30' : '00', early, now, late } = found.groups, said = late ?? now ?? early, n = half ? Number(hour) - 1 || 12 : Number(hour);
  const at = (!said && clock(n, clean.match(new RegExp(`(?<!\\p{L})(?:${PART})(?!\\p{L})`, 'iu'))?.[0], hour)) || clock(n, said, hour);
  if (at === null || (half && (found.groups.min || n > 12))) return plain;
  const before = clean.slice(0, found.index).replace(/[\s,]+$/, ''), after = clean.slice(found.index + found[0].length).replace(/^[\s,]+/, '');
  const rest = /(?:^|\s)(?:untuk|buat|sebelum|sampai|dari|sejak|(?:se)?tiap)$/i.test(before) ? clean : [before, after].filter(Boolean).join(' ');
  if (!rest || quickDate(`x ${rest}`, today, base).title === 'x') return plain; // hanya berisi waktu, jadi tidak ada judulnya
  return { ...quickDate(rest, today, base), time: `${String(at).padStart(2, '0')}:${min}` };
}

// Password bocor: hanya lima huruf pertama sidik SHA-1 yang dikirim, pencocokannya di perangkat ini.
export async function leakCount(secret) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-1', new TextEncoder().encode(secret)));
  const print = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  const r = await fetch(`https://api.pwnedpasswords.com/range/${print.slice(0, 5)}`, { headers: { 'Add-Padding': 'true' }, referrerPolicy: 'no-referrer', credentials: 'omit', signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`Layanan menjawab ${r.status}`);
  return Number((await r.text()).split(/\r?\n/).find(l => l.startsWith(`${print.slice(5)}:`))?.split(':')[1] ?? 0); // baris pengisi berjumlah 0
}

// Item di tempat sampah tetap ikut tersinkron, lalu dihapus sungguhan setelah 30 hari.
// Tanda hapusnya memakai waktu item itu sendiri, jadi perangkat lain yang mengembalikannya belakangan tetap menang.
export function purge(box, now, keep = 30 * 86_400_000) {
  const old = box.items.filter(i => i.trashed && now - i.trashed >= keep);
  for (const i of old) box.deleted[i.id] = i.updated;
  if (old.length) box.items = box.items.filter(i => !old.includes(i));
  return old.length > 0;
}

// Isi kalender. Tanggal di atas 28 memakai hari terakhir di bulan yang lebih pendek, sama seperti nextDue.
const FREQ = { Harian: 'DAILY', Mingguan: 'WEEKLY', Bulanan: 'MONTHLY', Tahunan: 'YEARLY' };
function event({ due, repeat, anchor }, time) {
  const at = plus => new Date(Date.parse(`${due}T${time}Z`) + plus * 60_000).toISOString().replace(/[-:]|\.\d+Z/g, ''); // tanpa Z: jam setempat
  const [, month, day] = (anchor || due).split('-').map(Number);
  const short = day > 28 && ['Bulanan', 'Tahunan'].includes(repeat);
  const rule = FREQ[repeat] && `RRULE:FREQ=${FREQ[repeat]}${short ? `${repeat === 'Tahunan' ? `;BYMONTH=${month}` : ''};BYMONTHDAY=${[28, 29, 30, 31].filter(d => d <= day)};BYSETPOS=-1` : ''}`;
  return { start: at(0), end: at(15), rule };
}
export function calendarLink(task, time) {
  const { start, end, rule } = event(task, time);
  return `https://calendar.google.com/calendar/render?${new URLSearchParams({ action: 'TEMPLATE', text: task.title, dates: `${start}/${end}`, ...(task.note && { details: task.note }), ...(rule && { recur: rule }) })}`;
}
export function calendarFile(task, time) {
  const { start, end, rule } = event(task, time), text = t => t.replace(/[\\;,]/g, '\\$&').replace(/\r?\n/g, '\\n');
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Laci//ID', 'BEGIN:VEVENT', `UID:${task.id}@laci`, `DTSTAMP:${new Date().toISOString().replace(/[-:]|\.\d+/g, '')}`,
    `DTSTART:${start}`, `DTEND:${end}`, rule, `SUMMARY:${text(task.title)}`, task.note && `DESCRIPTION:${text(task.note)}`,
    'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${text(task.title)}`, 'TRIGGER:PT0S', 'END:VALARM', 'END:VEVENT', 'END:VCALENDAR', '']
    .filter(l => l != null && l !== false).map(l => l.replace(/.{60}(?=.)/gu, '$&\r\n ')).join('\r\n');
}

// File password dari browser: baris pertama berisi nama kolom, isi bertanda kutip boleh memuat koma dan baris baru.
const COLUMNS = { title: ['name', 'title'], url: ['url', 'login_uri'], user: ['username', 'login_username'], secret: ['password', 'login_password'], note: ['note', 'notes'] };
export function fromCsv(text) {
  const clean = text.replace(/^\uFEFF/, ''), table = [[]];
  let read = 0;
  for (const [all, raw, end] of clean.matchAll(/("(?:[^"]|"")*"|(?!")[^,\r\n]*)(,|\r?\n|$)/gy)) {
    read += all.length;
    table.at(-1).push(raw.startsWith('"') ? raw.slice(1, -1).replaceAll('""', '"') : raw);
    if (end !== ',') table.push([]);
  }
  const names = table.shift().map(n => n.trim().toLowerCase());
  const at = Object.fromEntries(Object.entries(COLUMNS).map(([key, known]) => [key, names.findIndex(n => known.includes(n))]));
  if (read < clean.length || at.secret < 0 || (at.title < 0 && at.url < 0)) throw new Error('File ini bukan ekspor password dari browser.');
  return table.map(row => {
    const get = key => row[at[key]] ?? '', url = safeUrl(get('url')) ?? '';
    return { title: get('title').trim() || (url && new URL(url).hostname) || get('user') || 'Tanpa nama', user: get('user'), secret: get('secret'), url, note: get('note') };
  }).filter(i => i.secret);
}

// Daftar centang disimpan sebagai teks biasa, jadi tetap terbaca di kartu, pencarian, dan backup.
const BOX = /^[☐☑] ?/;
const eachLine = (body, change) => body.split('\n').map(l => l.trim() ? change(l) : l).join('\n');
export const isList = body => !!body?.trim() && body.split('\n').every(l => !l.trim() || BOX.test(l));
export const hasBox = body => body.split('\n').some(l => BOX.test(l));
export const toList = body => eachLine(body, l => BOX.test(l) ? l : `☐ ${l.trim()}`);
export const clearList = body => eachLine(body, l => l.replace(/^☑/, '☐'));
export const tickLine = (body, n) => body.split('\n').map((l, i) => i === n ? l.replace(/^[☐☑]/, c => c === '☐' ? '☑' : '☐') : l).join('\n');

// Isi backup, atau brankas versi lama yang memuat semuanya: [bagian terbuka, bagian Password].
export function split(full) {
  const secret = i => i.type === 'password';
  return [{ ...full, items: full.items.filter(i => !secret(i)) }, { ...full, items: full.items.filter(secret) }];
}
