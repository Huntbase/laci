# Laci

Aplikasi web untuk menyimpan tugas, catatan, daftar bacaan komik, dan password di satu tempat. Bisa dipakai langsung tanpa
mendaftar, tetap jalan tanpa internet, dan bisa dipasang di layar utama HP.

**Demo live:** https://laci-green.vercel.app

[![Animasi Laci: menulis tugas, mencatat chapter komik, mencentang daftar belanja, membuka brankas password, lalu melihat tugas yang sama di HP](docs/pratinjau.webp)](https://laci-green.vercel.app)

*Rekaman aplikasi sungguhan dengan data contoh.*

> **In English:** an offline-first personal organizer (PWA) for tasks, notes, comic reading progress, and passwords. Plain
> HTML/CSS/JS with no framework, no dependencies, and no build step. Passwords are encrypted on the device with AES-256-GCM
> and a PBKDF2 key (600,000 iterations). Optional sync through Supabase stores only encrypted content. Tested with Node's
> built-in test runner, including end-to-end tests in a real Chrome.

## Fitur utama

- **Tugas.** Tulis seperti bicara, misalnya `besok jam 3 sore rapat` atau `olahraga tiap senin kamis`. Tanggal, jam, dan
  pengulangannya terbaca sendiri. Tugas bisa diekspor ke kalender.
- **Catatan.** Jenis catatan dengan warna sendiri, daftar centang, dan sampai 6 foto per catatan.
- **Komik.** Mencatat chapter terakhir dan tautannya. Judul dan sampul bisa diisi dari tautan atau foto (perlu akun sinkron).
- **Password.** Pembuat password acak, impor dari Chrome atau Edge, tanda untuk password yang pendek atau dipakai dua kali,
  dan cek kebocoran lewat Have I Been Pwned.
- **Pencarian di semua bagian, tempat sampah 30 hari,** dan tombol Urungkan.
- **Backup terenkripsi.** Satu file berisi semua data dan foto, yang bisa digabungkan kembali di perangkat lain.

## Keamanan

| Data | Di perangkat | Di server (jika sinkron aktif) |
|---|---|---|
| Password | Terenkripsi dengan master password | Terenkripsi dengan master password |
| Tugas, catatan, komik, foto | **Tidak terenkripsi**, supaya terbuka tanpa password | Terenkripsi dengan kunci sinkron acak |
| Kunci sinkron | Tersimpan di browser | Terenkripsi dengan master password |

- **Enkripsi.** AES-256-GCM lewat Web Crypto API. Kunci dari master password dibuat dengan PBKDF2-HMAC-SHA256, 600.000
  iterasi, salt acak, dan IV baru di setiap penyimpanan.
- **Kunci otomatis.** Bagian Password terkunci setelah 5 menit tidak dipakai. Password yang disalin dihapus dari papan klip
  setelah 30 detik.
- **Cek kebocoran.** Yang dikirim hanya 5 karakter pertama dari hash SHA-1 password. Pencocokannya dilakukan di perangkat.
- **Akses server.** Row Level Security membatasi setiap akun ke barisnya sendiri.
- **Browser.** Content-Security-Policy hanya mengizinkan skrip dari situs ini, serta koneksi ke Supabase dan Have I Been Pwned.

**Yang dikirim tanpa enkripsi ujung ke ujung:** tautan atau foto sampul komik, hanya saat fitur isi otomatis dipakai. Foto
sampul dibaca oleh Gemini, dan pada paket gratisnya Google boleh memakai foto itu untuk mengembangkan produknya.

**Master password tidak bisa dipulihkan.** Jika lupa, isi bagian Password dan file backup tidak bisa dibuka lagi.

Proyek ini belum pernah diaudit oleh pihak lain.

## Cara kerja sinkron

1. Perangkat mengambil data dari server, lalu membuka enkripsinya.
2. Data digabung per item, dan versi yang paling baru diubah dipakai. Catatan penghapusan ikut digabung, jadi item yang sudah
   dihapus tidak muncul lagi dari perangkat lain.
3. Hasilnya dienkripsi dan dikirim bersama nomor versi. Jika perangkat lain lebih dulu menyimpan, server menolak, lalu langkah
   ini diulang dengan data terbaru.

Tugas dan catatan tetap tersinkron saat bagian Password terkunci, karena keduanya memakai kunci yang berbeda.

## Struktur kode

| File | Isi |
|---|---|
| `app.js` | Tampilan, formulir, backup, dan alur sinkron |
| `vault.js` | Enkripsi, penggabungan data, serta pembaca tanggal dan jam. Tidak menyentuh DOM, jadi bisa diuji di Node |
| `sinkron.js` | Semua permintaan ke Supabase |
| `sw.js` | Service worker: jaringan dulu, salinan lokal saat offline |
| `tema.js`, `style.css` | Tema terang/gelap dan tampilan |
| `supabase/` | Tabel, aturan akses, dan Edge Function `baca-judul` |

## Menjalankan di komputer

Tidak ada yang perlu dipasang atau di-build. Jalankan server statis apa pun dari folder ini, misalnya:

```bash
git clone https://github.com/Huntbase/laci.git
cd laci
python -m http.server 8000
```

Buka http://localhost:8000. Bagian Password hanya berfungsi lewat HTTPS atau `localhost`.

## Uji

```bash
npm test
```

Butuh Node.js 20+ serta Chrome atau Edge. Jika browsernya tidak ditemukan, isi variabel `CHROME` dengan lokasinya. Semua uji
selesai dalam sekitar 2 menit.

| Uji | Isi |
|---|---|
| `app.test.mjs` (94 tes) | Alur pengguna di Chrome sungguhan dengan profil sementara, termasuk pemakaian offline dan simulasi 14 hari di dua perangkat |
| `vault.test.mjs` (15 tes) | Enkripsi, penggabungan data, tanggal dan jam, tugas berulang, serta impor password |
| `baca.test.mjs` (8 tes) | Edge Function: login, jatah harian, dan penolakan alamat di dalam jaringan server |

## Memakai Supabase sendiri

Sinkron bersifat opsional. Aplikasi tidak menyediakan pendaftaran, jadi akun dibuat oleh pemilik proyek Supabase.

1. Buat proyek Supabase, lalu jalankan `supabase/laci.sql` dan `supabase/foto.sql` di SQL Editor.
2. Buat akun di menu Authentication.
3. Ganti `URL_` dan `KEY` di `sinkron.js`, lalu ganti alamat Supabase di `Content-Security-Policy` pada `index.html`.
4. Untuk isi otomatis komik (opsional), jalankan `supabase/baca.sql`, pasang Edge Function `baca-judul`, dan isi secret
   `GEMINI_API_KEY`.

## Batasan yang diketahui

- Jika item yang sama diubah di dua perangkat, hanya perubahan terakhir yang disimpan.
- Data selain foto catatan disimpan di localStorage (sekitar 5 MB, kira-kira 250 sampul komik).
- Safari di iPhone bisa menghapus data setelah 7 hari tidak dibuka. Pasang Laci di layar utama untuk mencegahnya.
- Laci tidak mengirim notifikasi. Untuk pengingat, ekspor tugas ke kalender.

---

Dibuat oleh Benediktus Mikael Auwdinata. Huruf: [National Park](https://github.com/benhoepner/National-Park) (SIL Open Font
License 1.1).
