/**
 * Menu "Mesin ADMS": daftar mesin finger, setujui mesin, transfer karyawan antar mesin,
 * dan ubah hak akses di mesin. Memanggil /api/adms/* (server/adms-api.js) dengan token sesi.
 * Semua teks dari mesin (nama user, alias) di-escape sebelum ditampilkan.
 */
(function () {
  var st = { devices: [], lokasi: [], privilege: {}, akses: {}, sn: null, users: [], pilih: {}, timer: null, tab: 'absen', absen: null };

  function esc(v) {
    return String(v === null || v === undefined ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function token() { try { return sessionStorage.getItem('hr_system_token') || ''; } catch (e) { return ''; } }

  function api(method, path, body) {
    return fetch('/api/adms' + path, {
      method: method,
      headers: { 'Content-Type': 'application/json', 'X-HR-Token': token() },
      body: body === undefined ? undefined : JSON.stringify(body)
    }).then(function (res) {
      return res.json().catch(function () { return { ok: false, error: 'Respons server tidak valid (HTTP ' + res.status + ').' }; });
    }).then(function (data) {
      if (data && data.sessionExpired) {
        try { sessionStorage.removeItem('hr_system_user'); sessionStorage.removeItem('hr_system_token'); } catch (e) { /* abaikan */ }
        alert('Sesi login Anda sudah berakhir. Silakan login ulang.');
        window.location.reload();
        throw new Error('Sesi berakhir');
      }
      if (!data || !data.ok) throw new Error((data && data.error) || 'Terjadi kesalahan di server.');
      return data.result;
    });
  }
  function gagal(err) { if (err && err.message !== 'Sesi berakhir') alert(err.message || String(err)); }

  function namaMesin(d) { return d ? (d.alias || d.sn) : ''; }
  function cariMesin(sn) { return st.devices.filter(function (d) { return d.sn === sn; })[0] || null; }
  function namaLokasi(kode) {
    var l = st.lokasi.filter(function (x) { return String(x.kode) === String(kode); })[0];
    return l ? (l.nama + ' (' + l.kode + ')') : (kode || '-');
  }
  function tabTerlihat() { var t = document.getElementById('tab-mesin-adms'); return t && !t.classList.contains('hidden'); }

  // ------------------------------------------------------------ daftar mesin
  window.loadMesinAdms = function () {
    api('GET', '/devices').then(function (r) {
      st.devices = r.devices; st.lokasi = r.lokasi; st.privilege = r.privilege; st.akses = r.akses;
      renderMesin();
      if (st.sn && cariMesin(st.sn)) { muatUserMesin(st.sn, true); loadAbsenMesin(true); } else tutupPanelUser();
      loadPerintahMesin();
    }).catch(function (err) {
      document.getElementById('tblMesinAdmsBody').innerHTML =
        '<tr><td colspan="8" class="px-4 py-6 text-center text-red-500">' + esc(err.message) + '</td></tr>';
    });
    // Segarkan otomatis selama tab terbuka (status online & antrean perintah)
    if (!st.timer) {
      st.timer = setInterval(function () {
        if (!tabTerlihat()) return;
        api('GET', '/devices').then(function (r) { st.devices = r.devices; renderMesin(); }).catch(function () { /* abaikan */ });
        loadPerintahMesin();
        // Absensi hari ini ikut diperbarui supaya scan baru langsung terlihat
        if (st.sn && st.tab === 'absen' && document.getElementById('raTanggal').value === hariIni()) loadAbsenMesin(true);
      }, 15000);
    }
  };

  function renderMesin() {
    var tb = document.getElementById('tblMesinAdmsBody');
    if (!st.devices.length) {
      tb.innerHTML = '<tr><td colspan="8" class="px-4 py-6 text-center text-slate-400">Belum ada mesin yang terhubung. Atur mesin di toko ke IP publik VPS port 8081.</td></tr>';
      return;
    }
    tb.innerHTML = st.devices.map(function (d) {
      var status = d.online
        ? '<span class="inline-flex items-center gap-1 text-emerald-700"><span class="w-2 h-2 rounded-full bg-emerald-500"></span>Online</span>'
        : '<span class="inline-flex items-center gap-1 text-slate-400"><span class="w-2 h-2 rounded-full bg-slate-300"></span>Offline</span>';
      var setuju = d.approved ? '' : '<div class="mt-1"><span class="px-2 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-semibold">Belum disetujui</span></div>';
      var aksi = [];
      if (st.akses.kelola) aksi.push('<button onclick="openAturMesin(\'' + esc(d.sn) + '\')" class="px-2 py-1 rounded border hover:bg-slate-50">Atur</button>');
      if (d.approved) aksi.push('<button onclick="pilihMesinAdms(\'' + esc(d.sn) + '\')" class="px-2 py-1 rounded bg-indigo-600 text-white hover:bg-indigo-700">Detail</button>');
      if (st.akses.kelola && d.approved) aksi.push('<button onclick="tarikScanMesin(\'' + esc(d.sn) + '\')" title="Minta mesin mengirim ulang log scan" class="px-2 py-1 rounded border hover:bg-slate-50"><i class="fa-solid fa-clock-rotate-left"></i></button>');
      return '<tr class="border-t ' + (st.sn === d.sn ? 'bg-indigo-50' : '') + '">' +
        '<td class="px-3 py-2">' + status + '</td>' +
        '<td class="px-3 py-2"><div class="font-semibold text-slate-800">' + esc(d.alias || '(tanpa nama)') + '</div><div class="font-mono text-[10px] text-slate-500">SN ' + esc(d.sn) + (d.pushver ? ' &middot; push ' + esc(d.pushver) : '') + '</div>' + setuju + '</td>' +
        '<td class="px-3 py-2">' + esc(d.kodeLokasi ? namaLokasi(d.kodeLokasi) : '-') +
          (d.zonaWaktu && d.zonaWaktu !== 7 ? ' <span class="px-1 rounded bg-sky-100 text-sky-700 text-[10px] font-semibold">' + ({ 8: 'WITA', 9: 'WIT' })[d.zonaWaktu] + '</span>' : '') + '</td>' +
        '<td class="px-3 py-2"><div class="font-mono">' + esc(d.ip || '-') + '</div><div class="text-[10px] text-slate-500">' + esc(d.terakhirTerhubung || '-') + '</div></td>' +
        '<td class="px-3 py-2 text-right">' + d.jumlahUser + ' / ' + d.jumlahSidikJari + '</td>' +
        '<td class="px-3 py-2"><div>' + esc(d.scanTerakhir || '-') + '</div><div class="text-[10px] text-slate-500">' + d.jumlahScan + ' scan' + (d.scanPertama ? ', sejak ' + esc(d.scanPertama.substring(0, 10)) : '') + '</div></td>' +
        '<td class="px-3 py-2 text-right">' + (d.perintahAntre ? '<span class="px-2 py-0.5 rounded bg-sky-100 text-sky-800">' + d.perintahAntre + '</span>' : '0') + '</td>' +
        '<td class="px-3 py-2 text-right whitespace-nowrap space-x-1">' + aksi.join('') + '</td></tr>';
    }).join('');
  }

  window.openAturMesin = function (sn) {
    var d = cariMesin(sn); if (!d) return;
    document.getElementById('amSn').textContent = 'SN ' + d.sn;
    document.getElementById('amAlias').value = d.alias || '';
    var sel = document.getElementById('amLokasi');
    var opsi = st.akses.semuaLokasi ? ['<option value="">- Belum ditentukan -</option>'] : [];
    st.lokasi.forEach(function (l) { opsi.push('<option value="' + esc(l.kode) + '">' + esc(l.nama + ' (' + l.kode + ')') + '</option>'); });
    sel.innerHTML = opsi.join('');
    sel.value = d.kodeLokasi || (st.akses.semuaLokasi ? '' : (st.lokasi[0] ? st.lokasi[0].kode : ''));
    document.getElementById('amApproved').checked = !!d.approved;
    document.getElementById('amZona').value = String(d.zonaWaktu || 7);
    document.getElementById('modalAturMesin').dataset.sn = d.sn;
    openModal('modalAturMesin');
  };

  window.simpanAturMesin = function (e) {
    e.preventDefault();
    var sn = document.getElementById('modalAturMesin').dataset.sn;
    var d = cariMesin(sn);
    var approved = document.getElementById('amApproved').checked;
    var zona = Number(document.getElementById('amZona').value);
    var namaZona = { 7: 'WIB', 8: 'WITA', 9: 'WIT' };
    if (d && zona !== (d.zonaWaktu || 7) && !confirm('Ubah zona waktu mesin ' + namaMesin(d) + ' dari ' + namaZona[d.zonaWaktu || 7] + ' ke ' + namaZona[zona] +
      '?\n\nJam di mesin akan bergeser ' + (zona - (d.zonaWaktu || 7) > 0 ? 'maju ' : 'mundur ') + Math.abs(zona - (d.zonaWaktu || 7)) +
      ' jam saat mesin tersambung berikutnya. Scan yang sudah tercatat tidak berubah (koreksinya lewat perintah geser-jam di server).')) return;
    if (approved && d && !d.approved && !confirm('Setujui mesin SN ' + sn + '?\n\nPastikan SN ini sama dengan mesin di toko. Mesin akan diminta mengirim data user, sidik jari, dan log scan.')) return;
    if (!approved && d && d.approved && !confirm('Batalkan persetujuan mesin ' + namaMesin(d) + '? Scan dari mesin ini tidak lagi dipakai Shigeru HR.')) return;
    api('PUT', '/devices/' + encodeURIComponent(sn), {
      alias: document.getElementById('amAlias').value, kodeLokasi: document.getElementById('amLokasi').value, approved: approved, zonaWaktu: zona
    }).then(function (r) { closeModal('modalAturMesin'); alert(r.pesan); loadMesinAdms(); }).catch(gagal);
  };

  window.tarikScanMesin = function (sn) {
    var dari = prompt('Minta mesin ' + namaMesin(cariMesin(sn)) + ' mengirim ulang log scan sejak tanggal (yyyy-MM-dd):', '2026-11-01');
    if (!dari) return;
    api('POST', '/devices/' + encodeURIComponent(sn) + '/tarik-scan', { dari: dari.trim() })
      .then(function (r) { alert(r.pesan); loadMesinAdms(); }).catch(gagal);
  };

  // ------------------------------------------------------------ karyawan di mesin
  window.pilihMesinAdms = function (sn) {
    st.sn = sn; st.pilih = {}; st.absen = null;
    document.getElementById('umCari').value = '';
    document.getElementById('raCari').value = '';
    document.getElementById('raExKaryawan').value = '';
    st.users = [];
    document.getElementById('raTanggal').value = hariIni();
    renderMesin();
    tabPanelMesin('absen');
    isiPeriodeExportAbsen();
    muatUserMesin(sn, false);
    loadAbsenMesin(false);
    document.getElementById('panelUserMesin').scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  window.tabPanelMesin = function (tab) {
    st.tab = tab;
    document.getElementById('umTabAbsen').classList.toggle('hidden', tab !== 'absen');
    document.getElementById('umTabKaryawan').classList.toggle('hidden', tab !== 'karyawan');
    [['umTabBtnAbsen', 'absen'], ['umTabBtnKaryawan', 'karyawan']].forEach(function (x) {
      var b = document.getElementById(x[0]);
      b.className = 'px-4 py-2 rounded-t-lg border border-b-0 ' + (tab === x[1] ? 'bg-white text-indigo-700 -mb-px' : 'bg-slate-100 text-slate-500 hover:text-slate-700');
    });
  };

  // ------------------------------------------------------------ absensi per mesin
  function hariIni() {
    var d = new Date(); var p = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }
  var NAMA_HARI = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];

  window.setHariIniAbsenMesin = function () { document.getElementById('raTanggal').value = hariIni(); loadAbsenMesin(false); };
  window.geserTanggalAbsenMesin = function (n) {
    var v = document.getElementById('raTanggal').value || hariIni();
    var p = v.split('-'); var d = new Date(+p[0], +p[1] - 1, +p[2] + n);
    var q = function (x) { return String(x).padStart(2, '0'); };
    document.getElementById('raTanggal').value = d.getFullYear() + '-' + q(d.getMonth() + 1) + '-' + q(d.getDate());
    loadAbsenMesin(false);
  };

  window.loadAbsenMesin = function (diam) {
    if (!st.sn) return;
    var sn = st.sn;
    var tgl = document.getElementById('raTanggal').value || hariIni();
    if (!diam) document.getElementById('tblAbsenMesinBody').innerHTML = '<tr><td colspan="6" class="px-4 py-6 text-center text-slate-400"><i class="fa-solid fa-spinner fa-spin mr-1"></i>Memuat...</td></tr>';
    api('GET', '/devices/' + encodeURIComponent(sn) + '/absensi?tanggal=' + encodeURIComponent(tgl)).then(function (r) {
      if (st.sn !== sn || (document.getElementById('raTanggal').value || hariIni()) !== r.tanggal) return;
      st.absen = r;
      renderAbsenMesin();
      isiKaryawanExportAbsen();
    }).catch(gagal);
  };

  // ------------------------------------------------------------ export Excel per periode cut off
  var NAMA_BULAN = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
  var BLN_PENDEK = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
  function fmtTgl(d) { var p = function (n) { return String(n).padStart(2, '0'); }; return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()); }
  function tglIndo(t) { var p = t.split('-'); return +p[2] + ' ' + BLN_PENDEK[+p[1] - 1] + ' ' + p[0]; }
  /** Periode payroll: tgl 16 bulan sebelumnya s.d. tgl 15 bulan berjalan (sama dengan menu Absensi). */
  function rentangCutoff(bulan, tahun) {
    return { mulai: fmtTgl(new Date(tahun, bulan - 2, 16)), selesai: fmtTgl(new Date(tahun, bulan - 1, 15)) };
  }

  function isiPeriodeExportAbsen() {
    var sel = document.getElementById('raExPeriode');
    if (sel.options.length) return;
    var now = new Date();
    // Tanggal 16 ke atas sudah masuk periode bulan berikutnya
    var acuan = new Date(now.getFullYear(), now.getMonth() + (now.getDate() >= 16 ? 1 : 0), 1);
    var html = '';
    for (var i = 0; i < 13; i++) {
      var d = new Date(acuan.getFullYear(), acuan.getMonth() - i, 1);
      var r = rentangCutoff(d.getMonth() + 1, d.getFullYear());
      html += '<option value="' + r.mulai + '|' + r.selesai + '">Periode ' + NAMA_BULAN[d.getMonth()] + ' ' + d.getFullYear() +
        (i === 0 ? ' (berjalan)' : '') + '</option>';
    }
    html += '<option value="bebas">Rentang tanggal sendiri</option>';
    sel.innerHTML = html;
    ubahPeriodeExportAbsen();
  }

  /** Isi pilihan karyawan export: user di mesin + yang absen di tanggal yang sedang dilihat. */
  function isiKaryawanExportAbsen() {
    var peta = {};
    st.users.forEach(function (u) { peta[u.pin] = u.namaMaster || u.namaMesin || ''; });
    if (st.absen) st.absen.rows.forEach(function (x) { if (!peta[x.pin]) peta[x.pin] = x.namaMaster || x.namaMesin || ''; });
    document.getElementById('raExKaryawanList').innerHTML = Object.keys(peta)
      .sort(function (a, b) { return (peta[a] || a).localeCompare(peta[b] || b); })
      .map(function (pin) { return '<option value="' + esc(pin + (peta[pin] ? ' - ' + peta[pin] : '')) + '"></option>'; }).join('');
  }
  /** PIN dari isian karyawan ("202333 - Budi" -> "202333"); kosong = semua karyawan. */
  function pinExportDipilih() {
    var v = String(document.getElementById('raExKaryawan').value || '').trim();
    return v ? v.split(' - ')[0].trim() : '';
  }

  // Pilihan periode mengisi tanggal Dari/Sampai; tanggal bisa diubah bebas sesudahnya.
  window.ubahPeriodeExportAbsen = function () {
    var v = document.getElementById('raExPeriode').value;
    if (v !== 'bebas') {
      var p = v.split('|');
      document.getElementById('raExMulai').value = p[0];
      document.getElementById('raExSelesai').value = p[1];
    }
    labelRentangExport();
  };
  window.ubahTanggalExportAbsen = function () {
    var sel = document.getElementById('raExPeriode');
    var v = document.getElementById('raExMulai').value + '|' + document.getElementById('raExSelesai').value;
    // Tanggal yang diketik sama dengan salah satu periode -> pilih periode itu, selain itu "Rentang tanggal sendiri"
    sel.value = [].some.call(sel.options, function (o) { return o.value === v; }) ? v : 'bebas';
    labelRentangExport();
  };
  function labelRentangExport() {
    var m = document.getElementById('raExMulai').value, s = document.getElementById('raExSelesai').value;
    var lbl = document.getElementById('raExLabel');
    if (!m || !s) { lbl.textContent = ''; return; }
    var hari = Math.round((new Date(s + 'T00:00:00') - new Date(m + 'T00:00:00')) / 86400000) + 1;
    lbl.className = hari < 1 || hari > 63 ? 'text-red-600 font-semibold' : 'text-slate-500';
    lbl.textContent = hari < 1 ? 'Tanggal "Dari" harus sebelum "Sampai"' : hari > 63 ? hari + ' hari (maks. 63 hari)' : hari + ' hari';
  }

  /** Export Excel: semua karyawan, atau 1 karyawan bila pin diisi (tombol per baris / isian Karyawan). */
  window.exportAbsenMesinExcel = function (pinBaris) {
    if (!st.sn) return;
    if (typeof ExcelJS === 'undefined') { alert('Library Excel belum termuat. Periksa koneksi internet lalu muat ulang halaman.'); return; }
    var mulai = document.getElementById('raExMulai').value, selesai = document.getElementById('raExSelesai').value;
    if (!mulai || !selesai) { alert('Isi tanggal "Dari" dan "Sampai".'); return; }
    if (mulai > selesai) { alert('Tanggal "Dari" harus sebelum tanggal "Sampai".'); return; }
    var pin = typeof pinBaris === 'string' ? pinBaris : pinExportDipilih();
    var btn = document.getElementById('btnRaExport'), asli = btn.innerHTML;
    btn.disabled = true; btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin mr-1"></i>Menyiapkan...';
    api('GET', '/devices/' + encodeURIComponent(st.sn) + '/absensi?mulai=' + mulai + '&selesai=' + selesai + (pin ? '&pin=' + encodeURIComponent(pin) : ''))
      .then(function (r) {
        if (!r.jumlahScan) {
          alert('Tidak ada scan ' + (pin ? 'PIN ' + pin + ' ' : '') + 'di mesin ini pada ' + tglIndo(mulai) + ' s.d. ' + tglIndo(selesai) + '.');
          return;
        }
        return pin ? buatExcelKaryawan(r) : buatExcelAbsen(r);
      })
      .catch(gagal)
      .then(function () { btn.disabled = false; btn.innerHTML = asli; });
  };

  function labelPeriodeExport() {
    var sel = document.getElementById('raExPeriode');
    return sel.value === 'bebas' ? '' : sel.selectedOptions[0].text.replace(' (berjalan)', '') + '  |  ';
  }
  function unduhExcel(wb, nama) {
    return wb.xlsx.writeBuffer().then(function (buf) {
      var a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
      a.download = nama;
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 3000);
    });
  }
  function namaFile(s) { return String(s || '').replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, ''); }
  function durasi(masuk, pulang) {
    if (!masuk || !pulang) return '';
    var m = masuk.split(':'), p = pulang.split(':');
    var menit = (+p[0] * 60 + +p[1]) - (+m[0] * 60 + +m[1]);
    return menit > 0 ? Math.floor(menit / 60) + ' j ' + String(menit % 60).padStart(2, '0') + ' m' : '';
  }

  /** Excel untuk 1 karyawan: semua tanggal di rentang (termasuk hari tanpa scan) + log scan. */
  function buatExcelKaryawan(r) {
    var k = r.karyawan[0];
    var nama = k.namaMaster || k.namaMesin || '-';
    var tanggal = [];
    for (var d = new Date(r.mulai + 'T00:00:00'); fmtTgl(d) <= r.selesai; d.setDate(d.getDate() + 1)) tanggal.push(fmtTgl(d));
    var hariDari = function (t) { var p = t.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]).getDay(); };
    var keDate = function (t) { var p = t.split('-'); return new Date(Date.UTC(+p[0], +p[1] - 1, +p[2])); };
    var hariOf = {}; r.harian.forEach(function (h) { hariOf[h.tanggal] = h; });
    var jm = function (j) { return j ? j.substring(0, 5) : ''; };

    var wb = new ExcelJS.Workbook(); wb.creator = 'Shigeru HR - PT Mideli Makmur Jaya';
    var thin = { style: 'thin', color: { argb: 'FFCBD5E1' } }, border = { top: thin, left: thin, bottom: thin, right: thin };
    var fill = function (argb) { return { type: 'pattern', pattern: 'solid', fgColor: { argb: argb } }; };
    var HEAD = fill('FF1E3A5F'), MINGGU = fill('FFFEE2E2'), KURANG = fill('FFFEF3C7'), PASSWORD = fill('FFFFE4E6'), KOSONG = fill('FFF1F5F9');
    var kol = ['No', 'Tanggal', 'Hari', 'Scan Pertama', 'Scan Terakhir', 'Durasi', 'Jumlah Scan', 'Cara Absen', 'Semua Jam Scan', 'Keterangan'];
    var ws = wb.addWorksheet('Absen Karyawan', { views: [{ state: 'frozen', ySplit: 7, showGridLines: false }],
      pageSetup: { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
    [5, 12, 9, 11, 11, 10, 9, 20, 44, 30].forEach(function (w, i) { ws.getColumn(i + 1).width = w; });
    var info = [
      ['LAPORAN ABSEN KARYAWAN', { bold: true, size: 14 }],
      ['Nama: ' + nama + '   |   ID Karyawan: ' + k.pin + '   |   Lokasi (Data Master): ' + (k.lokasiMaster ? namaLokasi(k.lokasiMaster) : (k.namaMaster ? '-' : 'Tidak ada di Data Master')) +
        (k.lokasiBerbeda ? ' (beda dengan lokasi mesin)' : ''), { bold: true, size: 11 }],
      ['Mesin ' + r.mesin + ' (SN ' + r.sn + ')   |   Lokasi mesin ' + (r.kodeLokasi ? namaLokasi(r.kodeLokasi) : '-'), { size: 10, italic: true, color: { argb: 'FF64748B' } }],
      [labelPeriodeExport() + tglIndo(r.mulai) + ' s.d. ' + tglIndo(r.selesai) + '   |   Dicetak: ' + new Date().toLocaleString('id-ID'), { size: 10, italic: true, color: { argb: 'FF64748B' } }],
    ];
    info.forEach(function (x, i) { ws.mergeCells(i + 1, 1, i + 1, kol.length); ws.getCell(i + 1, 1).value = x[0]; ws.getCell(i + 1, 1).font = x[1]; });
    kol.forEach(function (t, i) {
      var c = ws.getCell(7, i + 1); c.value = t; c.border = border; c.fill = HEAD;
      c.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 }; c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    });
    ws.getRow(7).height = 24;
    var hadir = 0, kurang = 0, pw = 0, kosong = 0;
    tanggal.forEach(function (t, i) {
      var h = hariOf[t], minggu = hariDari(t) === 0, ket = [], adaPw = false;
      if (h) {
        hadir++;
        if (h.jumlahScan < 2) { kurang++; ket.push('Scan tidak lengkap'); }
        adaPw = h.scan.some(function (x) { return x.cara === 'Password'; });
        if (adaPw) { pw++; ket.push('Absen pakai password'); }
      } else { kosong++; ket.push('Tidak ada scan'); }
      var vals = [i + 1, keDate(t), NAMA_HARI[hariDari(t)],
        h ? jm(h.masuk) : '', h ? jm(h.pulang) : '', h ? durasi(h.masuk, h.pulang) : '', h ? h.jumlahScan : '',
        h ? caraUnik(h.scan).join(', ') : '', h ? h.scan.map(function (x) { return jm(x.jam) + ' (' + x.cara + ')'; }).join(', ') : '', ket.join('; ')];
      vals.forEach(function (v, ci) {
        var c = ws.getCell(8 + i, ci + 1); c.value = v; c.border = border; c.font = { size: 10 };
        c.alignment = { vertical: 'middle', horizontal: ci >= 8 ? 'left' : 'center' };
        if (ci === 1) c.numFmt = 'dd/mm/yyyy';
        if (!h) { c.fill = minggu ? MINGGU : KOSONG; c.font = { size: 10, color: { argb: 'FF94A3B8' } }; }
        else if (minggu) c.fill = MINGGU;
      });
      if (h && h.jumlahScan < 2) ws.getCell(8 + i, 5).fill = KURANG;
      if (adaPw) { var cp = ws.getCell(8 + i, 8); cp.fill = PASSWORD; cp.font = { size: 10, bold: true, color: { argb: 'FFBE123C' } }; }
    });
    var b = 9 + tanggal.length;
    [['Hari ada scan', hadir], ['Hari tanpa scan', kosong], ['Scan tidak lengkap (1 kali)', kurang], ['Absen pakai password', pw], ['Total scan', r.jumlahScan]]
      .forEach(function (x, i) {
        ws.mergeCells(b + i, 2, b + i, 4);
        var l = ws.getCell(b + i, 2); l.value = x[0]; l.font = { bold: true, size: 10 }; l.border = border;
        var v = ws.getCell(b + i, 5); v.value = x[1]; v.font = { bold: true, size: 10 }; v.border = border; v.alignment = { horizontal: 'center' };
      });
    var cat = ws.getCell(b + 6, 1);
    cat.value = 'Catatan: data per tanggal kalender di mesin ini saja (scan di mesin lain tidak termasuk). Shift malam yang pulang lewat tengah malam tercatat di 2 tanggal. Merah muda = hari Minggu.';
    cat.font = { size: 9, italic: true, color: { argb: 'FF64748B' } };

    var ws2 = wb.addWorksheet('Log Scan', { views: [{ state: 'frozen', ySplit: 1, showGridLines: false }] });
    ['No', 'Tanggal', 'Jam', 'Cara Absen', 'Sumber'].forEach(function (t, i) {
      var c = ws2.getCell(1, i + 1); c.value = t; c.border = border; c.fill = HEAD; c.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
      c.alignment = { horizontal: 'center' }; ws2.getColumn(i + 1).width = [6, 12, 10, 16, 16][i];
    });
    var n = 0;
    r.harian.slice().sort(function (a, c) { return a.tanggal.localeCompare(c.tanggal); }).forEach(function (h) {
      h.scan.forEach(function (x) {
        n++;
        [n, keDate(h.tanggal), x.jam, x.cara, x.sumber === 'usb' ? 'Impor USB' : 'Mesin (online)'].forEach(function (v, ci) {
          var c = ws2.getCell(1 + n, ci + 1); c.value = v; c.border = border; c.font = { size: 10 }; c.alignment = { horizontal: 'center' };
          if (ci === 1) c.numFmt = 'dd/mm/yyyy';
          if (ci === 3 && x.cara === 'Password') { c.fill = PASSWORD; c.font = { size: 10, bold: true, color: { argb: 'FFBE123C' } }; }
        });
      });
    });
    return unduhExcel(wb, 'Absen_' + namaFile(nama) + '_' + k.pin + '_' + r.mulai + '_sd_' + r.selesai + '.xlsx');
  }

  function buatExcelAbsen(r) {
    var periodeLbl = labelPeriodeExport();
    var lokasiMesin = r.kodeLokasi ? namaLokasi(r.kodeLokasi) : '-';
    var kecuali = function (s) { return String(s || '').replace(/[^A-Za-z0-9_-]+/g, '_'); };

    // Daftar tanggal dalam rentang
    var tanggal = [];
    for (var d = new Date(r.mulai + 'T00:00:00'); fmtTgl(d) <= r.selesai; d.setDate(d.getDate() + 1)) tanggal.push(fmtTgl(d));
    var hariDari = function (t) { var p = t.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]).getDay(); };

    var kar = r.karyawan.map(function (k) {
      return { pin: k.pin, nama: k.namaMaster || k.namaMesin || '-', namaMesin: k.namaMesin, lokasi: k.lokasiMaster ? namaLokasi(k.lokasiMaster) : '',
        diMaster: !!k.namaMaster, beda: k.lokasiBerbeda };
    }).sort(function (a, b) { return a.nama.localeCompare(b.nama) || a.pin.localeCompare(b.pin); });
    var infoKar = {}; kar.forEach(function (k) { infoKar[k.pin] = k; });
    var hariOf = {}; r.harian.forEach(function (h) { hariOf[h.pin + '|' + h.tanggal] = h; });

    var wb = new ExcelJS.Workbook(); wb.creator = 'Shigeru HR - PT Mideli Makmur Jaya';
    var thin = { style: 'thin', color: { argb: 'FFCBD5E1' } }, border = { top: thin, left: thin, bottom: thin, right: thin };
    var fill = function (argb) { return { type: 'pattern', pattern: 'solid', fgColor: { argb: argb } }; };
    var HEAD = fill('FF1E3A5F'), MINGGU = fill('FFFEE2E2'), KURANG = fill('FFFEF3C7'), ZEBRA = fill('FFF8FAFC'), PASSWORD = fill('FFFFE4E6');
    var pakaiPw = function (h) { return h.scan.some(function (x) { return x.cara === 'Password'; }); };
    function judul(ws, teks, kolom) {
      ws.mergeCells(1, 1, 1, kolom); ws.getCell(1, 1).value = teks; ws.getCell(1, 1).font = { bold: true, size: 14 };
      ws.mergeCells(2, 1, 2, kolom);
      ws.getCell(2, 1).value = 'Mesin ' + r.mesin + ' (SN ' + r.sn + ')  |  Lokasi ' + lokasiMesin;
      ws.mergeCells(3, 1, 3, kolom);
      ws.getCell(3, 1).value = periodeLbl + 'Cut off ' + tglIndo(r.mulai) + ' s.d. ' + tglIndo(r.selesai) + '  |  Dicetak: ' + new Date().toLocaleString('id-ID');
      [2, 3].forEach(function (i) { ws.getCell(i, 1).font = { size: 10, italic: true, color: { argb: 'FF64748B' } }; });
    }
    function header(ws, baris, teks) {
      teks.forEach(function (t, i) {
        var c = ws.getCell(baris, i + 1); c.value = t; c.border = border; c.fill = HEAD;
        c.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 }; c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      });
      ws.getRow(baris).height = 30;
    }
    var jm = function (j) { return j ? j.substring(0, 5) : ''; };

    // ---- Sheet 1: rekap kehadiran (karyawan x tanggal)
    var nTetap = 4, nKol = nTetap + tanggal.length + 3;
    var ws1 = wb.addWorksheet('Rekap Kehadiran', { views: [{ state: 'frozen', xSplit: 3, ySplit: 6, showGridLines: false }],
      pageSetup: { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
    judul(ws1, 'REKAP KEHADIRAN MESIN ABSEN', nKol);
    header(ws1, 5, ['No', 'ID Karyawan', 'Nama', 'Lokasi (Data Master)'].concat(tanggal.map(function (t) { return +t.split('-')[2]; }), ['Hari Hadir', 'Scan Tidak Lengkap', 'Absen Pakai Password']));
    ws1.mergeCells(5, nKol - 2, 6, nKol - 2); ws1.mergeCells(5, nKol - 1, 6, nKol - 1); ws1.mergeCells(5, nKol, 6, nKol);
    for (var c0 = 1; c0 <= nTetap; c0++) ws1.mergeCells(5, c0, 6, c0);
    tanggal.forEach(function (t, i) {
      var c = ws1.getCell(6, nTetap + 1 + i); var hr = hariDari(t);
      c.value = NAMA_HARI[hr].substring(0, 3); c.border = border; c.alignment = { horizontal: 'center' };
      c.font = { size: 9, bold: true, color: { argb: hr === 0 ? 'FFB91C1C' : 'FF475569' } }; c.fill = hr === 0 ? MINGGU : fill('FFE2E8F0');
      ws1.getColumn(nTetap + 1 + i).width = 7;
    });
    [5, 12, 26, 24].forEach(function (w, i) { ws1.getColumn(i + 1).width = w; });
    ws1.getColumn(nKol - 2).width = 10; ws1.getColumn(nKol - 1).width = 12; ws1.getColumn(nKol).width = 12;
    kar.forEach(function (k, i) {
      var row = 7 + i, hadir = 0, kurang = 0, pw = 0;
      [i + 1, k.pin, k.nama, k.lokasi + (k.beda ? ' (beda lokasi)' : '') || (k.diMaster ? '' : 'Tidak ada di Data Master')].forEach(function (v, ci) {
        var c = ws1.getCell(row, ci + 1); c.value = v; c.border = border; c.font = { size: 10 };
        c.alignment = { vertical: 'middle', horizontal: ci === 0 ? 'center' : 'left' };
        if (ci === 1) c.numFmt = '@';
        if (ci === 3 && (k.beda || !k.diMaster)) c.font = { size: 10, color: { argb: 'FFB45309' } };
      });
      tanggal.forEach(function (t, ti) {
        var h = hariOf[k.pin + '|' + t], c = ws1.getCell(row, nTetap + 1 + ti);
        c.border = border; c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }; c.font = { size: 8 };
        if (hariDari(t) === 0) c.fill = MINGGU;
        if (!h) return;
        hadir++;
        if (h.jumlahScan < 2) { kurang++; c.fill = KURANG; c.value = jm(h.masuk); }
        else c.value = jm(h.masuk) + '\n' + jm(h.pulang);
        if (pakaiPw(h)) {
          // Password: tandai "P" dan merah supaya mudah dicek (rawan titip absen)
          pw++; c.fill = PASSWORD; c.value += ' P'; c.font = { size: 8, bold: true, color: { argb: 'FFBE123C' } };
        }
      });
      ws1.getRow(row).height = 26;
      var ch = ws1.getCell(row, nKol - 2); ch.value = hadir; ch.border = border; ch.alignment = { horizontal: 'center', vertical: 'middle' }; ch.font = { bold: true, size: 10 };
      var ck = ws1.getCell(row, nKol - 1); ck.value = kurang || ''; ck.border = border; ck.alignment = { horizontal: 'center', vertical: 'middle' };
      ck.font = { size: 10, color: { argb: 'FFB45309' } };
      var cp = ws1.getCell(row, nKol); cp.value = pw || ''; cp.border = border; cp.alignment = { horizontal: 'center', vertical: 'middle' };
      cp.font = { size: 10, bold: true, color: { argb: 'FFBE123C' } };
    });
    var bawah = 8 + kar.length;
    ws1.getCell(bawah, 1).value = 'Keterangan: isi sel = jam scan pertama / jam scan terakhir. Kuning = hanya 1 scan (tidak lengkap). Merah muda = hari Minggu.' +
      ' Merah + huruf P = ada scan memakai PASSWORD (bukan sidik jari), perlu dicek.' +
      ' Dikelompokkan per tanggal kalender: shift malam yang pulang lewat tengah malam tercatat di 2 tanggal.';
    ws1.getCell(bawah, 1).font = { size: 9, italic: true, color: { argb: 'FF64748B' } };

    // ---- Sheet 2: detail harian (1 baris per karyawan per hari, bisa difilter)
    var ws2 = wb.addWorksheet('Detail Harian', { views: [{ state: 'frozen', ySplit: 5, showGridLines: false }],
      pageSetup: { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
    var kol2 = ['No', 'Tanggal', 'Hari', 'ID Karyawan', 'Nama', 'Lokasi (Data Master)', 'Scan Pertama', 'Scan Terakhir', 'Jumlah Scan', 'Cara Absen', 'Semua Jam Scan', 'Keterangan'];
    judul(ws2, 'DETAIL ABSEN HARIAN', kol2.length);
    header(ws2, 5, kol2);
    [5, 12, 9, 12, 26, 24, 11, 11, 9, 20, 44, 34].forEach(function (w, i) { ws2.getColumn(i + 1).width = w; });
    var harian = r.harian.slice().sort(function (a, b) {
      return a.tanggal.localeCompare(b.tanggal) || infoKar[a.pin].nama.localeCompare(infoKar[b.pin].nama);
    });
    harian.forEach(function (h, i) {
      var k = infoKar[h.pin], ket = [];
      if (h.jumlahScan < 2) ket.push('Scan tidak lengkap');
      if (pakaiPw(h)) ket.push('Absen pakai password');
      if (k.beda) ket.push('Beda lokasi');
      if (!k.diMaster) ket.push('Tidak ada di Data Master');
      var p = h.tanggal.split('-');
      var vals = [i + 1, new Date(Date.UTC(+p[0], +p[1] - 1, +p[2])), NAMA_HARI[hariDari(h.tanggal)], h.pin, k.nama, k.lokasi,
        jm(h.masuk), jm(h.pulang), h.jumlahScan, caraUnik(h.scan).join(', '),
        h.scan.map(function (x) { return jm(x.jam) + ' (' + x.cara + ')'; }).join(', '), ket.join('; ')];
      vals.forEach(function (v, ci) {
        var c = ws2.getCell(6 + i, ci + 1); c.value = v; c.border = border; c.font = { size: 10 };
        c.alignment = { vertical: 'middle', horizontal: [0, 2, 6, 7, 8].indexOf(ci) > -1 ? 'center' : 'left' };
        if (ci === 1) { c.numFmt = 'dd/mm/yyyy'; c.alignment = { horizontal: 'center' }; }
        if (ci === 3) c.numFmt = '@';
        if (i % 2 === 1) c.fill = ZEBRA;
        if (ci === 11 && ket.length) c.font = { size: 10, color: { argb: 'FFB45309' } };
        if (ci === 9 && pakaiPw(h)) { c.fill = PASSWORD; c.font = { size: 10, bold: true, color: { argb: 'FFBE123C' } }; }
      });
      if (h.jumlahScan < 2) ws2.getCell(6 + i, 8).fill = KURANG;
    });
    ws2.autoFilter = { from: { row: 5, column: 1 }, to: { row: 5 + harian.length, column: kol2.length } };

    // ---- Sheet 3: log scan mentah
    var ws3 = wb.addWorksheet('Log Scan', { views: [{ state: 'frozen', ySplit: 5, showGridLines: false }] });
    var kol3 = ['No', 'Tanggal', 'Jam', 'ID Karyawan', 'Nama', 'Cara Absen', 'Sumber'];
    judul(ws3, 'LOG SCAN MESIN', kol3.length);
    header(ws3, 5, kol3);
    [6, 12, 10, 12, 26, 16, 12].forEach(function (w, i) { ws3.getColumn(i + 1).width = w; });
    var log = [];
    r.harian.forEach(function (h) { h.scan.forEach(function (x) { log.push({ tanggal: h.tanggal, jam: x.jam, pin: h.pin, cara: x.cara, sumber: x.sumber }); }); });
    log.sort(function (a, b) { return (a.tanggal + a.jam).localeCompare(b.tanggal + b.jam); });
    log.forEach(function (x, i) {
      var p = x.tanggal.split('-');
      [i + 1, new Date(Date.UTC(+p[0], +p[1] - 1, +p[2])), x.jam, x.pin, infoKar[x.pin].nama, x.cara, x.sumber === 'usb' ? 'Impor USB' : 'Mesin (online)'].forEach(function (v, ci) {
        var c = ws3.getCell(6 + i, ci + 1); c.value = v; c.border = border; c.font = { size: 10 };
        if (ci === 1) c.numFmt = 'dd/mm/yyyy';
        if (ci === 3) c.numFmt = '@';
        c.alignment = { horizontal: ci === 4 ? 'left' : 'center' };
        if (ci === 5 && x.cara === 'Password') { c.fill = PASSWORD; c.font = { size: 10, bold: true, color: { argb: 'FFBE123C' } }; }
      });
    });
    ws3.autoFilter = { from: { row: 5, column: 1 }, to: { row: 5 + log.length, column: kol3.length } };

    return unduhExcel(wb, 'Absen_' + kecuali(r.mesin) + '_' + r.mulai + '_sd_' + r.selesai + '.xlsx');
  }

  /** Ikon & warna per cara absen (kolom verify dari mesin). */
  var CARA_ABSEN = {
    'Sidik jari': { ikon: 'fa-fingerprint', warna: 'text-emerald-600', badge: 'bg-emerald-50 text-emerald-700' },
    'Password': { ikon: 'fa-key', warna: 'text-rose-600', badge: 'bg-rose-100 text-rose-700' },
    'Kartu': { ikon: 'fa-id-card', warna: 'text-sky-600', badge: 'bg-sky-50 text-sky-700' },
    'Wajah': { ikon: 'fa-face-smile', warna: 'text-indigo-600', badge: 'bg-indigo-50 text-indigo-700' },
  };
  function gayaCara(c) { return CARA_ABSEN[c] || { ikon: 'fa-circle-question', warna: 'text-slate-400', badge: 'bg-slate-100 text-slate-600' }; }
  /** Daftar cara absen unik, urut sesuai kemunculan. */
  function caraUnik(scan) {
    var out = []; scan.forEach(function (sc) { if (out.indexOf(sc.cara) < 0) out.push(sc.cara); }); return out;
  }

  window.renderAbsenMesin = function () {
    var r = st.absen; if (!r) return;
    var p = r.tanggal.split('-');
    var hari = NAMA_HARI[new Date(+p[0], +p[1] - 1, +p[2]).getDay()];
    var beda = r.rows.filter(function (x) { return x.lokasiBerbeda; }).length;
    var pakaiPw = r.rows.filter(function (x) { return x.scan.some(function (sc) { return sc.cara === 'Password'; }); }).length;
    document.getElementById('raInfo').innerHTML = '<b>' + hari + ', ' + esc(r.tanggal) + '</b> &middot; ' + r.jumlahKaryawan + ' karyawan absen, ' + r.jumlahScan + ' scan' +
      (beda ? ' &middot; <span class="text-amber-700">' + beda + ' dari lokasi lain</span>' : '') +
      (pakaiPw ? ' &middot; <span class="text-rose-700"><i class="fa-solid fa-key"></i> ' + pakaiPw + ' absen pakai password</span>' : '') +
      (r.tanggal === hariIni() ? ' &middot; <span class="text-slate-400">diperbarui otomatis</span>' : '');
    var cari = String(document.getElementById('raCari').value || '').toLowerCase().trim();
    var rows = r.rows.filter(function (x) {
      return !cari || x.pin.toLowerCase().indexOf(cari) > -1 || String(x.namaMesin).toLowerCase().indexOf(cari) > -1 || String(x.namaMaster).toLowerCase().indexOf(cari) > -1;
    });
    var tb = document.getElementById('tblAbsenMesinBody');
    var KOSONG_CARI = '<tr><td colspan="8" class="px-4 py-6 text-center text-slate-400">Tidak ada yang cocok dengan pencarian.</td></tr>';
    if (!r.rows.length) { tb.innerHTML = '<tr><td colspan="8" class="px-4 py-6 text-center text-slate-400">Belum ada yang absen di mesin ini pada tanggal tersebut.</td></tr>'; return; }
    if (!rows.length) { tb.innerHTML = KOSONG_CARI; return; }
    tb.innerHTML = rows.map(function (x) {
      var nama = x.namaMaster || x.namaMesin || '-';
      var sub = x.namaMaster && x.namaMesin && x.namaMesin !== x.namaMaster ? '<div class="text-[10px] text-slate-400">di mesin: ' + esc(x.namaMesin) + '</div>' : '';
      if (!x.namaMaster) sub += '<div class="text-[10px] text-amber-600">Tidak ada di Data Master</div>';
      var lok = x.lokasiMaster ? esc(namaLokasi(x.lokasiMaster)) : '-';
      if (x.lokasiBerbeda) lok += ' <span class="px-1 rounded bg-amber-100 text-amber-800 text-[10px]">beda lokasi</span>';
      var semua = x.scan.map(function (sc) {
        var g = gayaCara(sc.cara);
        return '<span class="inline-block px-1.5 py-0.5 mr-1 mb-1 rounded font-mono ' + (sc.cara === 'Password' ? 'bg-rose-50 ring-1 ring-rose-200' : 'bg-slate-100') + '" title="' +
          esc(sc.cara) + (sc.sumber === 'usb' ? ' (impor USB)' : '') + '"><i class="fa-solid ' + g.ikon + ' ' + g.warna + ' mr-1"></i>' + esc(sc.jam.substring(0, 5)) + '</span>';
      }).join('');
      var cara = caraUnik(x.scan).map(function (c) {
        var g = gayaCara(c);
        return '<span class="inline-block px-1.5 py-0.5 mr-1 mb-1 rounded text-[10px] font-semibold ' + g.badge + '"><i class="fa-solid ' + g.ikon + ' mr-1"></i>' + esc(c) + '</span>';
      }).join('');
      return '<tr class="border-t align-top">' +
        '<td class="px-3 py-2 font-mono">' + esc(x.pin) + '</td>' +
        '<td class="px-3 py-2"><div class="font-semibold text-slate-800">' + esc(nama) + '</div>' + sub + '</td>' +
        '<td class="px-3 py-2">' + lok + '</td>' +
        '<td class="px-3 py-2 font-mono">' + esc(x.masuk) + '</td>' +
        '<td class="px-3 py-2 font-mono">' + (x.pulang ? esc(x.pulang) : '<span class="text-slate-400">-</span>') + '</td>' +
        '<td class="px-3 py-2">' + cara + '</td>' +
        '<td class="px-3 py-2">' + semua + '</td>' +
        '<td class="px-3 py-2 text-center"><button onclick="exportAbsenMesinExcel(\'' + esc(x.pin) + '\')" title="Export Excel absen ' + esc(nama) +
          ' untuk rentang Dari\u2013Sampai di atas" class="px-2 py-1 rounded bg-emerald-50 hover:bg-emerald-100 text-emerald-700"><i class="fa-solid fa-file-excel"></i></button></td></tr>';
    }).join('');
  };

  function tutupPanelUser() { st.sn = null; document.getElementById('panelUserMesin').classList.add('hidden'); }

  function muatUserMesin(sn, diam) {
    var d = cariMesin(sn);
    document.getElementById('panelUserMesin').classList.remove('hidden');
    document.getElementById('umJudul').textContent = namaMesin(d);
    document.getElementById('umLokasiMesin').textContent = 'SN ' + sn + (d && d.kodeLokasi ? ' \u00b7 Lokasi ' + namaLokasi(d.kodeLokasi) : ' \u00b7 lokasi belum ditentukan');
    document.getElementById('btnUmTarik').classList.toggle('hidden', !st.akses.kelola);
    document.getElementById('btnUmTransfer').classList.toggle('hidden', !st.akses.transfer);
    if (!diam) document.getElementById('tblUserMesinBody').innerHTML = '<tr><td colspan="7" class="px-4 py-6 text-center text-slate-400"><i class="fa-solid fa-spinner fa-spin mr-1"></i>Memuat...</td></tr>';
    api('GET', '/devices/' + encodeURIComponent(sn) + '/users').then(function (rows) {
      if (st.sn !== sn) return;
      st.users = rows;
      renderUserMesin();
      isiKaryawanExportAbsen();
    }).catch(gagal);
  }

  window.renderUserMesin = function () {
    var cari = String(document.getElementById('umCari').value || '').toLowerCase().trim();
    var rows = st.users.filter(function (u) {
      return !cari || u.pin.toLowerCase().indexOf(cari) > -1 || String(u.namaMesin).toLowerCase().indexOf(cari) > -1 || String(u.namaMaster).toLowerCase().indexOf(cari) > -1;
    });
    var d = cariMesin(st.sn);
    var jmlAdmin = st.users.filter(function (u) { return u.pri === 6 || u.pri === 14; }).length;
    document.getElementById('umInfo').textContent = st.users.length + ' karyawan, ' +
      st.users.reduce(function (a, u) { return a + u.jumlahSidikJari; }, 0) + ' sidik jari tersalin di server' +
      (d && d.terakhirTerhubung ? ' · mesin terakhir terhubung ' + d.terakhirTerhubung : '');
    var peringatan = document.getElementById('umPeringatanAdmin');
    if (st.users.length && !jmlAdmin) {
      peringatan.style.display = '';
      peringatan.innerHTML = '<i class="fa-solid fa-triangle-exclamation mr-1"></i>Mesin ini belum punya Admin / Super Admin. Selama belum ada admin, <b>siapa pun bisa membuka menu mesin</b> (termasuk Comm.). Jadikan minimal satu orang Admin.';
    } else peringatan.style.display = 'none';

    var tb = document.getElementById('tblUserMesinBody');
    if (!st.users.length) {
      tb.innerHTML = '<tr><td colspan="7" class="px-4 py-6 text-center text-slate-400">Belum ada data user dari mesin ini. Klik "Tarik Data User dari Mesin", tunggu 1&ndash;2 menit, lalu Muat Ulang.</td></tr>';
    } else if (!rows.length) {
      tb.innerHTML = '<tr><td colspan="7" class="px-4 py-6 text-center text-slate-400">Tidak ada yang cocok dengan pencarian.</td></tr>';
    } else {
      tb.innerHTML = rows.map(function (u) {
        var pri;
        if (st.akses.hakAkses) {
          pri = '<select onchange="ubahHakAksesMesin(\'' + esc(u.pin) + '\', this)" data-awal="' + u.pri + '" class="border rounded px-2 py-1 text-xs">' +
            Object.keys(st.privilege).map(function (k) { return '<option value="' + k + '"' + (Number(k) === u.pri ? ' selected' : '') + '>' + esc(st.privilege[k]) + '</option>'; }).join('') +
            (st.privilege[u.pri] ? '' : '<option value="' + u.pri + '" selected disabled>' + esc(u.hakAkses) + '</option>') + '</select>';
        } else pri = esc(u.hakAkses);
        var master = u.namaMaster
          ? esc(u.namaMaster) + (u.lokasiMaster ? ' <span class="text-[10px] text-slate-500">' + esc(u.lokasiMaster) + '</span>' : '')
          : '<span class="text-amber-600">Tidak ada di Master</span>';
        return '<tr class="border-t">' +
          '<td class="px-3 py-2"><input type="checkbox" ' + (st.pilih[u.pin] ? 'checked' : '') + ' onchange="pilihUserMesin(\'' + esc(u.pin) + '\', this.checked)"></td>' +
          '<td class="px-3 py-2 font-mono">' + esc(u.pin) + '</td>' +
          '<td class="px-3 py-2">' + esc(u.namaMesin || '-') + '</td>' +
          '<td class="px-3 py-2">' + master + '</td>' +
          '<td class="px-3 py-2">' + pri + '</td>' +
          '<td class="px-3 py-2 text-right">' + (u.jumlahSidikJari || '<span class="text-amber-600">0</span>') + '</td>' +
          '<td class="px-3 py-2 text-center">' + (u.adaKartu ? '<i class="fa-solid fa-id-card text-slate-500"></i>' : '-') + '</td></tr>';
      }).join('');
    }
    hitungPilihan();
  };

  function hitungPilihan() {
    var n = Object.keys(st.pilih).filter(function (k) { return st.pilih[k]; }).length;
    document.getElementById('umJumlahPilih').textContent = n;
    var semua = document.getElementById('umPilihSemua');
    semua.checked = st.users.length > 0 && n === st.users.length;
  }
  window.pilihUserMesin = function (pin, on) { st.pilih[pin] = on; hitungPilihan(); };
  window.pilihSemuaUserMesin = function (on) {
    var cari = String(document.getElementById('umCari').value || '').toLowerCase().trim();
    st.users.forEach(function (u) {
      if (!cari || u.pin.toLowerCase().indexOf(cari) > -1 || String(u.namaMesin).toLowerCase().indexOf(cari) > -1 || String(u.namaMaster).toLowerCase().indexOf(cari) > -1) st.pilih[u.pin] = on;
    });
    renderUserMesin();
  };

  window.tarikUserMesin = function () {
    var d = cariMesin(st.sn);
    if (!confirm('Minta mesin ' + namaMesin(d) + ' mengirim ulang seluruh data user & sidik jari?\n\nSalinan lama di server dihapus dulu lalu diisi ulang dari mesin. Data di mesin TIDAK berubah.')) return;
    api('POST', '/devices/' + encodeURIComponent(st.sn) + '/tarik-user').then(function (r) { alert(r.pesan); loadMesinAdms(); }).catch(gagal);
  };

  window.ubahHakAksesMesin = function (pin, sel) {
    var u = st.users.filter(function (x) { return x.pin === pin; })[0];
    var label = st.privilege[sel.value];
    if (!confirm('Ubah hak akses ' + (u && (u.namaMesin || u.namaMaster) || pin) + ' (PIN ' + pin + ') di mesin ' + namaMesin(cariMesin(st.sn)) + ' menjadi "' + label + '"?')) {
      sel.value = sel.getAttribute('data-awal'); return;
    }
    api('PUT', '/devices/' + encodeURIComponent(st.sn) + '/users/' + encodeURIComponent(pin) + '/hak-akses', { pri: Number(sel.value) })
      .then(function (r) { alert(r.pesan + '\nStatus terlihat di Riwayat Perintah.'); loadPerintahMesin(); })
      .catch(function (err) { sel.value = sel.getAttribute('data-awal'); gagal(err); });
  };

  // ------------------------------------------------------------ transfer
  window.openTransferMesin = function () {
    var pins = Object.keys(st.pilih).filter(function (k) { return st.pilih[k]; });
    if (!pins.length) { alert('Centang dulu karyawan yang akan ditransfer.'); return; }
    var asal = cariMesin(st.sn);
    var tanpaSj = st.users.filter(function (u) { return st.pilih[u.pin] && !u.jumlahSidikJari; }).length;
    document.getElementById('tmRingkasan').innerHTML = '<b>' + pins.length + ' karyawan</b> dari mesin <b>' + esc(namaMesin(asal)) + '</b>' +
      (tanpaSj ? '<div class="text-amber-700 mt-1"><i class="fa-solid fa-triangle-exclamation mr-1"></i>' + tanpaSj + ' karyawan belum punya sidik jari tersalin di server (hanya data user yang terkirim). Klik "Tarik Data User dari Mesin" dulu bila perlu.</div>' : '');
    var tujuan = st.devices.filter(function (d) { return d.approved && d.sn !== st.sn; });
    document.getElementById('tmTujuan').innerHTML = tujuan.length ? tujuan.map(function (d) {
      return '<label class="flex items-center gap-2 px-2 py-1 rounded hover:bg-slate-50"><input type="checkbox" class="tmKe" value="' + esc(d.sn) + '">' +
        '<span><b>' + esc(namaMesin(d)) + '</b> <span class="text-slate-500">' + esc(d.kodeLokasi ? namaLokasi(d.kodeLokasi) : '') + '</span>' +
        (d.online ? '' : ' <span class="text-[10px] text-slate-400">(offline, dikirim saat online)</span>') + '</span></label>';
    }).join('') : '<div class="text-slate-400 p-2">Belum ada mesin lain yang disetujui.</div>';
    var pri = document.getElementById('tmPri');
    pri.innerHTML = '<option value="">Sama seperti di mesin asal</option>' + Object.keys(st.privilege).map(function (k) {
      return '<option value="' + k + '">' + esc(st.privilege[k]) + '</option>';
    }).join('');
    document.getElementById('tmPriWrap').classList.toggle('hidden', !st.akses.hakAkses);
    openModal('modalTransferMesin');
  };

  window.kirimTransferMesin = function (e) {
    e.preventDefault();
    var ke = Array.prototype.slice.call(document.querySelectorAll('.tmKe:checked')).map(function (x) { return x.value; });
    if (!ke.length) { alert('Pilih minimal satu mesin tujuan.'); return; }
    var pins = Object.keys(st.pilih).filter(function (k) { return st.pilih[k]; });
    var mode = (document.querySelector('input[name="tmMode"]:checked') || {}).value || 'salin';
    var pri = st.akses.hakAkses ? document.getElementById('tmPri').value : '';
    var namaKe = ke.map(function (sn) { return namaMesin(cariMesin(sn)); }).join(', ');
    if (!confirm((mode === 'pindah' ? 'PINDAHKAN ' : 'Salin ') + pins.length + ' karyawan dari ' + namaMesin(cariMesin(st.sn)) + ' ke ' + namaKe + '?' +
      (mode === 'pindah' ? '\n\nSetelah semua mesin tujuan berhasil menerima, karyawan akan DIHAPUS dari mesin asal.' : ''))) return;
    api('POST', '/transfer', { dari: st.sn, ke: ke, pins: pins, mode: mode, pri: pri })
      .then(function (r) { closeModal('modalTransferMesin'); st.pilih = {}; alert(r.pesan); loadMesinAdms(); })
      .catch(gagal);
  };

  // ------------------------------------------------------------ riwayat perintah
  function statusPerintah(c) {
    if (c.dibatalkan) return { t: 'Dibatalkan', k: 'bg-slate-100 text-slate-500', antre: false };
    if (c.selesai && c.result_code === 0) return { t: 'Berhasil', k: 'bg-emerald-100 text-emerald-800' };
    if (c.selesai) return { t: 'Gagal (kode ' + c.result_code + ')', k: 'bg-red-100 text-red-700', gagal: true };
    if (c.dikirim) return { t: 'Terkirim, menunggu jawaban', k: 'bg-sky-100 text-sky-800', terkirim: true };
    return { t: c.menunggu_perintah_lain ? 'Antre (menunggu mesin tujuan)' : 'Antre', k: 'bg-amber-100 text-amber-800', antre: true };
  }

  window.loadPerintahMesin = function () {
    var tb = document.getElementById('tblPerintahMesinBody');
    api('GET', '/commands?limit=100').then(function (rows) {
      if (!rows.length) { tb.innerHTML = '<tr><td colspan="6" class="px-4 py-6 text-center text-slate-400">Belum ada perintah.</td></tr>'; return; }
      tb.innerHTML = rows.map(function (c) {
        var s = statusPerintah(c);
        var aksi = '';
        if (st.akses.kelola && s.antre) aksi = '<button onclick="aksiPerintahMesin(' + c.id + ',\'batal\')" class="text-red-600 hover:underline">Batalkan</button>';
        if (st.akses.kelola && (s.gagal || s.terkirim)) aksi = '<button onclick="aksiPerintahMesin(' + c.id + ',\'ulang\')" class="text-brand-600 hover:underline">Kirim ulang</button>';
        var teks = c.perintah.length > 90 ? c.perintah.substring(0, 90) + '...' : c.perintah;
        return '<tr class="border-t">' +
          '<td class="px-3 py-2 whitespace-nowrap">' + esc(c.dibuat) + '</td>' +
          '<td class="px-3 py-2">' + esc(c.mesin) + '</td>' +
          '<td class="px-3 py-2">' + (c.label ? '<div class="font-semibold">' + esc(c.label) + '</div>' : '') + '<div class="font-mono text-[10px] text-slate-500 break-all">' + esc(teks) + '</div></td>' +
          '<td class="px-3 py-2">' + esc(c.created_by || '-') + '</td>' +
          '<td class="px-3 py-2"><span class="px-2 py-0.5 rounded text-[10px] font-semibold ' + s.k + '">' + esc(s.t) + '</span>' +
            (c.selesai ? '<div class="text-[10px] text-slate-400">' + esc(c.selesai) + '</div>' : '') + '</td>' +
          '<td class="px-3 py-2 text-right">' + aksi + '</td></tr>';
      }).join('');
    }).catch(function (err) { tb.innerHTML = '<tr><td colspan="6" class="px-4 py-4 text-center text-red-500">' + esc(err.message) + '</td></tr>'; });
  };

  window.aksiPerintahMesin = function (id, aksi) {
    if (aksi === 'batal' && !confirm('Batalkan perintah ini?')) return;
    api('POST', '/commands/' + id + '/' + aksi).then(function (r) { loadPerintahMesin(); loadMesinAdms(); if (r && r.pesan) console.log(r.pesan); }).catch(gagal);
  };
})();
