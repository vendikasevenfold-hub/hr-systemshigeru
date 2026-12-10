'use strict';
/**
 * Server ADMS (pengganti iClockSvr + MySQL + absensi_bridge.py di VPS lama).
 *
 * Dua pendengar terpisah:
 *  1. Penerima mesin finger (publik, ADMS_PORT, mis. 8081). Hanya melayani protokol push
 *     iClock/ADMS (/iclock/cdata, /iclock/getrequest, /iclock/devicecmd). Semua scan disimpan
 *     ke PostgreSQL (tabel adms_scan). Mesin yang belum disetujui tetap dicatat (scan-nya tidak
 *     hilang), tetapi scan-nya baru dipakai Shigeru HR setelah mesin disetujui Admin.
 *  2. Bridge (hanya 127.0.0.1, ADMS_BRIDGE_PORT, mis. 8899). Melayani /ping dan /scan dengan
 *     format yang sama seperti absensi_bridge.py lama, supaya Code.gs tidak perlu diubah.
 */
const http = require('http');
const express = require('express');

const RE_WAKTU = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/;
const RE_TANGGAL = /^\d{4}-\d{2}-\d{2}$/;
const RE_SN = /^[A-Za-z0-9_-]{3,40}$/;
const MAKS_MESIN_BELUM_DISETUJUI = 100;

// ---------------------------------------------------------------- parser (tanpa database)

/** "2026-12-10 8:05" / "2026-12-10T08:05:09" -> "2026-12-10 08:05:09"; null bila tidak valid. */
function normWaktu(s) {
  const m = RE_WAKTU.exec(String(s || '').trim());
  if (!m) return null;
  const [, y, mo, d, h, mi, se] = m;
  if (+mo < 1 || +mo > 12 || +d < 1 || +d > 31 || +h > 23 || +mi > 59 || +(se || 0) > 59) return null;
  const p2 = (v) => String(v).padStart(2, '0');
  return `${y}-${p2(mo)}-${p2(d)} ${p2(h)}:${mi}:${se || '00'}`;
}

/**
 * Baris ATTLOG: "PIN<TAB>YYYY-MM-DD HH:MM:SS<TAB>status<TAB>verify<TAB>workcode...".
 * Format yang sama dipakai file attlog hasil download USB mesin, jadi parser ini juga
 * dipakai untuk impor USB. Baris yang tidak bisa dibaca dilewati.
 */
function parseAttlog(text) {
  const out = [];
  String(text || '').split(/\r?\n/).forEach((line) => {
    if (!line.trim()) return;
    const f = line.split('\t').map((x) => x.trim());
    const pin = f[0];
    const waktu = normWaktu(f[1]);
    if (!pin || !/^[A-Za-z0-9]{1,24}$/.test(pin) || !waktu) return;
    out.push({ pin, waktu, status: toIntOrNull(f[2]), verify: toIntOrNull(f[3]) });
  });
  return out;
}

/** Baris "USER PIN=12<TAB>Name=Budi<TAB>..." -> [{pin, nama}]. Kolom lain (password, kartu) diabaikan. */
function parseUsers(text) {
  const out = [];
  String(text || '').split(/\r?\n/).forEach((line) => {
    const m = /^\s*USER\s+(.*)$/.exec(line);
    if (!m) return;
    const kv = {};
    m[1].split('\t').forEach((p) => {
      const i = p.indexOf('=');
      if (i > 0) kv[p.slice(0, i).trim()] = p.slice(i + 1).trim();
    });
    if (kv.PIN && /^[A-Za-z0-9]{1,24}$/.test(kv.PIN)) out.push({ pin: kv.PIN, nama: (kv.Name || '').slice(0, 100) });
  });
  return out;
}

/** Body /iclock/devicecmd: satu atau beberapa baris "ID=12&Return=0&CMD=DATA". */
function parseDeviceCmd(text) {
  return String(text || '').split(/\r?\n/).filter((l) => l.trim()).map((l) => {
    const p = new URLSearchParams(l.trim());
    return { id: Number(p.get('ID')), ret: p.get('Return'), cmd: p.get('CMD') || '' };
  }).filter((x) => Number.isInteger(x.id) && x.id > 0);
}

/** Jawaban handshake mesin (GET /iclock/cdata?SN=..&options=all). */
function handshakeText(sn, attlogStamp) {
  return [
    `GET OPTION FROM: ${sn}`,
    `ATTLOGStamp=${attlogStamp || 'None'}`,
    'OPERLOGStamp=9999',
    'ATTPHOTOStamp=9999',
    'ErrorDelay=60',
    'Delay=30',
    'TransTimes=00:00;14:05',
    'TransInterval=1',
    'TransFlag=TransData AttLog',
    'TimeZone=7',
    'Realtime=1',
    'Encrypt=None',
    '',
  ].join('\n');
}

function toIntOrNull(v) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : null;
}

function cleanSn(v) {
  const s = String(v || '').trim();
  return RE_SN.test(s) ? s : null;
}

function parseSnList(v) {
  return String(v || '').split(/[,;\s]+/).map((s) => s.trim()).filter(Boolean);
}

// ---------------------------------------------------------------- penyimpanan PostgreSQL

function createAdmsStore(pool) {
  const q = (sql, params) => pool.query(sql, params);

  async function init() {
    await q(`
      CREATE TABLE IF NOT EXISTS adms_device (
        sn            text PRIMARY KEY,
        alias         text NOT NULL DEFAULT '',
        approved      boolean NOT NULL DEFAULT false,
        attlog_stamp  text,
        info          text NOT NULL DEFAULT '',
        last_ip       text NOT NULL DEFAULT '',
        first_seen    timestamptz NOT NULL DEFAULT now(),
        last_seen     timestamptz NOT NULL DEFAULT now()
      )`);
    await q(`
      CREATE TABLE IF NOT EXISTS adms_scan (
        sn          text NOT NULL,
        pin         text NOT NULL,
        waktu       timestamp NOT NULL,
        status      integer,
        verify      integer,
        source      text NOT NULL DEFAULT 'push',
        received_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (sn, pin, waktu)
      )`);
    await q('CREATE INDEX IF NOT EXISTS adms_scan_waktu_idx ON adms_scan (waktu)');
    await q(`
      CREATE TABLE IF NOT EXISTS adms_user (
        sn    text NOT NULL,
        pin   text NOT NULL,
        nama  text NOT NULL DEFAULT '',
        PRIMARY KEY (sn, pin)
      )`);
    await q(`
      CREATE TABLE IF NOT EXISTS adms_command (
        id         serial PRIMARY KEY,
        sn         text NOT NULL,
        cmd        text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        sent_at    timestamptz,
        done_at    timestamptz,
        result     text
      )`);
  }

  async function getDevice(sn) {
    const { rows } = await q('SELECT * FROM adms_device WHERE sn = $1', [sn]);
    return rows[0] || null;
  }

  /** Catat mesin yang menghubungi server. Mesin baru dibatasi jumlahnya supaya tabel tidak dibanjiri SN palsu. */
  async function touchDevice(sn, ip, info) {
    const ada = await getDevice(sn);
    if (!ada) {
      const { rows } = await q('SELECT count(*)::int AS n FROM adms_device WHERE NOT approved');
      if (rows[0].n >= MAKS_MESIN_BELUM_DISETUJUI) return null;
      await q('INSERT INTO adms_device (sn, last_ip, info) VALUES ($1, $2, $3) ON CONFLICT (sn) DO NOTHING', [sn, ip || '', info || '']);
      return { ...(await getDevice(sn)), baru: true };
    }
    await q(`UPDATE adms_device SET last_seen = now(), last_ip = $2, info = CASE WHEN $3 = '' THEN info ELSE $3 END WHERE sn = $1`,
      [sn, ip || '', info || '']);
    return ada;
  }

  async function setStamp(sn, stamp) {
    await q('UPDATE adms_device SET attlog_stamp = $2 WHERE sn = $1', [sn, stamp]);
  }

  /** Simpan scan; scan yang sudah ada (sn, pin, waktu sama) dilewati. Kembalikan jumlah scan baru. */
  async function insertScans(sn, scans, source) {
    let baru = 0;
    for (let i = 0; i < scans.length; i += 500) {
      const part = scans.slice(i, i + 500);
      const vals = [];
      const params = [];
      part.forEach((s, j) => {
        const b = j * 6;
        vals.push(`($${b + 1}, $${b + 2}, $${b + 3}::timestamp, $${b + 4}, $${b + 5}, $${b + 6})`);
        params.push(sn, s.pin, s.waktu, s.status, s.verify, source || 'push');
      });
      const r = await q(`INSERT INTO adms_scan (sn, pin, waktu, status, verify, source) VALUES ${vals.join(',')}
                         ON CONFLICT (sn, pin, waktu) DO NOTHING`, params);
      baru += r.rowCount;
    }
    return baru;
  }

  async function upsertUsers(sn, users) {
    for (const u of users) {
      await q(`INSERT INTO adms_user (sn, pin, nama) VALUES ($1, $2, $3)
               ON CONFLICT (sn, pin) DO UPDATE SET nama = EXCLUDED.nama`, [sn, u.pin, u.nama]);
    }
  }

  /** Ambil satu perintah yang belum dikirim ke mesin, lalu tandai terkirim. */
  async function nextCommand(sn) {
    const { rows } = await q(`
      UPDATE adms_command SET sent_at = now()
       WHERE id = (SELECT id FROM adms_command WHERE sn = $1 AND sent_at IS NULL ORDER BY id LIMIT 1)
       RETURNING id, cmd`, [sn]);
    return rows[0] || null;
  }

  async function completeCommand(sn, id, result) {
    await q('UPDATE adms_command SET done_at = now(), result = $3 WHERE sn = $1 AND id = $2', [sn, id, result]);
  }

  async function addCommand(sn, cmd) {
    const { rows } = await q('INSERT INTO adms_command (sn, cmd) VALUES ($1, $2) RETURNING id', [sn, cmd]);
    return rows[0].id;
  }

  async function approve(sn, alias) {
    const r = await q(`INSERT INTO adms_device (sn, alias, approved) VALUES ($1, $2, true)
                       ON CONFLICT (sn) DO UPDATE SET approved = true,
                         alias = CASE WHEN $2 = '' THEN adms_device.alias ELSE $2 END`, [sn, alias || '']);
    return r.rowCount;
  }

  async function revoke(sn) {
    const r = await q('UPDATE adms_device SET approved = false WHERE sn = $1', [sn]);
    return r.rowCount;
  }

  async function listDevices() {
    const { rows } = await q(`
      SELECT d.sn, d.alias, d.approved, d.attlog_stamp, d.info, d.last_ip,
             to_char(d.first_seen AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM-DD HH24:MI') AS first_seen,
             to_char(d.last_seen AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM-DD HH24:MI') AS last_seen,
             (SELECT count(*)::int FROM adms_scan s WHERE s.sn = d.sn) AS jumlah_scan,
             (SELECT to_char(min(waktu), 'YYYY-MM-DD HH24:MI') FROM adms_scan s WHERE s.sn = d.sn) AS scan_pertama,
             (SELECT to_char(max(waktu), 'YYYY-MM-DD HH24:MI') FROM adms_scan s WHERE s.sn = d.sn) AS scan_terakhir,
             (SELECT count(*)::int FROM adms_command c WHERE c.sn = d.sn AND c.sent_at IS NULL) AS perintah_antre
        FROM adms_device d ORDER BY d.approved DESC, d.alias, d.sn`);
    return rows;
  }

  /** Scan dari mesin yang sudah disetujui, dalam rentang tanggal (inklusif). */
  async function scansBetween(mulai, selesai) {
    const { rows } = await q(`
      SELECT s.pin AS employee_id, COALESCE(u.nama, '') AS nama,
             to_char(s.waktu, 'YYYY-MM-DD HH24:MI:SS') AS waktu,
             CASE WHEN d.alias <> '' THEN d.alias ELSE d.sn END AS mesin
        FROM adms_scan s
        JOIN adms_device d ON d.sn = s.sn AND d.approved
        LEFT JOIN adms_user u ON u.sn = s.sn AND u.pin = s.pin
       WHERE s.waktu >= $1::date AND s.waktu < ($2::date + 1)
       ORDER BY s.pin, s.waktu`, [mulai, selesai]);
    return rows;
  }

  return { init, getDevice, touchDevice, setStamp, insertScans, upsertUsers, nextCommand, completeCommand,
    addCommand, approve, revoke, listDevices, scansBetween };
}

// ---------------------------------------------------------------- aplikasi HTTP

const kirimTeks = (res, status, text) => res.status(status).type('text/plain').send(text);

/** Penerima protokol push iClock/ADMS dari mesin finger. */
function createReceiverApp({ store, log = console }) {
  const app = express();
  app.disable('x-powered-by');
  app.disable('etag');
  // Mesin mengirim text/plain (atau tanpa Content-Type); foto absensi bisa beberapa MB.
  app.use('/iclock', express.raw({ type: () => true, limit: '20mb' }));

  const bodyText = (req) => (Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '');
  const ipOf = (req) => String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');

  // Semua handler: SN wajib valid dan mesin dicatat (tanpa SN = bukan mesin, tolak).
  const withDevice = (handler) => async (req, res) => {
    const sn = cleanSn(req.query.SN);
    if (!sn) return kirimTeks(res, 400, 'ERROR');
    try {
      const dev = await store.touchDevice(sn, ipOf(req), typeof req.query.INFO === 'string' ? req.query.INFO.slice(0, 300) : '');
      if (!dev) return kirimTeks(res, 403, 'ERROR');
      if (dev.baru) log.log(`[ADMS] Mesin baru menghubungi server: SN ${sn} dari ${ipOf(req)}. Setujui dengan: node --env-file=.env scripts/adms.js approve ${sn} "Nama Toko"`);
      await handler(req, res, sn, dev);
    } catch (err) {
      log.error('[ADMS] Error', req.method, req.path, 'SN', sn + ':', err && err.message);
      kirimTeks(res, 500, 'ERROR');
    }
  };

  const route = (name) => new RegExp(`^/iclock/${name}(\\.aspx)?$`, 'i');

  app.get(route('cdata'), withDevice(async (req, res, sn, dev) => {
    kirimTeks(res, 200, handshakeText(sn, dev.attlog_stamp));
  }));

  app.post(route('cdata'), withDevice(async (req, res, sn, dev) => {
    const table = String(req.query.table || '').toUpperCase();
    const text = bodyText(req);
    if (table === 'ATTLOG') {
      const scans = parseAttlog(text);
      const baru = await store.insertScans(sn, scans, 'push');
      const stamp = String(req.query.Stamp || '').trim();
      if (/^\d{1,20}$/.test(stamp)) await store.setStamp(sn, stamp);
      log.log(`[ADMS] ${dev.alias || sn}: ${scans.length} scan diterima, ${baru} baru${dev.approved ? '' : ' (mesin BELUM disetujui)'}.`);
      return kirimTeks(res, 200, `OK: ${scans.length}`);
    }
    const users = parseUsers(text);
    if (users.length) await store.upsertUsers(sn, users);
    // OPERLOG, ATTPHOTO, options, dll.: diterima tetapi tidak disimpan.
    kirimTeks(res, 200, 'OK');
  }));

  app.all(route('fdata'), withDevice(async (req, res) => kirimTeks(res, 200, 'OK')));

  app.get(route('getrequest'), withDevice(async (req, res, sn) => {
    const cmd = await store.nextCommand(sn);
    if (cmd) {
      log.log(`[ADMS] Kirim perintah ke ${sn}: C:${cmd.id}:${cmd.cmd}`);
      return kirimTeks(res, 200, `C:${cmd.id}:${cmd.cmd}\n`);
    }
    kirimTeks(res, 200, 'OK');
  }));

  app.post(route('devicecmd'), withDevice(async (req, res, sn) => {
    for (const r of parseDeviceCmd(bodyText(req))) {
      await store.completeCommand(sn, r.id, `Return=${r.ret} CMD=${r.cmd}`);
      log.log(`[ADMS] ${sn} menjawab perintah ${r.id}: Return=${r.ret}`);
    }
    kirimTeks(res, 200, 'OK');
  }));

  app.get(route('ping'), withDevice(async (req, res) => kirimTeks(res, 200, 'OK')));

  // Selain jalur /iclock tidak ada apa-apa di port ini.
  app.use((req, res) => kirimTeks(res, 404, 'Not Found'));
  return app;
}

/** Bridge lokal untuk Code.gs: format sama seperti absensi_bridge.py lama. */
function createBridgeApp({ store, key }) {
  const app = express();
  app.disable('x-powered-by');
  const cekKey = (req, res, next) => {
    if (!key || String(req.query.key || '') !== key) return res.status(401).json({ ok: false, error: 'key salah' });
    next();
  };
  app.get('/ping', cekKey, (req, res) => res.json({ ok: true, server: 'shigeru-hr-adms' }));
  app.get('/scan', cekKey, async (req, res) => {
    const mulai = String(req.query.mulai || '');
    const selesai = String(req.query.selesai || '');
    if (!RE_TANGGAL.test(mulai) || !RE_TANGGAL.test(selesai)) {
      return res.status(400).json({ ok: false, error: 'mulai/selesai harus yyyy-MM-dd' });
    }
    try {
      res.json({ ok: true, data: await store.scansBetween(mulai, selesai) });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });
  app.use((req, res) => res.status(404).json({ ok: false }));
  return app;
}

// ---------------------------------------------------------------- start dari server/index.js

/**
 * Nyalakan server ADMS bila ADMS_PORT diisi. Kembalikan fungsi untuk menutupnya.
 * ADMS_ALLOWED_SN (opsional): daftar SN dipisah koma yang otomatis disetujui saat start.
 */
async function startAdms({ pool, env = process.env, log = console }) {
  const port = Number(env.ADMS_PORT) || 0;
  if (!port) return async () => {};

  const store = createAdmsStore(pool);
  await store.init();
  for (const sn of parseSnList(env.ADMS_ALLOWED_SN)) {
    if (cleanSn(sn)) await store.approve(sn, '');
  }

  const servers = [];
  const listen = (app, p, host, label) => new Promise((resolve, reject) => {
    const srv = http.createServer(app);
    // Mesin lama kadang lambat mengirim; jangan putus terlalu cepat, tapi jangan juga ditahan selamanya.
    srv.requestTimeout = 120000;
    srv.headersTimeout = 30000;
    srv.once('error', reject);
    srv.listen(p, host, () => { log.log(`${label} berjalan di ${host}:${p}.`); servers.push(srv); resolve(); });
  });

  await listen(createReceiverApp({ store, log }), port, env.ADMS_HOST || '0.0.0.0', 'Penerima mesin ADMS');
  const bridgePort = Number(env.ADMS_BRIDGE_PORT) || 0;
  if (bridgePort) {
    if (!env.ADMS_BRIDGE_KEY) log.warn('PERINGATAN: ADMS_BRIDGE_KEY kosong; bridge /scan akan menolak semua permintaan.');
    await listen(createBridgeApp({ store, key: env.ADMS_BRIDGE_KEY }), bridgePort, '127.0.0.1', 'Bridge ADMS (lokal)');
  }
  return async () => {
    await Promise.all(servers.map((s) => new Promise((r) => { s.close(() => r()); s.closeAllConnections(); })));
  };
}

module.exports = {
  normWaktu, parseAttlog, parseUsers, parseDeviceCmd, handshakeText, cleanSn, parseSnList,
  createAdmsStore, createReceiverApp, createBridgeApp, startAdms,
};
