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
        '<td class="px-3 py-2">' + esc(d.kodeLokasi ? namaLokasi(d.kodeLokasi) : '-') + '</td>' +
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
    document.getElementById('modalAturMesin').dataset.sn = d.sn;
    openModal('modalAturMesin');
  };

  window.simpanAturMesin = function (e) {
    e.preventDefault();
    var sn = document.getElementById('modalAturMesin').dataset.sn;
    var d = cariMesin(sn);
    var approved = document.getElementById('amApproved').checked;
    if (approved && d && !d.approved && !confirm('Setujui mesin SN ' + sn + '?\n\nPastikan SN ini sama dengan mesin di toko. Mesin akan diminta mengirim data user, sidik jari, dan log scan.')) return;
    if (!approved && d && d.approved && !confirm('Batalkan persetujuan mesin ' + namaMesin(d) + '? Scan dari mesin ini tidak lagi dipakai Shigeru HR.')) return;
    api('PUT', '/devices/' + encodeURIComponent(sn), {
      alias: document.getElementById('amAlias').value, kodeLokasi: document.getElementById('amLokasi').value, approved: approved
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
    document.getElementById('raTanggal').value = hariIni();
    renderMesin();
    tabPanelMesin('absen');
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
    }).catch(gagal);
  };

  window.renderAbsenMesin = function () {
    var r = st.absen; if (!r) return;
    var p = r.tanggal.split('-');
    var hari = NAMA_HARI[new Date(+p[0], +p[1] - 1, +p[2]).getDay()];
    var beda = r.rows.filter(function (x) { return x.lokasiBerbeda; }).length;
    document.getElementById('raInfo').innerHTML = '<b>' + hari + ', ' + esc(r.tanggal) + '</b> &middot; ' + r.jumlahKaryawan + ' karyawan absen, ' + r.jumlahScan + ' scan' +
      (beda ? ' &middot; <span class="text-amber-700">' + beda + ' dari lokasi lain</span>' : '') +
      (r.tanggal === hariIni() ? ' &middot; <span class="text-slate-400">diperbarui otomatis</span>' : '');
    var cari = String(document.getElementById('raCari').value || '').toLowerCase().trim();
    var rows = r.rows.filter(function (x) {
      return !cari || x.pin.toLowerCase().indexOf(cari) > -1 || String(x.namaMesin).toLowerCase().indexOf(cari) > -1 || String(x.namaMaster).toLowerCase().indexOf(cari) > -1;
    });
    var tb = document.getElementById('tblAbsenMesinBody');
    if (!r.rows.length) { tb.innerHTML = '<tr><td colspan="6" class="px-4 py-6 text-center text-slate-400">Belum ada yang absen di mesin ini pada tanggal tersebut.</td></tr>'; return; }
    if (!rows.length) { tb.innerHTML = '<tr><td colspan="6" class="px-4 py-6 text-center text-slate-400">Tidak ada yang cocok dengan pencarian.</td></tr>'; return; }
    tb.innerHTML = rows.map(function (x) {
      var nama = x.namaMaster || x.namaMesin || '-';
      var sub = x.namaMaster && x.namaMesin && x.namaMesin !== x.namaMaster ? '<div class="text-[10px] text-slate-400">di mesin: ' + esc(x.namaMesin) + '</div>' : '';
      if (!x.namaMaster) sub += '<div class="text-[10px] text-amber-600">Tidak ada di Data Master</div>';
      var lok = x.lokasiMaster ? esc(namaLokasi(x.lokasiMaster)) : '-';
      if (x.lokasiBerbeda) lok += ' <span class="px-1 rounded bg-amber-100 text-amber-800 text-[10px]">beda lokasi</span>';
      var semua = x.scan.map(function (sc) {
        return '<span class="inline-block px-1.5 py-0.5 mr-1 mb-1 rounded bg-slate-100 font-mono" title="' + esc(sc.cara) + (sc.sumber === 'usb' ? ' (impor USB)' : '') + '">' + esc(sc.jam.substring(0, 5)) + '</span>';
      }).join('');
      return '<tr class="border-t align-top">' +
        '<td class="px-3 py-2 font-mono">' + esc(x.pin) + '</td>' +
        '<td class="px-3 py-2"><div class="font-semibold text-slate-800">' + esc(nama) + '</div>' + sub + '</td>' +
        '<td class="px-3 py-2">' + lok + '</td>' +
        '<td class="px-3 py-2 font-mono">' + esc(x.masuk) + '</td>' +
        '<td class="px-3 py-2 font-mono">' + (x.pulang ? esc(x.pulang) : '<span class="text-slate-400">-</span>') + '</td>' +
        '<td class="px-3 py-2">' + semua + '</td></tr>';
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
