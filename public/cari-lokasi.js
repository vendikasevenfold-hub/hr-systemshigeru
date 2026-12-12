/**
 * Kotak "Cari lokasi" untuk setiap pilihan Lokasi Kerja (dropdown <select>).
 * Mengetik kode atau nama lokasi menyembunyikan pilihan yang tidak cocok dan langsung memilih
 * hasil pertama (event "change" ikut dipicu, jadi tabel yang memakai filter ini ikut diperbarui).
 * Isi dropdown yang diisi ulang oleh kode lain tetap ikut tersaring.
 */
(function () {
  var DROPDOWN_LOKASI = ['mkLokasi', 'pinLokasi', 'absLokasi', 'amLokasi', 'mgKodeLokasi', 'mutKodeLokasi'];

  function norm(s) { return String(s || '').toLowerCase().replace(/\s+/g, ' ').trim(); }

  function pasang(sel) {
    if (!sel || sel.dataset.cariLokasi) return;
    sel.dataset.cariLokasi = '1';

    var inp = document.createElement('input');
    inp.type = 'search';
    inp.placeholder = 'Cari lokasi...';
    inp.autocomplete = 'off';
    inp.className = 'border rounded-lg px-3 py-2 text-xs w-36 shrink-0';
    inp.setAttribute('aria-label', 'Cari lokasi');

    // Bungkus: [kotak cari][dropdown]; jarak atas (mt-1) dipindah ke pembungkus
    var wrap = document.createElement('div');
    var lebarPenuh = sel.classList.contains('w-full');
    wrap.className = 'flex gap-1 items-center' + (sel.classList.contains('mt-1') ? ' mt-1' : '') + (lebarPenuh ? ' w-full' : '');
    sel.classList.remove('mt-1');
    if (lebarPenuh) { sel.classList.remove('w-full'); sel.classList.add('flex-1', 'min-w-0'); }
    sel.parentNode.insertBefore(wrap, sel);
    wrap.appendChild(inp);
    wrap.appendChild(sel);

    var sedangMenyaring = false;
    function saring(pilihHasil) {
      var q = norm(inp.value);
      var pertama = null;
      var terpilihTerlihat = false;
      sedangMenyaring = true;
      Array.prototype.forEach.call(sel.options, function (o) {
        // Saat mencari, pilihan kosong ("Semua Lokasi" / "- pilih -") ikut disembunyikan
        var cocok = !q || (o.value !== '' && norm(o.text + ' ' + o.value).indexOf(q) > -1);
        o.hidden = !cocok;
        o.disabled = !cocok || o.dataset.asliDisabled === '1';
        if (cocok && !pertama) pertama = o;
        if (cocok && o.selected) terpilihTerlihat = true;
      });
      sedangMenyaring = false;
      inp.classList.toggle('border-red-300', !!q && !pertama);
      if (pilihHasil && q && pertama && !terpilihTerlihat) {
        sel.value = pertama.value;
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }

    // Catat status disabled asli supaya tidak hilang saat penyaringan dibatalkan
    function catatDisabled() {
      Array.prototype.forEach.call(sel.options, function (o) {
        if (o.dataset.asliDisabled === undefined) o.dataset.asliDisabled = o.disabled ? '1' : '0';
      });
    }

    inp.addEventListener('input', function () { catatDisabled(); saring(true); });
    inp.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); saring(true); sel.focus(); }
      if (e.key === 'Escape') { inp.value = ''; saring(false); }
    });
    // Dropdown diisi ulang oleh kode lain: terapkan lagi saringan yang sedang aktif
    new MutationObserver(function () {
      if (sedangMenyaring) return;
      catatDisabled();
      if (inp.value) saring(false);
    }).observe(sel, { childList: true });
  }

  function pasangSemua() { DROPDOWN_LOKASI.forEach(function (id) { pasang(document.getElementById(id)); }); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', pasangSemua);
  else pasangSemua();
  window.pasangCariLokasi = function (id) { pasang(document.getElementById(id)); };
})();
