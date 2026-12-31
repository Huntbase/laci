import test from 'node:test';
import assert from 'node:assert/strict';
import { createLock, seal, openVault, parseFile, merge, emptyData, randomPassword, safeUrl, fromShare, nextChapter, nextDue, split, quickDate, quickTask, purge, isList, hasBox, toList, clearList, tickLine, calendarLink, calendarFile, fromCsv } from './vault.js';

const item = (id, updated, title = id) => ({ id, updated, title });

test('enkripsi bolak-balik, password salah dan file yang diubah ditolak', async () => {
  const data = { ...emptyData(), items: [item('a', 1, 'rahasia-é-漫画')] };
  const lock = await createLock('kunci panjang sekali');
  const text = await seal(data, lock);
  assert.ok(!text.includes('rahasia'));
  assert.notEqual(JSON.parse(text).iv, JSON.parse(await seal(data, lock)).iv);
  assert.deepEqual((await openVault(text, 'kunci panjang sekali')).data, data);
  await assert.rejects(openVault(text, 'salah'), /Master password salah/);
  const bad = JSON.parse(text);
  bad.box = (bad.box[0] === 'A' ? 'B' : 'A') + bad.box.slice(1);
  await assert.rejects(openVault(JSON.stringify(bad), 'kunci panjang sekali'), /rusak/);
});

test('file asing dan iterasi lemah ditolak', () => {
  for (const t of ['x', 'null', '{}', '{"app":"laci","v":1,"salt":"","iv":"","box":"","iterations":1}'])
    assert.throws(() => parseFile(t), /bukan backup/);
});

test('gabung: terbaru menang, hapusan bertahan, edit setelah hapus kembali', () => {
  const a = { ...emptyData(), items: [item('x', 5, 'baru'), item('y', 1), item('z', 9)], labels: ['Ide'] };
  const b = { ...emptyData(), items: [item('x', 2, 'lama'), item('w', 1)], deleted: { y: 3, z: 4 }, labels: ['Ide', 'Resep'] };
  for (const m of [merge(a, b), merge(b, a)]) {
    assert.deepEqual(m.items.map(i => i.id).sort(), ['w', 'x', 'z']);
    assert.equal(m.items.find(i => i.id === 'x').title, 'baru');
    assert.deepEqual(m.labels, ['Ide', 'Resep']);
  }
});

test('pembuat password, tautan aman, chapter berikutnya', () => {
  const p = randomPassword();
  assert.equal(p.length, 20);
  assert.match(p, /[a-z]/); assert.match(p, /[A-Z]/); assert.match(p, /\d/);
  assert.equal(safeUrl('gmail.com'), 'https://gmail.com/');
  assert.equal(safeUrl(' '), '');
  assert.equal(safeUrl('javascript:alert(1)'), null);
  assert.equal(safeUrl('javascript://x/%0aalert(1)'), null);
  assert.deepEqual(nextChapter({ chapter: 10.5 }), { chapter: 11, status: 'Dibaca' });
  assert.deepEqual(nextChapter({ chapter: 11, total: 12 }), { chapter: 12, status: 'Tamat' });
  assert.deepEqual(nextChapter({ chapter: 12, total: 12 }), { chapter: 12, status: 'Tamat' });
});

test('tugas berulang: tanggal berikutnya', () => {
  const next = (due, repeat, today, anchor) => nextDue({ due, repeat, anchor }, today);
  assert.equal(next('2026-12-28', 'Harian', '2026-12-28'), '2026-12-29');
  assert.equal(next('2026-12-31', 'Mingguan', '2026-12-31'), '2027-01-07');
  assert.equal(next('2027-01-31', 'Bulanan', '2027-01-31'), '2027-02-28');
  assert.equal(next('2027-02-28', 'Bulanan', '2027-02-28', '2027-01-31'), '2027-03-31');
  assert.equal(next('2028-02-29', 'Tahunan', '2028-02-29'), '2029-02-28');
  assert.equal(next('2026-09-05', 'Bulanan', '2026-12-28'), '2027-01-05'); // lama terlambat: lompat ke depan
  assert.equal(next('2027-01-05', 'Bulanan', '2026-12-28'), '2027-02-05'); // selesai lebih awal
});

test('tugas cepat: tanggal dibaca hanya di ujung kalimat', () => {
  const read = (text, base) => { const r = quickDate(text, '2026-12-29', base); return [r.title, r.due, r.repeat ?? ''].join('|'); }; // Selasa
  assert.equal(read('Beli beras besok'), 'Beli beras|2026-12-30|');
  assert.equal(read('Beli beras  LUSA '), 'Beli beras|2026-12-31|');
  assert.equal(read('Rapat jumat'), 'Rapat|2027-01-01|');
  assert.equal(read("Rapat hari Jum'at"), 'Rapat|2027-01-01|');
  assert.equal(read('Rapat selasa'), 'Rapat|2027-01-05|'); // hari yang sama berarti pekan depan
  assert.equal(read('Belanja hari minggu'), 'Belanja|2027-01-03|');
  assert.equal(read('Belanja minggu depan'), 'Belanja|2027-01-05|');
  assert.equal(read('Bayar 3 hari lagi'), 'Bayar|2027-01-01|');
  assert.equal(read('Gajian tgl 31'), 'Gajian|2026-12-31|');
  assert.equal(quickDate('Gajian tanggal 31', '2027-02-01').due, '2027-03-31'); // Februari dilewati
  assert.equal(read('Bayar kos tiap tanggal 5'), 'Bayar kos|2027-01-05|Bulanan');
  assert.equal(read('Olahraga setiap selasa'), 'Olahraga|2026-12-29|Mingguan');
  assert.equal(read('Minum obat tiap hari', '2027-01-02'), 'Minum obat|2027-01-02|Harian');
  for (const same of ['besok', 'Lahir tanggal 45', 'Beli beras', 'Buat laporan bulan', 'Diet 2 minggu', 'Laporan akhir minggu', 'Jaga toko senin sampai jumat', 'Jaga toko senin-jumat', 'Laporan minggu lalu', 'Beli 1/2 kg gula', 'Kabisat 30 feb', 'Konser 14 feb 2020']) assert.equal(read(same, '2027-01-02'), `${same}|2027-01-02|`);
});

test('tanggal dibaca di depan, di tengah, singkatan, nama bulan, dan beberapa hari', () => {
  const read = text => { const r = quickDate(text, '2026-12-29', ''); return [r.title, [r.due, ...(r.also ?? [])].join('+'), r.repeat ?? ''].join('|'); }; // Selasa
  assert.equal(read('besok ulangan mtk'), 'ulangan mtk|2026-12-30|');
  assert.equal(read('besok ulangan mtk jam 7'), 'ulangan mtk jam 7|2026-12-30|');
  assert.equal(read('Baca buku besok pagi'), 'Baca buku pagi|2026-12-30|');
  assert.equal(read('ulangan mtk bsk'), 'ulangan mtk|2026-12-30|');
  assert.equal(read('besok lusa main'), 'main|2026-12-31|');
  assert.equal(read('konser 14 feb'), 'konser|2027-02-14|');
  assert.equal(read('bayar kos 5 Januari'), 'bayar kos|2027-01-05|');
  assert.equal(read('bayar pajak tgl 31 desember 2027'), 'bayar pajak|2027-12-31|');
  assert.equal(read('kabisat 29 feb'), 'kabisat|2028-02-29|');
  assert.equal(read('ulang tahun Nisa tiap 14 februari'), 'ulang tahun Nisa|2027-02-14|Tahunan');
  assert.equal(read('gym tiap senin kamis'), 'gym|2026-12-31+2027-01-04|Mingguan');
  assert.equal(read("gym setiap senin, rabu dan jum'at jam 6"), 'gym jam 6|2026-12-30+2027-01-01+2027-01-04|Mingguan');
  assert.equal(read('nugas malam minggu'), 'nugas malam|2027-01-02|');
  assert.equal(read('rapat minggu malam'), 'rapat malam|2027-01-03|');
  assert.equal(read('servis motor 2 minggu lagi'), 'servis motor|2027-01-12|');
  assert.equal(read('kumpul laporan sebelum jumat'), 'kumpul laporan sebelum jumat|2027-01-01|');
  assert.equal(read('besok beli Majalah Minggu Pagi'), 'beli Majalah Minggu Pagi|2026-12-30|');
  assert.equal(read('bayar kas tiap bulan tanggal 5'), 'bayar kas|2027-01-05|Bulanan');
});

test('jam dibaca dari tugas, dan yang meragukan dibiarkan', () => {
  const read = text => { const r = quickTask(text, '2026-12-29', ''); return [r.title, [r.due, ...(r.also ?? [])].join('+'), r.repeat ?? '', r.time ?? ''].join('|'); }; // Selasa
  assert.equal(read('besok jam 3 sore rapat'), 'rapat|2026-12-30||15:00');
  assert.equal(read('besok ulangan mtk jam 7'), 'ulangan mtk|2026-12-30||07:00');
  assert.equal(read('rapat jam 15.30 besok'), 'rapat|2026-12-30||15:30');
  assert.equal(read('makan malam jam 7'), 'makan malam|||19:00');
  assert.equal(read('besok sore jam 4 futsal'), 'futsal|2026-12-30||16:00');
  assert.equal(read('nonton jam 7 malam minggu'), 'nonton malam|2027-01-02||19:00');
  assert.equal(read('les jam setengah 8 malam'), 'les|||19:30');
  assert.equal(read('arisan jam setengah 1 siang'), 'arisan|||12:30');
  assert.equal(read('bangun jam 05.00'), 'bangun|||05:00');
  assert.equal(read('rapat jam 3'), 'rapat|||15:00');
  assert.equal(read('gym tiap senin kamis jam 6'), 'gym|2026-12-31+2027-01-04|Mingguan|06:00');
  assert.equal(read('kumpul sebelum jam 5'), 'kumpul sebelum jam 5|||17:00');
  for (const same of ['jam 3', 'kerja 8 jam', 'jaga jam 3-5', 'jaga jam 8 sampai 10', 'tidur jam 2 malam', 'rapat jam 25', 'masak 2 jam 30 menit', 'beli jam']) assert.equal(read(same), `${same}|||`);
});

test('tempat sampah: hilang setelah 30 hari, dan yang dikembalikan perangkat lain tetap menang', () => {
  const day = 86_400_000, gone = { ...item('a', 100), trashed: 100 }, box = { ...emptyData(), items: [gone, { ...item('b', 100), trashed: 100 + day }, item('c', 1)] };
  assert.equal(purge(box, 99 + 30 * day), false);
  assert.equal(purge(box, 100 + 30 * day), true);
  assert.deepEqual(box.items.map(i => i.id), ['b', 'c']);
  assert.deepEqual(merge(box, { ...emptyData(), items: [gone] }).items.map(i => i.id), ['b', 'c']);
  assert.ok(merge(box, { ...emptyData(), items: [{ ...gone, trashed: 0, updated: 101 }] }).items.some(i => i.id === 'a'));
});

test('daftar centang tersimpan sebagai teks', () => {
  const list = toList('Telur\n\n  Kopi');
  assert.equal(list, '☐ Telur\n\n☐ Kopi');
  assert.equal(toList(list), list);
  assert.equal(tickLine(list, 2), '☐ Telur\n\n☑ Kopi');
  assert.equal(tickLine(tickLine(list, 2), 2), list);
  assert.equal(clearList(tickLine(list, 0)), list);
  assert.deepEqual([list, 'Telur\n☐ Kopi', '', '\n', undefined].map(isList), [true, false, false, false, false]);
  assert.deepEqual(['Telur\n☐ Kopi', 'Telur'].map(hasBox), [true, false]);
});

test('password tidak pernah masuk ke bagian terbuka', () => {
  const [open, secret] = split({ ...emptyData(), items: [{ id: 'a', type: 'note' }, { id: 'b', type: 'password', secret: 'x' }, { id: 'c', type: 'task' }] });
  assert.deepEqual(open.items.map(i => i.id), ['a', 'c']);
  assert.deepEqual(secret.items.map(i => i.id), ['b']);
});

test('halaman yang dibagikan: tautan, judul, dan chapter', () => {
  assert.deepEqual(fromShare({ title: 'One Piece Chapter 1131 - Baca Online', text: 'https://contoh.com/op/1131' }), { title: 'One Piece', url: 'https://contoh.com/op/1131', chapter: 1131 });
  assert.deepEqual(fromShare({ title: 'Spy x Family - Ch. 98.5', url: 'https://contoh.com/spy' }), { title: 'Spy x Family', url: 'https://contoh.com/spy', chapter: 98.5 });
  assert.deepEqual(fromShare({ text: 'Lihat ini https://contoh.com/a' }), { title: 'Lihat ini', url: 'https://contoh.com/a' });
  assert.deepEqual(fromShare({ title: 'Touch 5' }), { title: 'Touch 5', url: '' }); // "ch" di dalam kata bukan chapter
  assert.deepEqual(fromShare({ title: 'Jahat', url: 'javascript:alert(1)' }), { title: 'Jahat', url: '' });
  assert.deepEqual(fromShare({}), { title: '', url: '' });
});

test('kalender: tanggal, pengulangan di akhir bulan, dan karakter khusus', () => {
  const task = { id: 'x', title: 'Beli; kopi, gula', due: '2027-02-28', anchor: '2027-01-31', repeat: 'Bulanan', note: 'a\nb' };
  const url = new URL(calendarLink(task, '23:50')).searchParams;
  assert.equal(url.get('dates'), '20270228T235000/20270301T000500');
  assert.equal(url.get('recur'), 'RRULE:FREQ=MONTHLY;BYMONTHDAY=28,29,30,31;BYSETPOS=-1');
  const file = calendarFile(task, '08:00');
  for (const line of ['DTSTART:20270228T080000', 'SUMMARY:Beli\\; kopi\\, gula', 'DESCRIPTION:a\\nb', 'TRIGGER:PT0S']) assert.ok(file.includes(`\r\n${line}\r\n`), line);
  assert.equal(new URL(calendarLink({ ...task, repeat: 'Tahunan', due: '2028-02-29', anchor: '2028-02-29' }, '08:00')).searchParams.get('recur'), 'RRULE:FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=28,29;BYSETPOS=-1');
  assert.equal(new URL(calendarLink({ title: 'Sekali', due: '2027-01-05' }, '08:00')).searchParams.has('recur'), false);
  assert.ok(!calendarFile({ id: 'y', title: 'Sekali', due: '2027-01-05', repeat: '' }, '08:00').includes('RRULE'));
});

test('impor password: tanda kutip, baris baru, urutan kolom lain, dan file rusak', () => {
  const rows = fromCsv('\uFEFFurl,username,password,name\r\nhttps://a.com/x,u,"""awal, ""tengah""\nbaris",A\r\nandroid://k@app/,v,""""\r\nhttps://b.com/,w,,Kosong');
  assert.deepEqual(rows, [
    { title: 'A', user: 'u', secret: '"awal, "tengah"\nbaris', url: 'https://a.com/x', note: '' },
    { title: 'v', user: 'v', secret: '"', url: '', note: '' }]);
  assert.throws(() => fromCsv('name,password\nA,"terputus'), /bukan ekspor/);
  assert.throws(() => fromCsv('{"app":"laci"}'), /bukan ekspor/);
});

test('bahasa sehari-hari untuk jam dan tanggal', () => {
  const read = text => { const r = quickTask(text, '2027-01-06', ''); return [r.title, r.due, r.time ?? ''].join('|'); }; // Rabu
  for (const [text, want] of Object.entries({
    'kelas online jam 7 mlm': 'kelas online||19:00', 'besok malem jam 8 futsal': 'futsal|2027-01-07|20:00', 'subuh jam 4 berangkat': 'subuh berangkat||04:00',
    'besok jm 9 rapat': 'rapat|2027-01-07|09:00', 'tgl 20 jam 10 pagi wawancara': 'wawancara|2027-01-20|10:00', 'ujian 12 januari 2027 jam 8': 'ujian|2027-01-12|08:00',
    'ujian 12/1': 'ujian|2027-01-12|', '15/2 pesan kue jam 11 siang': 'pesan kue|2027-02-15|11:00', 'bayar pajak 31/3/2027': 'bayar pajak|2027-03-31|', 'arisan tgl 1/2': 'arisan|2027-02-01|',
    'jumat ini kondangan': 'kondangan|2027-01-08|', 'rabu ini kumpul esai': 'kumpul esai|2027-01-06|', 'hari minggu ini ke gereja': 'ke gereja|2027-01-10|',
    'bulan depan ganti oli': 'ganti oli|2027-02-06|', 'akhir bulan bayar kos': 'bayar kos|2027-01-31|', 'akhir bulan depan servis ac': 'servis ac|2027-02-28|',
    // Bukan tanggal atau jam: dibiarkan utuh.
    ...Object.fromEntries(['beli tepung 1/2 kg', 'beli tepung 1/2', 'nilai kuis 8/10', 'toko buka 24/7', 'pasal 12/1/2020 dibaca', 'kontrol 45/1', 'minggu ini beresin lemari', 'kerja 2 jam 5 menit', 'beli 2 jam 9 malam'].map(x => [x, x + '||'])),
  })) assert.equal(read(text), want, text);
  assert.equal(quickTask('bulan depan gajian', '2027-01-31', '').due, '2027-02-28');
});
