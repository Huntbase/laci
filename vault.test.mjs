import test from 'node:test';
import assert from 'node:assert/strict';
import { createLock, seal, openVault, parseFile, merge, emptyData, randomPassword, safeUrl, fromShare, nextChapter, nextDue, split } from './vault.js';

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
