// Bicara dengan Supabase. Isi yang lewat sini sudah terenkripsi, kecuali tautan dan foto di describe().
// Kedua nilai ini memang boleh terlihat umum: yang menjaga data adalah login dan aturan di supabase/laci.sql.
const URL_ = 'https://zhdsqboauisqwmptmtsz.supabase.co', KEY = 'sb_publishable_D2VXwLZ_HrvAh2P1vtczkw_63Ld4N9g';
export const available = !!URL_;

async function call(path, { token, wait = 15_000, ...options }, body) {
  const r = await fetch(`${URL_}${path}`, {
    ...options, body: body && JSON.stringify(body), cache: 'no-store', signal: AbortSignal.timeout(wait),
    headers: { apikey: KEY, 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }), ...options.headers },
  });
  if (!r.ok) throw Object.assign(new Error(`Server menolak permintaan (${r.status}).`), { status: r.status });
  const text = await r.text(); // create dan logout tidak mengembalikan isi
  return text ? JSON.parse(text) : null;
}
const session = r => ({ access: r.access_token, refresh: r.refresh_token, expires: Date.now() + r.expires_in * 1000 });
export async function login(email, password) {
  try { return session(await call('/auth/v1/token?grant_type=password', { method: 'POST' }, { email, password })); }
  catch (e) { throw e.status === 400 ? new Error('Email atau kata sandi akun salah.') : e; }
}
export const refresh = async token => session(await call('/auth/v1/token?grant_type=refresh_token', { method: 'POST' }, { refresh_token: token }));
export const logout = token => call('/auth/v1/logout?scope=local', { method: 'POST', token });

const ROW = '/rest/v1/laci';
export const version = async token => (await call(`${ROW}?select=version`, { token }))[0]?.version;
export const row = async token => (await call(`${ROW}?select=version,open,vault,keys`, { token }))[0];
export const create = (token, values) => call(ROW, { method: 'POST', token, headers: { prefer: 'return=minimal' } }, values);
// Foto catatan, satu baris per foto (supabase/foto.sql). Null jika tabelnya belum dibuat.
// shortcut: server memberi paling banyak 1000 nomor sekali minta. Ambil per halaman jika fotonya sebanyak itu.
const PHOTO = '/rest/v1/laci_foto';
export async function photoIds(token) {
  try { return (await call(`${PHOTO}?select=id`, { token })).map(r => r.id); }
  catch (e) { if (e.status === 404) return null; throw e; }
}
export const photo = async (token, id) => (await call(`${PHOTO}?select=box&id=eq.${encodeURIComponent(id)}`, { token }))[0]?.box;
export const addPhoto = (token, id, box) => call(PHOTO, { method: 'POST', token, headers: { prefer: 'return=minimal,resolution=ignore-duplicates' } }, { id, box });
export const dropPhotos = (token, ids) => call(`${PHOTO}?id=in.(${ids.map(encodeURIComponent).join()})`, { method: 'DELETE', token });
// Mengisi formulir komik dari { url } atau { image }. Hanya ini yang dikirim tanpa enkripsi (supabase/functions/baca-judul).
export const describe = (token, what) => call('/functions/v1/baca-judul', { method: 'POST', token, wait: 30_000 }, what);
// Hanya berhasil jika tidak ada perangkat lain yang lebih dulu menulis.
export const update = async (token, version, values) => (await call(`${ROW}?version=eq.${version}&select=version`, { method: 'PATCH', token, headers: { prefer: 'return=representation' } }, { ...values, version: version + 1 })).length === 1;
