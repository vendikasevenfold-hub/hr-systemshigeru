'use strict';
/**
 * Kelola mesin finger ADMS dari baris perintah (di VPS, dari folder C:\shigeru-hr):
 *
 *   node --env-file=.env scripts/adms.js list
 *   node --env-file=.env scripts/adms.js approve <SN> "Nama Toko"
 *   node --env-file=.env scripts/adms.js revoke <SN>
 *   node --env-file=.env scripts/adms.js refetch <SN|all> [dari yyyy-MM-dd]
 *   node --env-file=.env scripts/adms.js import-usb <SN> <file attlog.dat>
 *   node --env-file=.env scripts/adms.js geser-jam <SN> [--dari="yyyy-MM-dd HH:mm"] [--sampai="..."] [--ya]
 *
 * Di Docker:  docker compose exec app node scripts/adms.js list
 */
const fs = require('fs');
const { Pool } = require('pg');
const { createAdmsStore, parseAttlog, cleanSn, antreTarikUlangScan, antreTarikUlangUser } = require('../server/adms');

const BANTUAN = `Pemakaian:
  list                              Daftar mesin, status disetujui, jumlah scan, terakhir terhubung
  approve <SN> ["Nama Toko"]        Setujui mesin (scan-nya mulai dipakai Shigeru HR)
  revoke <SN>                       Batalkan persetujuan mesin
  refetch <SN|all> [yyyy-MM-dd]     Minta mesin mengirim ulang semua log scan (default dari 2026-11-01)
  import-usb <SN> <file>            Impor file attlog hasil download USB dari mesin
  geser-jam <SN> [opsi] [--ya]      Koreksi scan yang tercatat dengan jam WIB padahal mesin di zona lain.
                                    Tanpa --ya hanya pratinjau. Default: geser +(zona mesin - 7) jam untuk scan
                                    kiriman langsung sejak mesin pertama tersambung ke server ini sampai zona
                                    baru dikirim ke mesin. Opsi: --dari="yyyy-MM-dd HH:mm" --sampai="..." --jam=1`;

async function main() {
  const [cmd, a1, a2] = process.argv.slice(2);
  if (!cmd || cmd === 'help' || cmd === '--help') { console.log(BANTUAN); return; }
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL belum diisi. Jalankan dengan: node --env-file=.env scripts/adms.js ...');

  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  const store = createAdmsStore(pool);
  try {
    await store.init();
    const perluSn = () => { const sn = cleanSn(a1); if (!sn) throw new Error('SN mesin tidak valid: ' + (a1 || '(kosong)')); return sn; };

    if (cmd === 'list') {
      const rows = await store.listDevices();
      if (!rows.length) { console.log('Belum ada mesin yang terhubung.'); return; }
      console.table(rows.map((r) => ({
        SN: r.sn, Nama: r.alias, Disetujui: r.approved ? 'YA' : 'BELUM', 'IP terakhir': r.last_ip,
        'Terakhir terhubung': r.last_seen, 'Jumlah scan': r.jumlah_scan,
        'Scan pertama': r.scan_pertama || '-', 'Scan terakhir': r.scan_terakhir || '-', 'Perintah antre': r.perintah_antre,
      })));
      return;
    }

    if (cmd === 'approve') {
      const sn = perluSn();
      await store.approve(sn, a2 || '');
      // Minta seluruh log, data user & sidik jari dikirim, supaya data selama server mati ikut terambil.
      await antreTarikUlangUser(store, sn, 'cli');
      await antreTarikUlangScan(store, sn, '2026-11-01', 'cli');
      console.log(`Mesin ${sn} disetujui${a2 ? ' sebagai "' + a2 + '"' : ''}. Permintaan kirim ulang log & data user sudah diantrekan.`);
      return;
    }

    if (cmd === 'revoke') {
      const sn = perluSn();
      const n = await store.revoke(sn);
      console.log(n ? `Persetujuan mesin ${sn} dibatalkan. Scan-nya tidak lagi dipakai Shigeru HR.` : `Mesin ${sn} tidak ditemukan.`);
      return;
    }

    if (cmd === 'refetch') {
      const dari = a2 || '2026-11-01';
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dari)) throw new Error('Tanggal harus yyyy-MM-dd');
      const daftar = a1 === 'all' ? (await store.listDevices()).filter((d) => d.approved).map((d) => d.sn) : [perluSn()];
      for (const sn of daftar) await antreTarikUlangScan(store, sn, dari, 'cli');
      console.log(`Permintaan kirim ulang log sejak ${dari} diantrekan untuk: ${daftar.join(', ') || '(tidak ada mesin)'}.`);
      console.log('Mesin mengambil perintah saat terhubung berikutnya (biasanya < 1 menit). Cek hasilnya dengan: list');
      return;
    }

    if (cmd === 'geser-jam') {
      const sn = perluSn();
      const opsi = {};
      process.argv.slice(3).forEach((a) => { const m = /^--([a-z]+)(?:=(.*))?$/.exec(a); if (m) opsi[m[1]] = m[2] === undefined ? true : m[2]; });
      const { rows: [d] } = await pool.query(`SELECT alias, zona_waktu,
          to_char(first_seen AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM-DD HH24:MI:SS') AS dari,
          to_char(zona_dikirim_at AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM-DD HH24:MI:SS') AS sampai
          FROM adms_device WHERE sn = $1`, [sn]);
      if (!d) throw new Error('Mesin ' + sn + ' tidak ditemukan.');
      const jam = opsi.jam !== undefined ? Number(opsi.jam) : d.zona_waktu - 7;
      if (!Number.isInteger(jam) || jam === 0 || Math.abs(jam) > 3) {
        throw new Error('Mesin ' + (d.alias || sn) + ' memakai WIB, tidak ada yang perlu digeser. Ubah zona waktunya dulu di menu Mesin ADMS (Atur), atau pakai --jam=1.');
      }
      const tgl = (v) => (/^\d{4}-\d{2}-\d{2}( \d{2}:\d{2}(:\d{2})?)?$/.test(v) ? v : null);
      const dari = opsi.dari !== undefined ? tgl(opsi.dari) : d.dari;
      const sampai = opsi.sampai !== undefined ? tgl(opsi.sampai) : d.sampai;
      if (!dari) throw new Error('--dari tidak valid (yyyy-MM-dd HH:mm).');
      if (!sampai) throw new Error('Zona baru belum dikirim ke mesin (mesin belum tersambung sejak zona diubah). Tunggu mesin tersambung, atau isi --sampai="yyyy-MM-dd HH:mm".');
      if (dari >= sampai) throw new Error('--dari harus sebelum --sampai.');
      const r = await store.geserJamScan(sn, dari, sampai, jam, opsi.ya === true);
      console.log(`Mesin ${d.alias || sn} (${sn}): scan kiriman langsung dengan jam mesin ${dari} s.d. ${sampai} digeser ${jam > 0 ? '+' : ''}${jam} jam.`);
      console.log(`Jumlah scan: ${r.jumlah}${r.jumlah ? ` (${r.pertama} s.d. ${r.terakhir})` : ''}`);
      if (r.contoh.length) console.table(r.contoh);
      if (opsi.ya === true) console.log(`SELESAI: ${r.digeser} scan sudah dikoreksi. Klik "Sync dari ADMS" lagi di menu Absensi untuk periode yang terkena.`);
      else if (r.jumlah) console.log('Ini baru PRATINJAU, belum ada yang diubah. Jalankan lagi dengan --ya untuk menerapkan.');
      return;
    }

    if (cmd === 'import-usb') {
      const sn = perluSn();
      if (!a2 || !fs.existsSync(a2)) throw new Error('File tidak ditemukan: ' + (a2 || '(kosong)'));
      const scans = parseAttlog(fs.readFileSync(a2, 'utf8'));
      if (!scans.length) throw new Error('Tidak ada baris scan yang terbaca di file ini.');
      if (!(await store.getDevice(sn))) await store.approve(sn, '');
      const baru = await store.insertScans(sn, scans, 'usb');
      const urut = scans.map((x) => x.waktu).sort();
      console.log(`${scans.length} scan terbaca (${urut[0]} s.d. ${urut[urut.length - 1]}), ${baru} baru disimpan untuk mesin ${sn}.`);
      return;
    }

    console.log(BANTUAN);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

main().catch((err) => { console.error('Gagal:', err.message); process.exit(1); });
