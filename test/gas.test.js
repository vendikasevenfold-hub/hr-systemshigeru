'use strict';
// Menjalankan fungsi asli Code.gs / Setup.gs di atas workbook memori (tanpa database).
process.env.TZ = 'Asia/Jakarta';
const test = require('node:test');
const assert = require('node:assert');
const { Workbook } = require('../server/workbook');
const { loadGas, formatDate, sessionOwner } = require('../server/gas-runtime');
const { encodeRows, decodeCell } = require('../server/store');

const wb = new Workbook();
const callable = loadGas(wb);
const g = globalThis;
['setupUsersTable', 'setupDatabase', 'setupPayrollModule', 'setupAbsensiModule', 'setupPermissionsModule'].forEach((f) => g[f]());

test('fungsi privat (berakhiran _) tidak bisa dipanggil dari browser', () => {
  assert.ok(callable.has('loginUser'));
  assert.ok(!callable.has('createSession_'));
  assert.ok(!callable.has('doGet'));
});

test('seed membuat sheet standar', () => {
  for (const n of ['Users', 'Karyawan', 'PermintaanLembur', 'MasterLokasiKerja', 'MasterLevelJabatan', 'MasterGajiKaryawan', 'PayrollInput', 'PayrollSettings', 'AbsensiHarian', 'Permissions']) {
    assert.ok(wb.getSheetByName(n), 'sheet ' + n);
  }
  assert.strictEqual(wb.getSheetByName('Sheet1'), null);
  assert.ok(wb.getSheetByName('Permissions').getLastRow() > 10);
});

test('login, sesi, dan manajemen user', () => {
  const bad = g.loginUser('admin', 'salah');
  assert.strictEqual(bad.success, false);
  const res = g.loginUser('admin', 'admin123');
  assert.strictEqual(res.success, true, res.message);
  assert.strictEqual(res.user.role, 'Admin');
  assert.strictEqual(res.user.permissions['users.view'], true);
  assert.strictEqual(g.validateSession(res.token, 'admin'), true);

  const add = g.saveNewUser({ username: 'mgr1', email: 'mgr1@x.co.id', password: 'p', role: 'Manager' }, res.token, 'admin');
  assert.strictEqual(add.success, true, add.message);
  const list = g.getUsersList(res.token, 'admin');
  assert.deepStrictEqual(list.map((u) => u.id), ['USR-001', 'USR-002']);
  assert.match(list[1].createdAt, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  assert.deepStrictEqual(g.getManagerList('MOD').map((m) => m.username), ['mgr1']);

  // Token dari loginUser dikenali server (dipakai untuk mewajibkan login di /api/run)
  assert.strictEqual(sessionOwner(res.token), 'admin');
  assert.strictEqual(sessionOwner('token-palsu'), null);
  assert.strictEqual(sessionOwner(undefined), null);

  g.logoutSession(res.token);
  assert.strictEqual(g.validateSession(res.token, 'admin'), false);
  assert.strictEqual(sessionOwner(res.token), null);
});

test('alur lembur: buat -> setujui manager -> setujui HRD', () => {
  const r = g.createLembur({ outlet: 'Head Office', periode: 'Jan 2026', idKaryawan: '000202333', namaKaryawan: 'Budi', jabatan: 'Cashier',
    managerApproval: 'mgr1', hari: 'Senin', tglLembur: '2026-01-05', jamMasuk: '09:00', jamKeluar: '20:00', keterangan: 'stok', createdBy: 'admin' });
  assert.strictEqual(r.success, true);
  let data = g.getLemburData('Admin', 'admin');
  assert.strictEqual(data.length, 1);
  assert.strictEqual(data[0].id, 'OVT-0001');
  assert.strictEqual(data[0].status, 'Pending');

  assert.strictEqual(g.updateOvertimeStatus('OVT-0001', 'Disetujui', 'mgr1').status, 'Pending HRD');
  assert.strictEqual(g.updateOvertimeStatus('OVT-0001', 'Disetujui', 'admin').status, 'Disetujui');
  data = g.getLemburData('Admin', 'admin');
  assert.match(data[0].catatan, /Disetujui Manager oleh mgr1 .* \| Disetujui HRD oleh admin/);

  // Realisasi dari ADMS: masuk 08:00, pulang 19:40 -> lebih 2 jam 40 menit -> 3 jam
  wb.getSheetByName('AbsensiHarian').appendRow(['000202333', 'Budi', 'MMJ-HOF', '2026-01-05', '08:00:00', '19:40:00', 'Hadir', 0, '', '', '']);
  data = g.getLemburData('Admin', 'admin');
  assert.strictEqual(data[0].totalJam, 3);
  assert.strictEqual(data[0].totalBiaya, 30000);

  assert.strictEqual(g.deleteLemburData('OVT-0001').success, true);
  assert.strictEqual(g.getLemburData('Admin', 'admin').length, 0);
});

test('master karyawan, mutasi, dan input harian', () => {
  assert.strictEqual(g.saveMasterGajiKaryawan({ idKaryawan: 'K001', nama: 'Sari', kodeLokasi: 'MMJ-GGP', jabatan: 'Cashier' }).success, true);
  const m = g.mutasiKaryawan({ idKaryawan: 'K001', kodeLokasiBaru: 'MMJ-HOF', alasan: 'tes' }, 'Admin', 'admin');
  assert.strictEqual(m.success, true, m.message);
  assert.strictEqual(g.getMasterGajiKaryawan()[0].kodeLokasi, 'MMJ-HOF');
  assert.strictEqual(g.getMutasiList('K001').length, 1);

  const s = g.saveInputHarian({ idKaryawan: 'K001', bulan: 2, tahun: 2026, inputBy: 'admin',
    hari: [{ tanggal: '2026-01-20', status: 'Hadir' }, { tanggal: '2026-01-21', status: 'Izin', terlambat: true }] });
  assert.strictEqual(s.success, true, s.message);
  const pin = g.getPayrollInput(2, 2026);
  assert.strictEqual(pin.length, 1);
  assert.strictEqual(pin[0].hariKerjaAktual, 1);
  assert.strictEqual(pin[0].jumlahIzin, 1);
  assert.strictEqual(pin[0].terlambat, 1);
});

test('lokasi: tambah, ubah kode, hapus', () => {
  assert.strictEqual(g.saveLokasiKerja({ kodeLokasi: 'MMJ-TES', namaLokasi: 'Tes', jadwalKerja: 'x' }).success, true);
  const u = g.saveLokasiKerja({ kodeLama: 'MMJ-TES', kodeLokasi: 'MMJ-TES2', namaLokasi: 'Tes 2', jadwalKerja: 'x' });
  assert.strictEqual(u.success, true, u.message);
  const tok = g.loginUser('admin', 'admin123').token;
  assert.strictEqual(g.deleteMasterLokasi('MMJ-TES2', tok, 'admin').success, true);
});

test('formatDate, nilai tanggal, dan encode/decode database', () => {
  const d = new Date(2026, 0, 5, 7, 3, 9);
  assert.strictEqual(formatDate(d, 'Asia/Jakarta', 'yyyy-MM-dd HH:mm:ss'), '2026-01-05 07:03:09');
  assert.strictEqual(formatDate(d, 'Asia/Jakarta', 'dd/MM/yyyy HH:mm'), '05/01/2026 07:03');
  const json = encodeRows([['a', 1, true, d, '']]);
  const back = JSON.parse(json)[0].map(decodeCell);
  assert.strictEqual(back[3].getTime(), d.getTime());
  assert.ok(back[3] instanceof Date);
  const sh = wb.insertSheet('Tmp');
  sh.appendRow([d, new Date(1899, 11, 30, 8, 30), 5, false]);
  assert.deepStrictEqual(sh.getDataRange().getDisplayValues()[0], ['2026-01-05 07:03:09', '08:30', '5', 'FALSE']);
});

test('sesi absensi: lembur s.d. 02:00 lalu masuk lagi 14:00 = 2 sesi terpisah', () => {
  const s = (w) => ({ employee_id: '000202333', nama: 'Uji', waktu: w });
  const sesi = g.buildSesiAbsensi_([
    s('2026-12-07 14:00:00'), s('2026-12-08 02:00:00'),
    s('2026-12-08 14:00:00'), s('2026-12-08 22:00:00'),
  ]);
  assert.deepStrictEqual(sesi.map((x) => [x.tanggal, x.masuk, x.pulang]), [
    ['2026-12-07', '14:00:00', '02:00:00 (+1)'],
    ['2026-12-08', '14:00:00', '22:00:00'],
  ]);
  assert.deepStrictEqual(g.hitungLemburAdms_('14:00', '02:00'), { jam: 3, biaya: 30000 });
});

test('sesi absensi: istirahat, shift malam, dan lupa scan pulang', () => {
  const s = (w) => ({ employee_id: '7', nama: 'Uji', waktu: w });
  const ringkas = (list) => g.buildSesiAbsensi_(list.map(s)).map((x) => [x.tanggal, x.masuk, x.pulang]);
  // scan istirahat di tengah shift tetap 1 sesi
  assert.deepStrictEqual(ringkas(['2026-12-07 09:00:00', '2026-12-07 12:00:00', '2026-12-07 13:00:00', '2026-12-07 22:00:00']),
    [['2026-12-07', '09:00:00', '22:00:00']]);
  // shift malam 22:00-06:00 dua hari berturut-turut
  assert.deepStrictEqual(ringkas(['2026-12-07 22:00:00', '2026-12-08 06:00:00', '2026-12-08 22:00:00', '2026-12-09 06:00:00']),
    [['2026-12-07', '22:00:00', '06:00:00 (+1)'], ['2026-12-08', '22:00:00', '06:00:00 (+1)']]);
  // lupa scan pulang: masuk 14:00, besok masuk 14:00 lagi -> scan tunggal + sesi baru
  assert.deepStrictEqual(ringkas(['2026-12-07 14:00:00', '2026-12-08 14:00:00', '2026-12-08 22:00:00']),
    [['2026-12-07', '14:00:00', ''], ['2026-12-08', '14:00:00', '22:00:00']]);
});

test('lembur hari off: dihitung dari jam pertama dan tidak dihitung hadir', () => {
  const abs = wb.getSheetByName('AbsensiHarian');
  abs.appendRow(['OFF01', 'Rina', 'MMJ-GGP', '2026-01-06', '08:00:00', '17:00:00', 'Hadir', 0, '', '', '']);
  abs.appendRow(['OFF01', 'Rina', 'MMJ-GGP', '2026-01-07', '10:00:00', '13:05:00', 'Hadir', 0, '', '', '']);
  const dasar = { outlet: 'GGP', periode: 'Jan 2026', idKaryawan: 'OFF01', namaKaryawan: 'Rina', jabatan: 'Crew', managerApproval: 'mgr1',
    hari: 'Rabu', jamMasuk: '10:00', jamKeluar: '13:00', keterangan: 'penerimaan barang', createdBy: 'admin' };

  // Tanpa jenis (data lama) = Hari Kerja: 3 jam < 9 jam -> 0
  g.createLembur(Object.assign({}, dasar, { tglLembur: '2026-01-07' }));
  let d = g.getLemburData('Admin', 'admin').find((x) => x.idKaryawan === 'OFF01');
  assert.strictEqual(d.jenisLembur, 'Hari Kerja');
  assert.strictEqual(d.totalJam, 0);
  assert.strictEqual(g.getAbsensiRekap(1, 2026).find((r) => r.idKaryawan === 'OFF01').hariHadir, 2);
  g.deleteLemburData(d.id);

  // Hari Off: 10:00-13:05 = 3 jam lembur, hari itu tidak dihitung hadir
  g.createLembur(Object.assign({}, dasar, { tglLembur: '2026-01-07', jenisLembur: 'Hari Off' }));
  d = g.getLemburData('Admin', 'admin').find((x) => x.idKaryawan === 'OFF01');
  assert.strictEqual(d.jenisLembur, 'Hari Off');
  assert.strictEqual(d.totalJam, 3);
  assert.strictEqual(d.totalBiaya, 30000);
  const rekap = g.getAbsensiRekap(1, 2026).find((r) => r.idKaryawan === 'OFF01');
  assert.strictEqual(rekap.hariHadir, 1);
  assert.strictEqual(rekap.hariLemburOff, 1);
  assert.deepStrictEqual(g.getAbsensiDetail('OFF01', 1, 2026).map((x) => x.status), ['Hadir', 'Lembur Hari Off']);
  assert.strictEqual(wb.getSheetByName('PermintaanLembur').getRange(1, 21).getValue(), 'Jenis Lembur');

  // Ditolak -> hari itu kembali dihitung hadir
  g.updateOvertimeStatus(d.id, 'Ditolak', 'mgr1', 'bukan lembur');
  assert.strictEqual(g.getAbsensiRekap(1, 2026).find((r) => r.idKaryawan === 'OFF01').hariHadir, 2);
  g.deleteLemburData(d.id);
});

test('getKaryawanUntukLembur: data ringkas tanpa gaji, Nonaktif dilewati', () => {
  g.saveMasterGajiKaryawan({ idKaryawan: 'LB01', nama: 'Tono', kodeLokasi: 'MMJ-GGP', jabatan: 'Crew', gajiPokok: 3000000 });
  g.saveMasterGajiKaryawan({ idKaryawan: 'LB02', nama: 'Tini', kodeLokasi: 'MMJ-GGP', jabatan: 'Crew', statusAktif: 'Nonaktif' });
  const list = g.getKaryawanUntukLembur('admin');
  const tono = list.find((k) => k.idKaryawan === 'LB01');
  assert.deepStrictEqual(Object.keys(tono).sort(), ['idKaryawan', 'jabatan', 'kodeLokasi', 'nama', 'outlet']);
  assert.strictEqual(tono.jabatan, 'Crew');
  assert.ok(!list.some((k) => k.idKaryawan === 'LB02'));
});
