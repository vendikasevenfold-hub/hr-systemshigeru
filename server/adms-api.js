'use strict';
/**
 * API menu "Mesin ADMS" di Shigeru HR (thread utama, di belakang Apache/HTTPS dan login).
 *   GET  /api/adms/devices                       daftar mesin + lokasi + hak akses pemakai
 *   PUT  /api/adms/devices/:sn                   ubah nama, lokasi, status disetujui         [kelola]
 *   POST /api/adms/devices/:sn/tarik-user        minta ulang data user & sidik jari          [kelola]
 *   POST /api/adms/devices/:sn/tarik-scan        minta ulang log scan sejak tanggal          [kelola]
 *   GET  /api/adms/devices/:sn/users             user di mesin (tanpa template sidik jari)
 *   GET  /api/adms/devices/:sn/absensi?tanggal=  siapa saja yang absen di mesin pada 1 tanggal
 *        ...?mulai=yyyy-MM-dd&selesai=yyyy-MM-dd  sama, untuk rentang (mis. periode cut off; maks 63 hari)
 *        ...&pin=202333                            hanya 1 karyawan
 *   PUT  /api/adms/devices/:sn/users/:pin/hak-akses   ubah hak akses di mesin               [hak_akses]
 *   POST /api/adms/transfer                      salin / pindah karyawan antar mesin         [transfer]
 *   GET  /api/adms/commands                      riwayat perintah ke mesin
 *   POST /api/adms/commands/:id/batal | /ulang   batalkan / kirim ulang perintah             [kelola]
 *
 * Hak akses mengikuti modul "mesin-adms" di Manajemen User (MODULE_DEFINITIONS_ di Code.gs) dan
 * akses lokasi akun: mesin hanya terlihat bila Kode Lokasi mesin termasuk lokasi akun.
 */
const express = require('express');
const adms = require('./adms');

function createAdmsApi({ pool, sessionOwner, enabled }) {
  const store = adms.createAdmsStore(pool);
  const router = express.Router();
  router.use(express.json({ limit: '1mb' }));

  const g = globalThis;
  const normBadge = (v) => { const s = String(v || '').trim().toUpperCase(); return /^\d+$/.test(s) ? (s.replace(/^0+/, '') || '0') : s; };

  // Login + hak akses modul
  router.use((req, res, next) => {
    const username = sessionOwner(req.get('X-HR-Token'));
    if (!username) return res.status(401).json({ ok: false, sessionExpired: true, error: 'Sesi login tidak valid atau sudah berakhir. Silakan login ulang.' });
    const user = g.findUserByUsername_(username);
    if (!user) return res.status(401).json({ ok: false, sessionExpired: true, error: 'User tidak ditemukan.' });
    const perms = g.computeEffectivePermissions_(user.id, user.username, user.role);
    if (perms['mesin-adms.view'] === false) return res.status(403).json({ ok: false, error: 'Akun ini tidak memiliki akses ke menu Mesin ADMS.' });
    if (!enabled) return res.status(503).json({ ok: false, error: 'Server ADMS belum aktif (ADMS_PORT di .env kosong).' });
    const lokasi = g.computeEffectiveLokasi_(user.id, user.username, user.role);
    req.hr = {
      username: user.username,
      boleh: (f) => perms['mesin-adms.' + f] !== false,
      lokasiSet: lokasi === null ? null : new Set(lokasi.map((k) => String(k).trim().toUpperCase())),
    };
    next();
  });

  const perlu = (fitur) => (req, res, next) => (req.hr.boleh(fitur) ? next()
    : res.status(403).json({ ok: false, error: 'Akun ini tidak memiliki izin untuk aksi ini.' }));

  const terlihat = (req, dev) => !!dev && (req.hr.lokasiSet === null || req.hr.lokasiSet.has(String(dev.kode_lokasi || '').trim().toUpperCase()));

  const wrap = (fn) => async (req, res) => {
    try {
      const out = await fn(req, res);
      if (!res.headersSent) res.json({ ok: true, result: out === undefined ? null : out });
    } catch (err) {
      res.status(err.status || 500).json({ ok: false, error: err.message || String(err) });
    }
  };
  const gagal = (status, msg) => Object.assign(new Error(msg), { status });

  /** ID Karyawan (tanpa nol di depan) -> { nama, kodeLokasi } dari Data Master Karyawan. */
  const petaMaster = () => {
    const master = {};
    try {
      (g.getMasterGajiKaryawan() || []).forEach((k) => { master[normBadge(k.idKaryawan)] = { nama: k.nama, kodeLokasi: k.kodeLokasi }; });
    } catch (e) { /* data master tidak wajib */ }
    return master;
  };

  /** Ambil mesin dari :sn dan pastikan boleh diakses akun ini. */
  const mesin = async (req, snRaw) => {
    const sn = adms.cleanSn(snRaw);
    const dev = sn && await store.getDevice(sn);
    if (!dev || !terlihat(req, dev)) throw gagal(404, 'Mesin tidak ditemukan atau di luar akses lokasi akun ini.');
    return dev;
  };

  router.get('/devices', wrap(async (req) => {
    const devices = (await store.listDevices()).filter((d) => terlihat(req, d)).map((d) => ({
      sn: d.sn, alias: d.alias, approved: d.approved, kodeLokasi: d.kode_lokasi, ip: d.last_ip, pushver: d.pushver,
      zonaWaktu: d.zona_waktu,
      online: d.online, terakhirTerhubung: d.last_seen, pertamaTerhubung: d.first_seen,
      jumlahScan: d.jumlah_scan, scanPertama: d.scan_pertama, scanTerakhir: d.scan_terakhir,
      jumlahUser: d.jumlah_user, jumlahSidikJari: d.jumlah_sidik_jari, perintahAntre: d.perintah_antre,
    }));
    const lokasi = (g.getLokasiKerjaList() || [])
      .filter((l) => req.hr.lokasiSet === null || req.hr.lokasiSet.has(String(l.kodeLokasi).trim().toUpperCase()))
      .map((l) => ({ kode: l.kodeLokasi, nama: l.namaLokasi }));
    return {
      devices, lokasi, privilege: adms.PRIVILEGE, zonaWaktu: adms.ZONA_WAKTU,
      akses: { kelola: req.hr.boleh('kelola'), transfer: req.hr.boleh('transfer'), hakAkses: req.hr.boleh('hak_akses'), semuaLokasi: req.hr.lokasiSet === null },
    };
  }));

  router.put('/devices/:sn', perlu('kelola'), wrap(async (req) => {
    const dev = await mesin(req, req.params.sn);
    const b = req.body || {};
    const kodeLokasi = String(b.kodeLokasi || '').trim();
    if (req.hr.lokasiSet !== null && !req.hr.lokasiSet.has(kodeLokasi.toUpperCase())) throw gagal(403, 'Lokasi ' + (kodeLokasi || '(kosong)') + ' di luar akses lokasi akun ini.');
    const approved = !!b.approved;
    const zonaWaktu = b.zonaWaktu === undefined ? adms.zonaValid(dev.zona_waktu) : adms.zonaValid(b.zonaWaktu);
    await store.updateDevice(dev.sn, { alias: b.alias || '', kodeLokasi, approved, zonaWaktu });
    // Zona berubah: minta mesin tersambung ulang supaya langsung menerima TimeZone baru dan menyetel jamnya.
    const zonaBerubah = zonaWaktu !== adms.zonaValid(dev.zona_waktu);
    if (zonaBerubah) await store.addCommand(dev.sn, 'CHECK', { by: req.hr.username, meta: { label: 'Terapkan zona waktu ' + adms.ZONA_WAKTU[zonaWaktu] } });
    const pesanZona = zonaBerubah ? ' Zona waktu diubah ke ' + adms.ZONA_WAKTU[zonaWaktu] +
      ': mesin akan menyetel jamnya saat tersambung berikutnya. Cek jam di layar mesin.' : '';
    if (approved && !dev.approved) {
      // Baru disetujui: minta seluruh data user, sidik jari, dan log scan sejak 1 Nov 2026.
      await adms.antreTarikUlangUser(store, dev.sn, req.hr.username);
      await adms.antreTarikUlangScan(store, dev.sn, '2026-11-01', req.hr.username);
      return { pesan: 'Mesin disetujui. Mesin diminta mengirim data user, sidik jari, dan log scan sejak 1 Nov 2026.' + pesanZona };
    }
    return { pesan: 'Data mesin disimpan.' + pesanZona };
  }));

  router.post('/devices/:sn/tarik-user', perlu('kelola'), wrap(async (req) => {
    const dev = await mesin(req, req.params.sn);
    if (!dev.approved) throw gagal(400, 'Setujui mesin dulu.');
    await adms.antreTarikUlangUser(store, dev.sn, req.hr.username);
    return { pesan: 'Permintaan data user & sidik jari diantrekan. Data muncul setelah mesin terhubung (biasanya < 1 menit).' };
  }));

  router.post('/devices/:sn/tarik-scan', perlu('kelola'), wrap(async (req) => {
    const dev = await mesin(req, req.params.sn);
    const dari = String((req.body && req.body.dari) || '2026-11-01');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dari)) throw gagal(400, 'Tanggal harus yyyy-MM-dd.');
    await adms.antreTarikUlangScan(store, dev.sn, dari, req.hr.username);
    return { pesan: 'Permintaan kirim ulang log scan sejak ' + dari + ' diantrekan.' };
  }));

  router.get('/devices/:sn/users', wrap(async (req) => {
    const dev = await mesin(req, req.params.sn);
    const master = petaMaster();
    return (await store.listUsers(dev.sn)).map((u) => {
      const m = master[normBadge(u.pin)];
      return {
        pin: u.pin, namaMesin: u.nama, pri: u.pri, hakAkses: adms.PRIVILEGE[u.pri] || ('Kode ' + u.pri),
        adaKartu: u.ada_kartu, jumlahSidikJari: u.jumlah_sidik_jari, diperbarui: u.diperbarui,
        namaMaster: m ? m.nama : '', lokasiMaster: m ? m.kodeLokasi : '',
      };
    });
  }));

  router.get('/devices/:sn/absensi', wrap(async (req) => {
    const dev = await mesin(req, req.params.sn);
    const tglOk = (t) => /^\d{4}-\d{2}-\d{2}$/.test(t) && !isNaN(Date.parse(t + 'T00:00:00Z'));
    const tanggal = String(req.query.tanggal || '');
    const mulai = String(req.query.mulai || tanggal), selesai = String(req.query.selesai || tanggal);
    if (!tglOk(mulai) || !tglOk(selesai)) throw gagal(400, 'Tanggal harus yyyy-MM-dd.');
    const hari = (Date.parse(selesai) - Date.parse(mulai)) / 86400000;
    if (hari < 0) throw gagal(400, 'Tanggal mulai harus sebelum tanggal selesai.');
    if (hari > 62) throw gagal(400, 'Rentang maksimal 63 hari.');
    const master = petaMaster();
    const lokasiMesin = String(dev.kode_lokasi || '').trim().toUpperCase();
    const info = (pin, namaMesin) => {
      const m = master[normBadge(pin)];
      return {
        pin, namaMesin, namaMaster: m ? m.nama : '', lokasiMaster: m ? m.kodeLokasi : '',
        lokasiBerbeda: !!(m && lokasiMesin && String(m.kodeLokasi || '').trim().toUpperCase() !== lokasiMesin),
      };
    };
    const cara = (v) => adms.VERIFIKASI[v] || (v === null ? '-' : 'Kode ' + v);
    const pin = req.query.pin ? adms.cleanPin(req.query.pin) : '';
    if (req.query.pin && !pin) throw gagal(400, 'PIN tidak valid.');
    const scans = (await store.scansMesin(dev.sn, mulai, selesai)).filter((s) => !pin || s.pin === pin);

    if (!tanggal) {
      // Rentang: 1 baris per karyawan per tanggal (dipakai export Excel)
      const karyawan = new Map(), hariKerja = new Map();
      for (const s of scans) {
        if (!karyawan.has(s.pin)) karyawan.set(s.pin, info(s.pin, s.nama));
        const k = s.pin + '|' + s.tanggal;
        if (!hariKerja.has(k)) hariKerja.set(k, { pin: s.pin, tanggal: s.tanggal, scan: [] });
        hariKerja.get(k).scan.push({ jam: s.jam, cara: cara(s.verify), sumber: s.source });
      }
      return {
        mulai, selesai, mesin: dev.alias || dev.sn, sn: dev.sn, kodeLokasi: dev.kode_lokasi, jumlahScan: scans.length,
        karyawan: [...karyawan.values()],
        harian: [...hariKerja.values()].map((h) => ({ ...h, masuk: h.scan[0].jam, pulang: h.scan.length > 1 ? h.scan[h.scan.length - 1].jam : '', jumlahScan: h.scan.length })),
      };
    }

    const per = new Map();
    for (const s of scans) {
      if (!per.has(s.pin)) {
        per.set(s.pin, { ...info(s.pin, s.nama), scan: [] });
      }
      per.get(s.pin).scan.push({ jam: s.jam, cara: cara(s.verify), sumber: s.source });
    }
    const rows = [...per.values()].map((r) => ({ ...r, masuk: r.scan[0].jam, pulang: r.scan.length > 1 ? r.scan[r.scan.length - 1].jam : '', jumlahScan: r.scan.length }))
      .sort((a, b) => a.masuk.localeCompare(b.masuk));
    return { tanggal, mesin: dev.alias || dev.sn, kodeLokasi: dev.kode_lokasi, jumlahKaryawan: rows.length, jumlahScan: rows.reduce((n, r) => n + r.jumlahScan, 0), rows };
  }));

  router.put('/devices/:sn/users/:pin/hak-akses', perlu('hak_akses'), wrap(async (req) => {
    const dev = await mesin(req, req.params.sn);
    const pin = adms.cleanPin(req.params.pin);
    if (!pin) throw gagal(400, 'PIN tidak valid.');
    const pri = Number(req.body && req.body.pri);
    if (!(String(pri) in adms.PRIVILEGE)) throw gagal(400, 'Hak akses tidak dikenal.');
    await adms.antreUbahHakAkses(store, dev.sn, pin, pri, req.hr.username);
    return { pesan: 'Perubahan hak akses diantrekan ke ' + (dev.alias || dev.sn) + '.' };
  }));

  router.post('/transfer', perlu('transfer'), wrap(async (req) => {
    const b = req.body || {};
    const asal = await mesin(req, b.dari);
    const ke = Array.isArray(b.ke) ? b.ke : [];
    for (const sn of ke) await mesin(req, sn);
    const pins = (Array.isArray(b.pins) ? b.pins : []).map(adms.cleanPin).filter(Boolean);
    if (!pins.length) throw gagal(400, 'Pilih minimal satu karyawan.');
    if (pins.length > 500) throw gagal(400, 'Maksimal 500 karyawan sekali transfer.');
    const mode = b.mode === 'pindah' ? 'pindah' : 'salin';
    let pri = b.pri;
    if (pri !== undefined && pri !== null && pri !== '') {
      pri = Number(pri);
      if (!(String(pri) in adms.PRIVILEGE)) throw gagal(400, 'Hak akses tidak dikenal.');
      if (!req.hr.boleh('hak_akses')) throw gagal(403, 'Akun ini tidak boleh mengubah hak akses di mesin.');
    } else pri = undefined;
    const h = await adms.antreTransfer(store, { dari: asal.sn, ke, pins, mode, pri, by: req.hr.username });
    return {
      pesan: `${h.user} karyawan (${h.sidikJari} sidik jari) diantrekan untuk di${mode} ke ${ke.length} mesin.` +
        (mode === 'pindah' ? ' Data di mesin asal baru dihapus setelah semua mesin tujuan berhasil menerima.' : '') +
        (h.dilewati.length ? ' Dilewati (tidak ada di data mesin asal): ' + h.dilewati.join(', ') : ''),
      ...h,
    };
  }));

  router.get('/commands', wrap(async (req) => {
    let sns = null;
    if (req.query.sn) sns = [(await mesin(req, req.query.sn)).sn];
    else if (req.hr.lokasiSet !== null) sns = (await store.listDevices()).filter((d) => terlihat(req, d)).map((d) => d.sn);
    if (sns && !sns.length) return [];
    return store.listCommands(sns, req.query.limit);
  }));

  const perintahMilik = async (req) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) throw gagal(400, 'ID tidak valid.');
    const { rows } = await pool.query('SELECT sn FROM adms_command WHERE id = $1', [id]);
    if (!rows[0]) throw gagal(404, 'Perintah tidak ditemukan.');
    await mesin(req, rows[0].sn);
    return id;
  };

  router.post('/commands/:id/batal', perlu('kelola'), wrap(async (req) => {
    const n = await store.cancelCommand(await perintahMilik(req));
    if (!n) throw gagal(400, 'Perintah sudah terkirim ke mesin, tidak bisa dibatalkan.');
    return { pesan: 'Perintah dibatalkan.' };
  }));

  router.post('/commands/:id/ulang', perlu('kelola'), wrap(async (req) => {
    const n = await store.retryCommand(await perintahMilik(req));
    if (!n) throw gagal(400, 'Perintah sudah berhasil, tidak perlu dikirim ulang.');
    return { pesan: 'Perintah akan dikirim ulang saat mesin terhubung.' };
  }));

  router.use((req, res) => res.status(404).json({ ok: false, error: 'Tidak ditemukan.' }));
  return { router, store };
}

module.exports = { createAdmsApi };
