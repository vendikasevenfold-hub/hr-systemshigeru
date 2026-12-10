'use strict';
/**
 * Kelola mesin finger ADMS dari baris perintah (di VPS, dari folder C:\shigeru-hr):
 *
 *   node --env-file=.env scripts/adms.js list
 *   node --env-file=.env scripts/adms.js approve <SN> "Nama Toko"
 *   node --env-file=.env scripts/adms.js revoke <SN>
 *   node --env-file=.env scripts/adms.js refetch <SN|all> [dari yyyy-MM-dd]
 *   node --env-file=.env scripts/adms.js import-usb <SN> <file attlog.dat>
 *
 * Di Docker:  docker compose exec app node scripts/adms.js list
 */
const fs = require('fs');
const { Pool } = require('pg');
const { createAdmsStore, parseAttlog, cleanSn } = require('../server/adms');

const BANTUAN = `Pemakaian:
  list                              Daftar mesin, status disetujui, jumlah scan, terakhir terhubung
  approve <SN> ["Nama Toko"]        Setujui mesin (scan-nya mulai dipakai Shigeru HR)
  revoke <SN>                       Batalkan persetujuan mesin
  refetch <SN|all> [yyyy-MM-dd]     Minta mesin mengirim ulang semua log scan (default dari 2026-11-01)
  import-usb <SN> <file>            Impor file attlog hasil download USB dari mesin`;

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
      // Minta seluruh log & nama karyawan dikirim, supaya data selama server mati ikut terambil.
      await antreTarikUlang(store, sn, '2026-11-01');
      console.log(`Mesin ${sn} disetujui${a2 ? ' sebagai "' + a2 + '"' : ''}. Permintaan kirim ulang log sudah diantrekan.`);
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
      for (const sn of daftar) await antreTarikUlang(store, sn, dari);
      console.log(`Permintaan kirim ulang log sejak ${dari} diantrekan untuk: ${daftar.join(', ') || '(tidak ada mesin)'}.`);
      console.log('Mesin mengambil perintah saat terhubung berikutnya (biasanya < 1 menit). Cek hasilnya dengan: list');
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

/** Atur ulang stamp (mesin mengirim dari awal) + perintah DATA QUERY untuk firmware yang mendukung. */
async function antreTarikUlang(store, sn, dari) {
  await store.setStamp(sn, null);
  const now = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const sampai = `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())} 23:59:59`;
  await store.addCommand(sn, `DATA QUERY ATTLOG StartTime=${dari} 00:00:00\tEndTime=${sampai}`);
  await store.addCommand(sn, 'DATA QUERY USERINFO');
  await store.addCommand(sn, 'CHECK');
}

main().catch((err) => { console.error('Gagal:', err.message); process.exit(1); });
