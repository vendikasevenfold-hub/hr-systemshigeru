'use strict';
/**
 * Server ADMS (pengganti iClockSvr + MySQL + absensi_bridge.py di VPS lama).
 *
 * Dua pendengar terpisah:
 *  1. Penerima mesin finger (publik, ADMS_PORT, mis. 8081). Hanya melayani protokol push
 *     iClock/ADMS (/iclock/cdata, /iclock/getrequest, /iclock/devicecmd, /iclock/querydata).
 *     - Scan absensi disimpan ke adms_scan. Mesin yang belum disetujui tetap dicatat (scan-nya
 *       tidak hilang), tetapi baru dipakai Shigeru HR setelah mesin disetujui.
 *     - Data user (PIN, nama, hak akses, kartu) dan template sidik jari dari mesin yang SUDAH
 *       disetujui disalin ke adms_user / adms_fp, untuk fitur transfer karyawan antar mesin.
 *     - Perintah ke mesin (kirim/hapus user, ubah hak akses, minta data) diantrekan di
 *       adms_command dan diambil mesin lewat /iclock/getrequest.
 *  2. Bridge (hanya 127.0.0.1, ADMS_BRIDGE_PORT, mis. 8899). Melayani /ping dan /scan dengan
 *     format yang sama seperti absensi_bridge.py lama, supaya Code.gs tidak perlu diubah.
 *
 * Template sidik jari = data biometrik. Tidak pernah dikirim ke browser; hanya dipakai untuk
 * dikirim ke mesin lain saat transfer.
 */
const http = require('http');
const express = require('express');

const RE_WAKTU = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/;
const RE_TANGGAL = /^\d{4}-\d{2}-\d{2}$/;
const RE_SN = /^[A-Za-z0-9_-]{3,40}$/;
const RE_PIN = /^[A-Za-z0-9]{1,24}$/;
const MAKS_MESIN_BELUM_DISETUJUI = 100;
/** Perintah yang tidak dijawab mesin lewat /iclock/devicecmd (mesin langsung tersambung ulang). */
const TANPA_JAWABAN = /^(CHECK|REBOOT)$/;

/** Cara verifikasi scan (kolom verify ATTLOG). Kode bisa sedikit berbeda menurut firmware. */
const VERIFIKASI = { 0: 'Password', 1: 'Sidik jari', 2: 'Kartu', 3: 'Password', 4: 'Kartu', 15: 'Wajah' };

/** Hak akses di mesin (kolom Pri pada protokol ZK). */
const PRIVILEGE = { 0: 'Karyawan biasa', 2: 'Pendaftar', 6: 'Admin', 14: 'Super Admin' };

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
    if (!pin || !RE_PIN.test(pin) || !waktu) return;
    out.push({ pin, waktu, status: toIntOrNull(f[2]), verify: toIntOrNull(f[3]) });
  });
  return out;
}

/**
 * Data user & sidik jari yang dikirim mesin. Mendukung beberapa format firmware:
 *   USER PIN=1<TAB>Name=Budi<TAB>Pri=0<TAB>Passwd=<TAB>Card=123<TAB>...      (OPERLOG lama)
 *   FP PIN=1<TAB>FID=6<TAB>Size=1024<TAB>Valid=1<TAB>TMP=<base64>              (OPERLOG lama)
 *   user uid=1<TAB>cardno=<TAB>pin=1<TAB>name=Budi<TAB>privilege=0 ...          (querydata baru)
 *   templatev10 pin=1<TAB>fingerid=6<TAB>size=..<TAB>valid=1<TAB>template=..    (querydata baru)
 *   BIODATA Pin=1<TAB>No=6<TAB>Type=1<TAB>Valid=1<TAB>Tmp=..                    (Type 1 = sidik jari)
 * Password user sengaja tidak disimpan.
 */
function parseUserRecords(text) {
  const users = [];
  const fps = [];
  String(text || '').split(/\r?\n/).forEach((raw) => {
    const line = raw.replace(/^\s+/, '');
    const sp = line.search(/[ \t]/);
    if (sp < 1) return;
    const type = line.slice(0, sp).toUpperCase();
    const kv = {};
    line.slice(sp + 1).split('\t').forEach((p) => {
      const i = p.indexOf('=');
      if (i > 0) kv[p.slice(0, i).trim().toLowerCase()] = p.slice(i + 1).trim();
    });
    const pin = kv.pin;
    if (!pin || !RE_PIN.test(pin)) return;
    if (type === 'USER') {
      users.push({
        pin,
        nama: bersihkanTeks(kv.name || '').slice(0, 100),
        pri: toIntOrNull(kv.pri !== undefined ? kv.pri : kv.privilege) || 0,
        card: (kv.card !== undefined ? kv.card : kv.cardno || '').replace(/[^0-9A-Za-z]/g, '').slice(0, 30),
      });
      return;
    }
    let fid, tmp;
    if (type === 'FP' || type === 'FINGERTMP') { fid = kv.fid; tmp = kv.tmp; }
    else if (type === 'TEMPLATEV10') { fid = kv.fingerid; tmp = kv.template; }
    else if (type === 'BIODATA' && String(kv.type) === '1') { fid = kv.no; tmp = kv.tmp; }
    else return;
    const f = toIntOrNull(fid);
    if (f === null || f < 0 || f > 9 || !tmp || !/^[A-Za-z0-9+/=]+$/.test(tmp)) return;
    fps.push({ pin, fid: f, size: toIntOrNull(kv.size) || tmp.length, valid: toIntOrNull(kv.valid) === 0 ? 0 : 1, tmp });
  });
  return { users, fps };
}

/** Kompatibel versi lama: hanya PIN + nama. */
function parseUsers(text) {
  return parseUserRecords(text).users.map((u) => ({ pin: u.pin, nama: u.nama }));
}

/** Body /iclock/devicecmd: satu atau beberapa baris "ID=12&Return=0&CMD=DATA". */
function parseDeviceCmd(text) {
  return String(text || '').split(/\r?\n/).filter((l) => l.trim()).map((l) => {
    const p = new URLSearchParams(l.trim());
    return { id: Number(p.get('ID')), ret: p.get('Return'), cmd: p.get('CMD') || '' };
  }).filter((x) => Number.isInteger(x.id) && x.id > 0);
}

/** Jawaban handshake mesin (GET /iclock/cdata?SN=..&options=all). */
/** Zona waktu yang didukung (jam terhadap UTC). Mesin menyetel jamnya dari server memakai TimeZone ini. */
const ZONA_WAKTU = { 7: 'WIB', 8: 'WITA', 9: 'WIT' };
const zonaValid = (z) => (Object.prototype.hasOwnProperty.call(ZONA_WAKTU, Number(z)) ? Number(z) : 7);

function handshakeText(sn, attlogStamp, operlogStamp, zona) {
  return [
    `GET OPTION FROM: ${sn}`,
    `ATTLOGStamp=${attlogStamp || 'None'}`,
    `OPERLOGStamp=${operlogStamp || 'None'}`,
    'ATTPHOTOStamp=9999',
    'ErrorDelay=60',
    'Delay=10',
    'TransTimes=00:00;14:05',
    'TransInterval=1',
    'TransFlag=TransData AttLog OpLog EnrollUser ChgUser EnrollFP ChgFP',
    `TimeZone=${zonaValid(zona)}`,
    'Realtime=1',
    'Encrypt=None',
    '',
  ].join('\n');
}

/** Firmware yang mengirim pushver >= 2 memakai perintah "DATA UPDATE ..."; firmware lama "DATA USER ...". */
function protokolBaru(pushver) {
  const v = parseFloat(String(pushver || ''));
  return Number.isFinite(v) && v >= 2;
}

const bersihkanTeks = (s) => String(s || '').replace(/[\t\r\n]/g, ' ').trim();

/** Teks perintah untuk mesin. `dev` minimal { pushver }. */
const perintah = {
  userUpsert(dev, u) {
    const f = `PIN=${u.pin}\tName=${bersihkanTeks(u.nama).slice(0, 24)}\tPri=${Number(u.pri) || 0}\tPasswd=\tCard=${u.card || ''}\tGrp=1\tTZ=0000000100000000`;
    return protokolBaru(dev.pushver) ? `DATA UPDATE USERINFO ${f}\tVerify=0\tViceCard=` : `DATA USER ${f}`;
  },
  fpUpsert(dev, fp) {
    const f = `PIN=${fp.pin}\tFID=${fp.fid}\tSize=${fp.size}\tValid=${fp.valid}\tTMP=${fp.tmp}`;
    return protokolBaru(dev.pushver) ? `DATA UPDATE FINGERTMP ${f}` : `DATA FP ${f}`;
  },
  userDelete(dev, pin) {
    return protokolBaru(dev.pushver) ? `DATA DELETE USERINFO PIN=${pin}` : `DATA DEL_USER PIN=${pin}`;
  },
};

function toIntOrNull(v) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : null;
}

function cleanSn(v) {
  const s = String(v || '').trim();
  return RE_SN.test(s) ? s : null;
}

function cleanPin(v) {
  const s = String(v || '').trim();
  return RE_PIN.test(s) ? s : null;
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
    await q(`ALTER TABLE adms_device ADD COLUMN IF NOT EXISTS operlog_stamp text`);
    await q(`ALTER TABLE adms_device ADD COLUMN IF NOT EXISTS pushver text NOT NULL DEFAULT ''`);
    await q(`ALTER TABLE adms_device ADD COLUMN IF NOT EXISTS kode_lokasi text NOT NULL DEFAULT ''`);
    // Zona waktu mesin (7 WIB, 8 WITA, 9 WIT). zona_terkirim = zona yang terakhir dikirim di handshake,
    // zona_dikirim_at = kapan zona baru pertama kali dikirim (batas koreksi scan lama).
    await q(`ALTER TABLE adms_device ADD COLUMN IF NOT EXISTS zona_waktu integer NOT NULL DEFAULT 7`);
    await q(`ALTER TABLE adms_device ADD COLUMN IF NOT EXISTS zona_terkirim integer`);
    await q(`ALTER TABLE adms_device ADD COLUMN IF NOT EXISTS zona_dikirim_at timestamptz`);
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
    await q(`ALTER TABLE adms_user ADD COLUMN IF NOT EXISTS pri integer NOT NULL DEFAULT 0`);
    await q(`ALTER TABLE adms_user ADD COLUMN IF NOT EXISTS card text NOT NULL DEFAULT ''`);
    await q(`ALTER TABLE adms_user ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now()`);
    await q(`
      CREATE TABLE IF NOT EXISTS adms_fp (
        sn         text NOT NULL,
        pin        text NOT NULL,
        fid        integer NOT NULL,
        size       integer NOT NULL DEFAULT 0,
        valid      integer NOT NULL DEFAULT 1,
        tmp        text NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (sn, pin, fid)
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
    await q(`ALTER TABLE adms_command ADD COLUMN IF NOT EXISTS meta jsonb`);
    await q(`ALTER TABLE adms_command ADD COLUMN IF NOT EXISTS depends_on integer[]`);
    await q(`ALTER TABLE adms_command ADD COLUMN IF NOT EXISTS result_code integer`);
    await q(`ALTER TABLE adms_command ADD COLUMN IF NOT EXISTS created_by text NOT NULL DEFAULT ''`);
    await q(`ALTER TABLE adms_command ADD COLUMN IF NOT EXISTS cancelled_at timestamptz`);
    // CHECK lama yang terlanjur menunggu jawaban (mesin memang tidak menjawab CHECK)
    await q(`UPDATE adms_command SET done_at = sent_at, result_code = 0,
               result = 'Terkirim (mesin tidak mengirim jawaban untuk perintah ini)'
             WHERE cmd = 'CHECK' AND sent_at IS NOT NULL AND done_at IS NULL`);
    await q('CREATE INDEX IF NOT EXISTS adms_command_antre_idx ON adms_command (sn, id) WHERE sent_at IS NULL AND cancelled_at IS NULL');
  }

  async function getDevice(sn) {
    const { rows } = await q('SELECT * FROM adms_device WHERE sn = $1', [sn]);
    return rows[0] || null;
  }

  /** Catat mesin yang menghubungi server. Mesin baru dibatasi jumlahnya supaya tabel tidak dibanjiri SN palsu. */
  async function touchDevice(sn, ip, info, pushver) {
    const ada = await getDevice(sn);
    if (!ada) {
      const { rows } = await q('SELECT count(*)::int AS n FROM adms_device WHERE NOT approved');
      if (rows[0].n >= MAKS_MESIN_BELUM_DISETUJUI) return null;
      await q('INSERT INTO adms_device (sn, last_ip, info, pushver) VALUES ($1, $2, $3, $4) ON CONFLICT (sn) DO NOTHING',
        [sn, ip || '', info || '', pushver || '']);
      return { ...(await getDevice(sn)), baru: true };
    }
    await q(`UPDATE adms_device SET last_seen = now(), last_ip = $2,
               info = CASE WHEN $3 = '' THEN info ELSE $3 END,
               pushver = CASE WHEN $4 = '' THEN pushver ELSE $4 END
             WHERE sn = $1`, [sn, ip || '', info || '', pushver || '']);
    return { ...ada, pushver: pushver || ada.pushver };
  }

  async function setStamp(sn, stamp) {
    await q('UPDATE adms_device SET attlog_stamp = $2 WHERE sn = $1', [sn, stamp]);
  }

  async function setOperStamp(sn, stamp) {
    await q('UPDATE adms_device SET operlog_stamp = $2 WHERE sn = $1', [sn, stamp]);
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
      if (u.pri === undefined) {
        await q(`INSERT INTO adms_user (sn, pin, nama) VALUES ($1, $2, $3)
                 ON CONFLICT (sn, pin) DO UPDATE SET nama = EXCLUDED.nama, updated_at = now()`, [sn, u.pin, u.nama]);
      } else {
        await q(`INSERT INTO adms_user (sn, pin, nama, pri, card) VALUES ($1, $2, $3, $4, $5)
                 ON CONFLICT (sn, pin) DO UPDATE SET nama = EXCLUDED.nama, pri = EXCLUDED.pri, card = EXCLUDED.card, updated_at = now()`,
          [sn, u.pin, u.nama, u.pri, u.card || '']);
      }
    }
  }

  async function upsertFps(sn, fps) {
    for (const f of fps) {
      await q(`INSERT INTO adms_fp (sn, pin, fid, size, valid, tmp) VALUES ($1, $2, $3, $4, $5, $6)
               ON CONFLICT (sn, pin, fid) DO UPDATE SET size = EXCLUDED.size, valid = EXCLUDED.valid, tmp = EXCLUDED.tmp, updated_at = now()`,
        [sn, f.pin, f.fid, f.size, f.valid, f.tmp]);
    }
  }

  async function getUser(sn, pin) {
    const { rows } = await q('SELECT pin, nama, pri, card FROM adms_user WHERE sn = $1 AND pin = $2', [sn, pin]);
    return rows[0] || null;
  }

  async function getFps(sn, pin) {
    const { rows } = await q('SELECT pin, fid, size, valid, tmp FROM adms_fp WHERE sn = $1 AND pin = $2 ORDER BY fid', [sn, pin]);
    return rows;
  }

  /** Daftar user di 1 mesin (tanpa template sidik jari). */
  async function listUsers(sn) {
    const { rows } = await q(`
      SELECT u.pin, u.nama, u.pri, (u.card <> '') AS ada_kartu,
             (SELECT count(*)::int FROM adms_fp f WHERE f.sn = u.sn AND f.pin = u.pin) AS jumlah_sidik_jari,
             to_char(u.updated_at AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM-DD HH24:MI') AS diperbarui
        FROM adms_user u WHERE u.sn = $1
       ORDER BY CASE WHEN u.pin ~ '^[0-9]+$' THEN lpad(u.pin, 24, '0') ELSE u.pin END`, [sn]);
    return rows;
  }

  /** Hapus salinan data user mesin di server (sebelum minta data ulang). Data di mesin tidak tersentuh. */
  async function clearUserMirror(sn) {
    await q('DELETE FROM adms_fp WHERE sn = $1', [sn]);
    await q('DELETE FROM adms_user WHERE sn = $1', [sn]);
  }

  /**
   * Ambil perintah yang siap dikirim ke mesin (belum dikirim, tidak dibatalkan, dan semua
   * perintah yang ditunggu sudah berhasil), lalu tandai terkirim. Teks perintah sidik jari
   * dibuat saat dikirim dari adms_fp, supaya template tidak tersimpan dua kali.
   */
  async function nextCommands(sn, max) {
    const dev = (await getDevice(sn)) || { pushver: '' };
    const { rows } = await q(`
      SELECT c.id, c.cmd, c.meta FROM adms_command c
       WHERE c.sn = $1 AND c.sent_at IS NULL AND c.cancelled_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM adms_command d
                          WHERE d.id = ANY(COALESCE(c.depends_on, '{}'::integer[])) AND d.result_code IS DISTINCT FROM 0)
       ORDER BY c.id LIMIT $2`, [sn, Math.max(1, max || 1)]);
    const out = [];
    for (const c of rows) {
      let text = c.cmd;
      if (c.meta && c.meta.action === 'fp_upsert') {
        const fp = (await getFps(c.meta.from_sn, c.meta.pin)).find((x) => x.fid === c.meta.fid);
        if (!fp) {
          await q(`UPDATE adms_command SET sent_at = now(), done_at = now(), result_code = -999,
                     result = 'Template sidik jari sumber sudah tidak ada di server' WHERE id = $1`, [c.id]);
          continue;
        }
        text = perintah.fpUpsert(dev, fp);
      }
      if (TANPA_JAWABAN.test(text)) {
        // Mesin langsung tersambung ulang tanpa mengirim jawaban; anggap selesai saat terkirim.
        await q(`UPDATE adms_command SET sent_at = now(), done_at = now(), result_code = 0,
                   result = 'Terkirim (mesin tidak mengirim jawaban untuk perintah ini)' WHERE id = $1`, [c.id]);
      } else {
        await q('UPDATE adms_command SET sent_at = now() WHERE id = $1', [c.id]);
      }
      out.push({ id: c.id, cmd: text });
    }
    return out;
  }

  /** Kompatibel versi lama: satu perintah. */
  async function nextCommand(sn) {
    return (await nextCommands(sn, 1))[0] || null;
  }

  /** Mesin menjawab perintah. Kalau berhasil (Return=0), salinan data di server ikut diperbarui. */
  async function completeCommand(sn, id, result, code) {
    const { rows } = await q(`UPDATE adms_command SET done_at = now(), result = $3, result_code = $4
                               WHERE sn = $1 AND id = $2 RETURNING meta`, [sn, id, result, code === undefined ? null : code]);
    const meta = rows[0] && rows[0].meta;
    if (!meta || code !== 0) return;
    if (meta.action === 'user_upsert') {
      await upsertUsers(sn, [{ pin: meta.pin, nama: meta.nama || '', pri: Number(meta.pri) || 0, card: meta.card || '' }]);
    } else if (meta.action === 'fp_upsert') {
      const fp = (await getFps(meta.from_sn, meta.pin)).find((x) => x.fid === meta.fid);
      if (fp) await upsertFps(sn, [fp]);
    } else if (meta.action === 'user_delete') {
      await q('DELETE FROM adms_fp WHERE sn = $1 AND pin = $2', [sn, meta.pin]);
      await q('DELETE FROM adms_user WHERE sn = $1 AND pin = $2', [sn, meta.pin]);
    }
  }

  async function addCommand(sn, cmd, opts) {
    const o = opts || {};
    const { rows } = await q(`INSERT INTO adms_command (sn, cmd, meta, depends_on, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [sn, cmd, o.meta ? JSON.stringify(o.meta) : null, o.dependsOn && o.dependsOn.length ? o.dependsOn : null, o.by || '']);
    return rows[0].id;
  }

  async function cancelCommand(id) {
    const r = await q(`UPDATE adms_command SET cancelled_at = now() WHERE id = $1 AND sent_at IS NULL AND cancelled_at IS NULL`, [id]);
    return r.rowCount;
  }

  /** Kirim ulang perintah yang terkirim tapi belum/ gagal dijawab. */
  async function retryCommand(id) {
    const r = await q(`UPDATE adms_command SET sent_at = NULL, done_at = NULL, result = NULL, result_code = NULL, cancelled_at = NULL
                        WHERE id = $1 AND (done_at IS NULL OR result_code IS DISTINCT FROM 0)`, [id]);
    return r.rowCount;
  }

  async function listCommands(snList, limit) {
    const { rows } = await q(`
      SELECT c.id, c.sn, CASE WHEN d.alias <> '' THEN d.alias ELSE c.sn END AS mesin,
             CASE WHEN c.meta->>'action' = 'fp_upsert' THEN 'Kirim sidik jari PIN ' || (c.meta->>'pin') || ' jari ' || (c.meta->>'fid')
                  ELSE c.cmd END AS perintah,
             c.meta->>'label' AS label, c.created_by,
             to_char(c.created_at AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM-DD HH24:MI:SS') AS dibuat,
             to_char(c.sent_at AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM-DD HH24:MI:SS') AS dikirim,
             to_char(c.done_at AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM-DD HH24:MI:SS') AS selesai,
             c.result_code, c.result, (c.cancelled_at IS NOT NULL) AS dibatalkan,
             (c.depends_on IS NOT NULL) AS menunggu_perintah_lain
        FROM adms_command c LEFT JOIN adms_device d ON d.sn = c.sn
       WHERE ($1::text[] IS NULL OR c.sn = ANY($1))
       ORDER BY c.id DESC LIMIT $2`, [snList, Math.min(Math.max(Number(limit) || 100, 1), 500)]);
    return rows;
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

  async function updateDevice(sn, d) {
    const r = await q(`UPDATE adms_device SET alias = $2, kode_lokasi = $3, approved = $4,
                         zona_waktu = COALESCE($5, zona_waktu) WHERE sn = $1`,
      [sn, bersihkanTeks(d.alias).slice(0, 60), bersihkanTeks(d.kodeLokasi).slice(0, 30), !!d.approved,
        d.zonaWaktu === undefined ? null : zonaValid(d.zonaWaktu)]);
    return r.rowCount;
  }

  /** Dipanggil saat handshake: catat kapan zona baru pertama kali dikirim ke mesin. */
  async function catatZonaTerkirim(sn, zona) {
    await q(`UPDATE adms_device SET zona_terkirim = $2, zona_dikirim_at = now()
              WHERE sn = $1 AND COALESCE(zona_terkirim, 7) <> $2`, [sn, zona]);
  }

  /**
   * Koreksi scan yang tercatat saat jam mesin memakai zona lain (mis. mesin WITA yang tersetel WIB).
   * Hanya scan kiriman langsung (source 'push') pada rentang [dari, sampai) jam mesin yang digeser;
   * hasilnya ditandai source 'push-zona' supaya tidak tergeser dua kali. Scan impor USB tidak disentuh.
   * Mengembalikan { jumlah, contoh } ; bila jalankan=false hanya pratinjau.
   */
  async function geserJamScan(sn, dari, sampai, jam, jalankan) {
    const syarat = `sn = $1 AND source = 'push' AND waktu >= $2::timestamp AND waktu < $3::timestamp`;
    const { rows: [n] } = await q(`SELECT count(*)::int AS jumlah, min(waktu)::text AS pertama, max(waktu)::text AS terakhir
                                     FROM adms_scan WHERE ${syarat}`, [sn, dari, sampai]);
    const { rows: contoh } = await q(`SELECT pin, waktu::text AS sebelum, (waktu + make_interval(hours => $4))::text AS sesudah
                                        FROM adms_scan WHERE ${syarat} ORDER BY waktu LIMIT 5`, [sn, dari, sampai, jam]);
    if (!jalankan || !n.jumlah) return { ...n, contoh, digeser: 0 };
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      // Salin ke jam yang benar lalu hapus yang lama (aman dari bentrok kunci sn+pin+waktu).
      const ins = await client.query(`INSERT INTO adms_scan (sn, pin, waktu, status, verify, source, received_at)
          SELECT sn, pin, waktu + make_interval(hours => $4), status, verify, 'push-zona', received_at
            FROM adms_scan WHERE ${syarat}
          ON CONFLICT DO NOTHING`, [sn, dari, sampai, jam]);
      await client.query(`DELETE FROM adms_scan WHERE ${syarat}`, [sn, dari, sampai]);
      await client.query('COMMIT');
      return { ...n, contoh, digeser: ins.rowCount };
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }

  async function listDevices() {
    const { rows } = await q(`
      SELECT d.sn, d.alias, d.approved, d.attlog_stamp, d.operlog_stamp, d.info, d.last_ip, d.pushver, d.kode_lokasi, d.zona_waktu,
             to_char(d.first_seen AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM-DD HH24:MI') AS first_seen,
             to_char(d.last_seen AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM-DD HH24:MI') AS last_seen,
             (now() - d.last_seen < interval '3 minutes') AS online,
             (SELECT count(*)::int FROM adms_scan s WHERE s.sn = d.sn) AS jumlah_scan,
             (SELECT to_char(min(waktu), 'YYYY-MM-DD HH24:MI') FROM adms_scan s WHERE s.sn = d.sn) AS scan_pertama,
             (SELECT to_char(max(waktu), 'YYYY-MM-DD HH24:MI') FROM adms_scan s WHERE s.sn = d.sn) AS scan_terakhir,
             (SELECT count(*)::int FROM adms_user u WHERE u.sn = d.sn) AS jumlah_user,
             (SELECT count(*)::int FROM adms_fp f WHERE f.sn = d.sn) AS jumlah_sidik_jari,
             (SELECT count(*)::int FROM adms_command c WHERE c.sn = d.sn AND c.sent_at IS NULL AND c.cancelled_at IS NULL) AS perintah_antre
        FROM adms_device d ORDER BY d.approved DESC, d.alias, d.sn`);
    return rows;
  }

  /** Semua scan di 1 mesin pada rentang tanggal kalender (inklusif), beserta nama user di mesin. */
  async function scansMesin(sn, mulai, selesai) {
    const { rows } = await q(`
      SELECT s.pin, COALESCE(u.nama, '') AS nama, to_char(s.waktu, 'YYYY-MM-DD') AS tanggal,
             to_char(s.waktu, 'HH24:MI:SS') AS jam, s.verify, s.status, s.source
        FROM adms_scan s LEFT JOIN adms_user u ON u.sn = s.sn AND u.pin = s.pin
       WHERE s.sn = $1 AND s.waktu >= $2::date AND s.waktu < ($3::date + 1)
       ORDER BY s.pin, s.waktu`, [sn, mulai, selesai]);
    return rows;
  }
  const scansOnDate = (sn, tanggal) => scansMesin(sn, tanggal, tanggal);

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

  return { init, getDevice, touchDevice, setStamp, setOperStamp, insertScans, upsertUsers, upsertFps, getUser, getFps,
    listUsers, clearUserMirror, nextCommand, nextCommands, completeCommand, addCommand, cancelCommand, retryCommand,
    listCommands, approve, revoke, updateDevice, catatZonaTerkirim, geserJamScan, listDevices, scansMesin, scansOnDate, scansBetween };
}

// ---------------------------------------------------------------- operasi tingkat tinggi (dipakai web & CLI)

/** Minta mesin mengirim ulang seluruh log scan sejak `dari` (yyyy-MM-dd). */
async function antreTarikUlangScan(store, sn, dari, by) {
  await store.setStamp(sn, null);
  const now = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const sampai = `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())} 23:59:59`;
  await store.addCommand(sn, `DATA QUERY ATTLOG StartTime=${dari} 00:00:00\tEndTime=${sampai}`, { by, meta: { label: 'Tarik ulang scan' } });
  await store.addCommand(sn, 'CHECK', { by, meta: { label: 'Tarik ulang scan' } });
}

/**
 * Minta mesin mengirim seluruh data user & sidik jari. Salinan lama di server dihapus dulu,
 * supaya user yang sudah dihapus di mesin tidak tertinggal. Data di mesin tidak berubah.
 */
async function antreTarikUlangUser(store, sn, by) {
  await store.clearUserMirror(sn);
  await store.setOperStamp(sn, null);
  await store.addCommand(sn, 'DATA QUERY USERINFO', { by, meta: { label: 'Tarik data user' } });
  await store.addCommand(sn, 'DATA QUERY FINGERTMP', { by, meta: { label: 'Tarik data user' } });
  await store.addCommand(sn, 'CHECK', { by, meta: { label: 'Tarik data user' } });
}

/**
 * Salin / pindah karyawan dari mesin `dari` ke mesin-mesin `ke`.
 * mode "pindah": user di mesin asal baru dihapus setelah SEMUA mesin tujuan berhasil menerima.
 * `pri` opsional: hak akses di mesin tujuan (default sama dengan di mesin asal).
 */
async function antreTransfer(store, { dari, ke, pins, mode, pri, by }) {
  const asal = await store.getDevice(dari);
  if (!asal) throw new Error('Mesin asal tidak ditemukan.');
  const tujuan = [];
  for (const sn of ke) {
    if (sn === dari) continue;
    const d = await store.getDevice(sn);
    if (!d) throw new Error('Mesin tujuan tidak ditemukan: ' + sn);
    if (!d.approved) throw new Error('Mesin tujuan belum disetujui: ' + (d.alias || sn));
    tujuan.push(d);
  }
  if (!tujuan.length) throw new Error('Pilih minimal satu mesin tujuan selain mesin asal.');

  const hasil = { user: 0, sidikJari: 0, dilewati: [] };
  for (const pin of pins) {
    const u = await store.getUser(dari, pin);
    if (!u) { hasil.dilewati.push(pin); continue; }
    const fps = await store.getFps(dari, pin);
    const priBaru = pri === undefined || pri === null || pri === '' ? u.pri : Number(pri);
    const label = `${mode === 'pindah' ? 'Pindah' : 'Salin'} ${u.nama || pin} dari ${asal.alias || dari}`;
    const ids = [];
    for (const t of tujuan) {
      const userBaru = { pin, nama: u.nama, pri: priBaru, card: u.card };
      ids.push(await store.addCommand(t.sn, perintah.userUpsert(t, userBaru), {
        by, meta: { action: 'user_upsert', pin, nama: u.nama, pri: priBaru, card: u.card, from_sn: dari, label },
      }));
      for (const fp of fps) {
        ids.push(await store.addCommand(t.sn, 'DATA FP (template)', {
          by, meta: { action: 'fp_upsert', pin, fid: fp.fid, from_sn: dari, label },
        }));
      }
    }
    if (mode === 'pindah') {
      await store.addCommand(dari, perintah.userDelete(asal, pin), { by, dependsOn: ids, meta: { action: 'user_delete', pin, label } });
    }
    hasil.user++;
    hasil.sidikJari += fps.length;
  }
  return hasil;
}

/** Ubah hak akses 1 user di 1 mesin (kirim ulang data user dengan Pri baru). */
async function antreUbahHakAkses(store, sn, pin, pri, by) {
  if (!(String(pri) in PRIVILEGE)) throw new Error('Hak akses tidak dikenal.');
  const dev = await store.getDevice(sn);
  if (!dev) throw new Error('Mesin tidak ditemukan.');
  const u = await store.getUser(sn, pin);
  if (!u) throw new Error('User ' + pin + ' tidak ada di data mesin ini. Tarik data user dulu.');
  const userBaru = { pin, nama: u.nama, pri: Number(pri), card: u.card };
  return store.addCommand(sn, perintah.userUpsert(dev, userBaru), {
    by, meta: { action: 'user_upsert', pin, nama: u.nama, pri: Number(pri), card: u.card, label: `Hak akses ${u.nama || pin} -> ${PRIVILEGE[pri]}` },
  });
}

// ---------------------------------------------------------------- aplikasi HTTP

const kirimTeks = (res, status, text) => res.status(status).type('text/plain').send(text);

/** Penerima protokol push iClock/ADMS dari mesin finger. */
function createReceiverApp({ store, log = console, cmdPerPoll = 1 }) {
  const app = express();
  app.disable('x-powered-by');
  app.disable('etag');
  // Mesin mengirim text/plain (atau tanpa Content-Type); unggahan user + sidik jari bisa beberapa MB.
  app.use('/iclock', express.raw({ type: () => true, limit: '20mb' }));

  const bodyText = (req) => (Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '');
  const ipOf = (req) => String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  const qs = (req, name) => (typeof req.query[name] === 'string' ? req.query[name] : '');

  // Semua handler: SN wajib valid dan mesin dicatat (tanpa SN = bukan mesin, tolak).
  const withDevice = (handler) => async (req, res) => {
    const sn = cleanSn(req.query.SN);
    if (!sn) return kirimTeks(res, 400, 'ERROR');
    try {
      const pushver = qs(req, 'pushver').replace(/[^0-9.]/g, '').slice(0, 20);
      const dev = await store.touchDevice(sn, ipOf(req), qs(req, 'INFO').slice(0, 300), pushver);
      if (!dev) return kirimTeks(res, 403, 'ERROR');
      if (dev.baru) log.log(`[ADMS] Mesin baru menghubungi server: SN ${sn} dari ${ipOf(req)}. Setujui di menu Mesin ADMS.`);
      await handler(req, res, sn, dev);
    } catch (err) {
      log.error('[ADMS] Error', req.method, req.path, 'SN', sn + ':', err && err.message);
      kirimTeks(res, 500, 'ERROR');
    }
  };

  /** Simpan user & sidik jari dari mesin yang sudah disetujui. */
  const simpanDataUser = async (sn, dev, text) => {
    if (!dev.approved) return { users: 0, fps: 0 };
    const r = parseUserRecords(text);
    if (r.users.length) await store.upsertUsers(sn, r.users);
    if (r.fps.length) await store.upsertFps(sn, r.fps);
    if (r.users.length || r.fps.length) log.log(`[ADMS] ${dev.alias || sn}: ${r.users.length} user, ${r.fps.length} sidik jari diterima.`);
    return { users: r.users.length, fps: r.fps.length };
  };

  const route = (name) => new RegExp(`^/iclock/${name}(\\.aspx)?$`, 'i');

  app.get(route('cdata'), withDevice(async (req, res, sn, dev) => {
    // Mesin belum disetujui: jangan minta data user (OPERLOG) supaya sidik jari tidak dikirim sia-sia.
    const zona = zonaValid(dev.zona_waktu);
    if (zona !== (dev.zona_terkirim || 7)) {
      await store.catatZonaTerkirim(sn, zona);
      log.log(`[ADMS] ${dev.alias || sn}: zona waktu ${ZONA_WAKTU[zona]} (TimeZone=${zona}) dikirim ke mesin.`);
    }
    kirimTeks(res, 200, handshakeText(sn, dev.attlog_stamp, dev.approved ? dev.operlog_stamp : '9999', zona));
  }));

  app.post(route('cdata'), withDevice(async (req, res, sn, dev) => {
    const table = qs(req, 'table').toUpperCase();
    const text = bodyText(req);
    if (table === 'ATTLOG') {
      const scans = parseAttlog(text);
      const baru = await store.insertScans(sn, scans, 'push');
      const stamp = qs(req, 'Stamp').trim();
      if (/^\d{1,20}$/.test(stamp)) await store.setStamp(sn, stamp);
      log.log(`[ADMS] ${dev.alias || sn}: ${scans.length} scan diterima, ${baru} baru${dev.approved ? '' : ' (mesin BELUM disetujui)'}.`);
      return kirimTeks(res, 200, `OK: ${scans.length}`);
    }
    const r = await simpanDataUser(sn, dev, text);
    if (table === 'OPERLOG' && dev.approved) {
      const stamp = (qs(req, 'OpStamp') || qs(req, 'Stamp')).trim();
      if (/^\d{1,20}$/.test(stamp)) await store.setOperStamp(sn, stamp);
    }
    kirimTeks(res, 200, r.users + r.fps ? `OK: ${r.users + r.fps}` : 'OK');
  }));

  // Firmware baru mengirim hasil DATA QUERY lewat /iclock/querydata.
  app.post(route('querydata'), withDevice(async (req, res, sn, dev) => {
    await simpanDataUser(sn, dev, bodyText(req));
    kirimTeks(res, 200, 'OK');
  }));

  app.all(route('fdata'), withDevice(async (req, res) => kirimTeks(res, 200, 'OK')));

  app.get(route('getrequest'), withDevice(async (req, res, sn) => {
    const cmds = await store.nextCommands(sn, cmdPerPoll);
    if (cmds.length) {
      // Template sidik jari (data biometrik) tidak boleh masuk log.
      cmds.forEach((c) => log.log(`[ADMS] Kirim perintah ${c.id} ke ${sn}: ${c.cmd.replace(/TMP=\S+/g, 'TMP=(disembunyikan)').slice(0, 160)}`));
      return kirimTeks(res, 200, cmds.map((c) => `C:${c.id}:${c.cmd}`).join('\n') + '\n');
    }
    kirimTeks(res, 200, 'OK');
  }));

  app.post(route('devicecmd'), withDevice(async (req, res, sn) => {
    for (const r of parseDeviceCmd(bodyText(req))) {
      await store.completeCommand(sn, r.id, `Return=${r.ret} CMD=${r.cmd}`, toIntOrNull(r.ret));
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
  const kunci = String(key || '').trim();
  const app = express();
  app.disable('x-powered-by');
  const cekKey = (req, res, next) => {
    if (!kunci || String(req.query.key || '').trim() !== kunci) return res.status(401).json({ ok: false, error: 'key salah' });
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

// ---------------------------------------------------------------- start dari server/adms-worker.js

/**
 * Nyalakan server ADMS bila ADMS_PORT diisi. Kembalikan fungsi untuk menutupnya.
 * ADMS_ALLOWED_SN (opsional): daftar SN dipisah koma yang otomatis disetujui saat start.
 * ADMS_CMD_PER_POLL (opsional, default 1): jumlah perintah yang dikirim per tarikan mesin.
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

  const cmdPerPoll = Math.min(Math.max(Number(env.ADMS_CMD_PER_POLL) || 1, 1), 50);
  await listen(createReceiverApp({ store, log, cmdPerPoll }), port, env.ADMS_HOST || '0.0.0.0', 'Penerima mesin ADMS');
  const bridgePort = Number(env.ADMS_BRIDGE_PORT) || 0;
  if (bridgePort) {
    if (!String(env.ADMS_BRIDGE_KEY || '').trim()) log.warn('PERINGATAN: ADMS_BRIDGE_KEY kosong; bridge /scan akan menolak semua permintaan.');
    await listen(createBridgeApp({ store, key: env.ADMS_BRIDGE_KEY }), bridgePort, '127.0.0.1', 'Bridge ADMS (lokal)');
  }
  return async () => {
    await Promise.all(servers.map((s) => new Promise((r) => { s.close(() => r()); s.closeAllConnections(); })));
  };
}

module.exports = {
  PRIVILEGE, VERIFIKASI, ZONA_WAKTU, zonaValid, normWaktu, parseAttlog, parseUsers, parseUserRecords, parseDeviceCmd, handshakeText, protokolBaru, perintah,
  cleanSn, cleanPin, parseSnList, createAdmsStore, createReceiverApp, createBridgeApp, startAdms,
  antreTarikUlangScan, antreTarikUlangUser, antreTransfer, antreUbahHakAkses,
};
