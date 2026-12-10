'use strict';
// Tes server ADMS tanpa database: parser + aplikasi HTTP dengan penyimpanan tiruan di memori.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const adms = require('../server/adms');

test('parseAttlog membaca baris push dan file USB, melewati baris rusak', () => {
  const text = [
    '202333\t2026-12-10 08:01:02\t0\t1\t0\t0\t0',
    '000202334\t2026-12-10 8:05\t1\t15',
    'rusak tanpa tab',
    '\t2026-12-10 08:00:00\t0\t1',
    '12\t2026-13-01 08:00:00\t0\t1',
    '',
  ].join('\r\n');
  assert.deepStrictEqual(adms.parseAttlog(text), [
    { pin: '202333', waktu: '2026-12-10 08:01:02', status: 0, verify: 1 },
    { pin: '000202334', waktu: '2026-12-10 08:05:00', status: 1, verify: 15 },
  ]);
});

test('parseUsers hanya mengambil PIN dan nama', () => {
  const users = adms.parseUsers('USER PIN=12\tName=Budi Santoso\tPri=0\tPasswd=123\tCard=999\nFP PIN=12\tFID=0\tTMP=xxx');
  assert.deepStrictEqual(users, [{ pin: '12', nama: 'Budi Santoso' }]);
});

test('parseDeviceCmd dan handshake', () => {
  assert.deepStrictEqual(adms.parseDeviceCmd('ID=5&Return=0&CMD=DATA\nID=x&Return=0'), [{ id: 5, ret: '0', cmd: 'DATA' }]);
  const h = adms.handshakeText('ABC123', null);
  assert.match(h, /^GET OPTION FROM: ABC123\n/);
  assert.match(h, /\nATTLOGStamp=None\n/);
  assert.match(h, /\nTimeZone=7\n/);
  assert.match(adms.handshakeText('ABC123', '9876'), /\nATTLOGStamp=9876\n/);
  assert.strictEqual(adms.cleanSn('ABC 123'), null);
  assert.strictEqual(adms.cleanSn('../etc'), null);
  assert.deepStrictEqual(adms.parseSnList(' A1, B2;C3 '), ['A1', 'B2', 'C3']);
});

/** Penyimpanan tiruan dengan perilaku sama seperti versi PostgreSQL. */
function fakeStore() {
  const devices = new Map();
  const scans = new Map();
  const users = new Map();
  const commands = [];
  return {
    devices, scans, commands,
    async getDevice(sn) { return devices.get(sn) || null; },
    async touchDevice(sn, ip) {
      if (!devices.has(sn)) { devices.set(sn, { sn, alias: '', approved: false, attlog_stamp: null, last_ip: ip }); return { ...devices.get(sn), baru: true }; }
      devices.get(sn).last_ip = ip; return devices.get(sn);
    },
    async setStamp(sn, stamp) { devices.get(sn).attlog_stamp = stamp; },
    async insertScans(sn, list) {
      let baru = 0;
      list.forEach((s) => { const k = `${sn}|${s.pin}|${s.waktu}`; if (!scans.has(k)) { scans.set(k, { sn, ...s }); baru++; } });
      return baru;
    },
    async upsertUsers(sn, list) { list.forEach((u) => users.set(`${sn}|${u.pin}`, u.nama)); },
    async nextCommand(sn) { const c = commands.find((x) => x.sn === sn && !x.sent); if (!c) return null; c.sent = true; return { id: c.id, cmd: c.cmd }; },
    async completeCommand(sn, id, result) { const c = commands.find((x) => x.id === id && x.sn === sn); if (c) c.result = result; },
    async addCommand(sn, cmd) { const id = commands.length + 1; commands.push({ id, sn, cmd }); return id; },
    async approve(sn, alias) { const d = devices.get(sn) || { sn, alias: '', attlog_stamp: null }; d.approved = true; if (alias) d.alias = alias; devices.set(sn, d); },
    async scansBetween(mulai, selesai) {
      return [...scans.values()]
        .filter((s) => devices.get(s.sn) && devices.get(s.sn).approved && s.waktu.slice(0, 10) >= mulai && s.waktu.slice(0, 10) <= selesai)
        .map((s) => ({ employee_id: s.pin, nama: users.get(`${s.sn}|${s.pin}`) || '', waktu: s.waktu, mesin: devices.get(s.sn).alias || s.sn }));
    },
  };
}

function listen(app) {
  return new Promise((resolve) => {
    const srv = http.createServer(app).listen(0, '127.0.0.1', () => resolve({ srv, base: `http://127.0.0.1:${srv.address().port}` }));
  });
}

const sepi = { log() {}, warn() {}, error() {} };

test('alur mesin: handshake, kirim ATTLOG, perintah, lalu bridge /scan', async (t) => {
  const store = fakeStore();
  const rx = await listen(adms.createReceiverApp({ store, log: sepi }));
  const br = await listen(adms.createBridgeApp({ store, key: 'rahasia' }));
  t.after(() => { rx.srv.close(); br.srv.close(); });

  // Tanpa SN = bukan mesin
  assert.strictEqual((await fetch(rx.base + '/iclock/cdata')).status, 400);
  // Jalur lain tidak ada
  assert.strictEqual((await fetch(rx.base + '/scan?key=rahasia')).status, 404);

  // Handshake mesin baru
  const h = await fetch(rx.base + '/iclock/cdata?SN=X105A&options=all&pushver=2.2.14');
  assert.strictEqual(h.status, 200);
  assert.match(await h.text(), /ATTLOGStamp=None/);
  assert.strictEqual(store.devices.get('X105A').approved, false);

  // Mesin mengirim scan (juga varian .aspx), duplikat tidak dihitung dua kali
  const body = '202333\t2026-12-10 08:01:02\t0\t1\n202333\t2026-12-10 17:30:00\t1\t1\n';
  let r = await fetch(rx.base + '/iclock/cdata?SN=X105A&table=ATTLOG&Stamp=1001', { method: 'POST', body });
  assert.strictEqual(await r.text(), 'OK: 2');
  r = await fetch(rx.base + '/iclock/cdata.aspx?SN=X105A&table=ATTLOG&Stamp=1002', { method: 'POST', body });
  assert.strictEqual(await r.text(), 'OK: 2');
  assert.strictEqual(store.scans.size, 2);
  assert.strictEqual(store.devices.get('X105A').attlog_stamp, '1002');

  // Nama karyawan dari OPERLOG
  await fetch(rx.base + '/iclock/cdata?SN=X105A&table=OPERLOG', { method: 'POST', body: 'USER PIN=202333\tName=Budi\tPasswd=1' });

  // Bridge: key salah ditolak; mesin belum disetujui -> data kosong
  assert.strictEqual((await fetch(br.base + '/scan?mulai=2026-12-01&selesai=2026-12-15&key=salah')).status, 401);
  assert.strictEqual((await fetch(br.base + '/scan?mulai=2026-12-01&selesai=xx&key=rahasia')).status, 400);
  let s = await (await fetch(br.base + '/scan?mulai=2026-12-01&selesai=2026-12-15&key=rahasia')).json();
  assert.deepStrictEqual(s.data, []);

  await store.approve('X105A', 'Toko A');
  s = await (await fetch(br.base + '/scan?mulai=2026-12-10&selesai=2026-12-10&key=rahasia')).json();
  assert.deepStrictEqual(s.data[0], { employee_id: '202333', nama: 'Budi', waktu: '2026-12-10 08:01:02', mesin: 'Toko A' });
  assert.strictEqual(s.data.length, 2);
  assert.deepStrictEqual((await (await fetch(br.base + '/ping?key=rahasia')).json()).ok, true);

  // Antrean perintah
  assert.strictEqual(await (await fetch(rx.base + '/iclock/getrequest?SN=X105A')).text(), 'OK');
  await store.addCommand('X105A', 'CHECK');
  assert.strictEqual(await (await fetch(rx.base + '/iclock/getrequest?SN=X105A&INFO=Ver%206.60')).text(), 'C:1:CHECK\n');
  assert.strictEqual(await (await fetch(rx.base + '/iclock/getrequest?SN=X105A')).text(), 'OK');
  await fetch(rx.base + '/iclock/devicecmd?SN=X105A', { method: 'POST', body: 'ID=1&Return=0&CMD=CHECK' });
  assert.strictEqual(store.commands[0].result, 'Return=0 CMD=CHECK');
});

test('hasil /scan cocok dengan buildSesiAbsensi_ di Code.gs', async () => {
  process.env.TZ = 'Asia/Jakarta';
  const { Workbook } = require('../server/workbook');
  const { loadGas } = require('../server/gas-runtime');
  loadGas(new Workbook());
  globalThis.setupPayrollModule();
  const sesi = globalThis.buildSesiAbsensi_([
    { employee_id: '000202333', nama: 'Budi', waktu: '2026-12-10 21:00:00', mesin: 'Toko A' },
    { employee_id: '000202333', nama: 'Budi', waktu: '2026-12-11 06:05:00', mesin: 'Toko A' },
  ]);
  assert.strictEqual(sesi.length, 1);
  assert.strictEqual(sesi[0].tanggal, '2026-12-10');
  assert.strictEqual(sesi[0].pulang, '06:05:00 (+1)');
  assert.strictEqual(sesi[0].mesinMasuk, 'Toko A');
});
