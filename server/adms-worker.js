'use strict';
/**
 * Server ADMS dijalankan di worker thread sendiri, BUKAN di thread utama Shigeru HR.
 * Alasannya: Code.gs memanggil bridge /scan lewat UrlFetchApp yang sinkron (execFileSync),
 * sehingga thread utama tertahan selama sync. Kalau bridge berada di thread yang sama, ia
 * tidak bisa menjawab dan sync selalu timeout. Di thread terpisah, mesin finger juga tetap
 * dilayani walaupun thread utama sedang sibuk.
 */
const path = require('path');
const { Worker, isMainThread, parentPort } = require('worker_threads');

if (isMainThread) {
  /** Nyalakan worker ADMS bila ADMS_PORT diisi; restart otomatis bila worker mati. Kembalikan fungsi stop. */
  module.exports.startAdmsWorker = function startAdmsWorker(log = console) {
    if (!Number(process.env.ADMS_PORT)) return async () => {};
    let worker = null;
    let berhenti = false;
    const mulai = () => {
      worker = new Worker(path.join(__dirname, 'adms-worker.js'));
      worker.on('error', (err) => log.error('[ADMS] Worker error:', err && err.stack || err));
      worker.on('exit', (code) => {
        if (berhenti) return;
        log.error(`[ADMS] Worker berhenti (kode ${code}); dinyalakan ulang dalam 5 detik.`);
        setTimeout(() => { if (!berhenti) mulai(); }, 5000).unref();
      });
    };
    mulai();
    return () => new Promise((resolve) => {
      berhenti = true;
      if (!worker) return resolve();
      const t = setTimeout(() => { worker.terminate().finally(resolve); }, 5000);
      worker.once('exit', () => { clearTimeout(t); resolve(); });
      worker.postMessage('stop');
    });
  };
} else {
  const { Pool } = require('pg');
  const { startAdms } = require('./adms');
  (async () => {
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 4 });
    const stop = await startAdms({ pool });
    parentPort.on('message', async (msg) => {
      if (msg !== 'stop') return;
      try { await stop(); await pool.end(); } finally { process.exit(0); }
    });
  })().catch((err) => {
    console.error('[ADMS] Gagal menjalankan server ADMS:', err && err.message);
    process.exit(1);
  });
}
