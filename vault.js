// Enkripsi, penggabungan, dan pembuat password. Tidak menyentuh DOM supaya bisa diuji di Node.
export const ITERATIONS = 600000; // angka OWASP untuk PBKDF2-HMAC-SHA256
const LIMIT = 10_000_000;

const toB64 = bytes => btoa(Array.from(bytes, b => String.fromCharCode(b)).join(''));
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

// Isi backup, atau brankas versi lama yang memuat semuanya: [bagian terbuka, bagian Password].
export function split(full) {
  const secret = i => i.type === 'password';
  return [{ ...full, items: full.items.filter(i => !secret(i)) }, { ...full, items: full.items.filter(secret) }];
}
