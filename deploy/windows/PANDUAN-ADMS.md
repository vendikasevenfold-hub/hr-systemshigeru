# Server ADMS baru di VPS Shigeru HR (mesin Solution X105)

Server ini menggantikan ADMS lama (iClockSvr + MySQL + `absensi_bridge.py`) yang ada di VPS
Shigeru Talent dan terkena ransomware pada 9 Des 2026. Sekarang **Shigeru HR sendiri** yang
menerima data dari mesin finger. Tidak perlu MySQL, Python, ataupun iClockSvr.

```
Mesin X105 di toko ──internet──▶ IP-PUBLIK-VPS:8081  (hanya jalur /iclock)
                                        │  Shigeru HR (worker ADMS)
                                        ▼
                                 PostgreSQL: adms_device, adms_scan, adms_user, adms_command
                                        ▲
     Menu Absensi (ADMS) ──▶ bridge 127.0.0.1:8899 /scan  (hanya dari dalam VPS, pakai key)
```

Data scan ikut masuk ke backup harian PostgreSQL (`backup-db.ps1`).

---

## 0. Sebelum mulai (wajib)

- [ ] **Jangan hapus data di mesin finger** (menu *Clear Attendance Data*, *Delete All*, dan sejenisnya).
      Sampai server baru jalan, scan 11 Nov s.d. 9 Des **hanya tersimpan di memori mesin**.
- [ ] **Pastikan VPS Shigeru HR bersih.** Di PowerShell (Administrator):
      ```powershell
      Get-ChildItem C:\ -Recurse -Filter *.rox -ErrorAction SilentlyContinue | Select-Object -First 20 FullName
      Get-ChildItem C:\ -Recurse -Filter "RECOVERY INFORMATION.txt" -ErrorAction SilentlyContinue | Select-Object -First 5 FullName
      ```
      Kedua perintah harus kosong. Kalau ada hasil, **berhenti** dan tangani dulu.
- [ ] Remote Desktop VPS hanya boleh dari IP kantor, dan password Administrator kuat.

## 1. Update aplikasi di VPS

```powershell
powershell -ExecutionPolicy Bypass -File C:\shigeru-hr\deploy\windows\update.ps1
```

## 2. Isi `.env`

Buka `notepad C:\shigeru-hr\.env`, lalu tambahkan atau ubah baris berikut
(contoh lengkap ada di `deploy\windows\.env.vps.example`):

```
ADMS_PORT=8081
ADMS_HOST=0.0.0.0
ADMS_ALLOWED_SN=
ADMS_BRIDGE_PORT=8899
ADMS_BRIDGE_URL=http://127.0.0.1:8899
ADMS_BRIDGE_KEY=isi-teks-acak-panjang
```

Untuk membuat key acak:

```powershell
-join ((48..57)+(97..122) | Get-Random -Count 40 | ForEach-Object {[char]$_})
```

`ADMS_BRIDGE_URL` dan `ADMS_BRIDGE_KEY` lama (yang mengarah ke VPS Shigeru Talent) **diganti** dengan nilai di atas.

## 3. Restart service dan buka port

```powershell
Restart-Service ShigeruHR
powershell -ExecutionPolicy Bypass -File C:\shigeru-hr\deploy\windows\buka-port-adms.ps1
```

Di log `C:\shigeru-hr\logs\shigeru-hr.log` harus muncul:

```
Penerima mesin ADMS berjalan di 0.0.0.0:8081.
Bridge ADMS (lokal) berjalan di 127.0.0.1:8899.
```

Skrip firewall **hanya membuka port 8081** dan memastikan firewall menyala. Port 3100, 5432,
dan 8899 tetap tertutup. **Jangan pernah mematikan Windows Firewall secara keseluruhan.**

Kalau VPS punya firewall di panel penyedia (Jagoan Hosting), buka juga TCP 8081 di sana.

**Tes dari luar:** dari HP (pakai data seluler, bukan WiFi kantor), buka `http://IP-PUBLIK-VPS:8081/`.
Kalau muncul tulisan `Not Found`, artinya port sudah bisa dijangkau dari internet.

## 4. Setting mesin Solution X105 (dilakukan di setiap toko)

Nama menu bisa sedikit berbeda tergantung versi firmware.

1. **Catat Serial Number mesin:** Menu → **System Info** → **Device Info** → *Serial Number*.
   Kirim SN dan nama toko ke Admin HR.
2. Pastikan **tanggal & jam mesin benar** (Menu → System → Date/Time).
3. Pastikan mesin terhubung internet: Menu → **Comm.** → **Ethernet** (atau WiFi). IP, gateway,
   dan DNS harus terisi (DHCP boleh).
4. Menu → **Comm.** → **Cloud Server Setting** (di sebagian firmware: *ADMS*):
   | Isian | Nilai |
   |---|---|
   | Server Mode | ADMS (kalau ada pilihannya) |
   | Enable Domain Name | **OFF** |
   | Server Address | **IP publik VPS Shigeru HR** |
   | Server Port | **8081** |
   | Enable Proxy Server | OFF |
   | HTTPS | OFF (kalau ada) |
5. Simpan, lalu restart mesin. Ikon server/awan di layar mesin akan berubah menjadi tersambung.

## 5. Setujui mesin

Mesin yang baru tersambung tercatat sebagai **BELUM disetujui**. Scan-nya sudah tersimpan,
tetapi belum dipakai Shigeru HR.

**Lewat web (disarankan):** Shigeru HR → menu **Mesin ADMS** → klik **Atur** pada mesin →
isi nama toko, pilih lokasi kerja, centang **Setujui mesin ini** → Simpan.

**Atau lewat VPS:**

```powershell
cd C:\shigeru-hr
node --env-file=.env scripts/adms.js list
node --env-file=.env scripts/adms.js approve CJDE123456 "Toko Mall ABC"
```

Pastikan SN di daftar **sama dengan SN yang dilaporkan toko**. Jangan menyetujui SN yang tidak dikenal.

Saat disetujui, server otomatis meminta mesin **mengirim ulang semua log sejak 1 Nov 2026**,
data user, dan sidik jari.

## 6. Ambil kembali data 11 Nov s.d. 9 Des

Setelah 1–5 menit, jalankan `list` lagi dan lihat kolom **Scan pertama**:

- **Sudah sampai awal/pertengahan November:** data selamat. Lanjut ke langkah 7.
- **Masih hanya data baru:** minta ulang dengan perintah berikut, tunggu beberapa menit, lalu cek lagi:
  ```powershell
  node --env-file=.env scripts/adms.js refetch CJDE123456 2026-11-01
  ```
- **Tetap tidak ada:** ambil lewat flashdisk (USB) di toko:
  1. Colok flashdisk ke mesin → Menu → **USB Manager** (*Pen Drive Mng*) → **Download** → **Attendance Data** (*AttLog*).
  2. File yang dihasilkan biasanya bernama `<nomor>_attlog.dat`. Kirim ke Admin bersama SN mesinnya.
  3. Di VPS:
     ```powershell
     node --env-file=.env scripts/adms.js import-usb CJDE123456 C:\impor\1_attlog.dat
     ```
  Scan yang sudah ada tidak akan tersimpan dua kali, jadi impor ulang aman.

## 7. Tarik ke Shigeru HR

Caranya sama seperti dulu: menu **Absensi (ADMS)** → pilih periode dan lokasi → **Sync & Tarik**.
Untuk periode Desember 2026 (16 Nov s.d. 15 Des), lakukan sync ulang setelah data semua toko masuk.

Ingat: **User ID di mesin harus sama dengan ID Karyawan** di Data Master Karyawan. Nol di depan
diabaikan, jadi `000202333` dianggap sama dengan `202333`.

---

## Menu Mesin ADMS (web Shigeru HR)

Buka lewat alamat Shigeru HR biasa (HTTPS, wajib login), **bukan** lewat port 8081.

| Bagian | Fungsi |
|---|---|
| Daftar mesin | Status online/offline, SN, lokasi, IP, jumlah user & sidik jari, scan terakhir, perintah antre |
| **Atur** | Nama mesin, lokasi kerja, **zona waktu** (WIB / WITA / WIT), setujui / batalkan persetujuan |
| **Detail** → tab **Absensi** | Siapa saja yang absen di mesin itu pada 1 tanggal (default hari ini, diperbarui otomatis): scan pertama, terakhir, semua jam scan, dan label *beda lokasi* bila lokasi karyawan di Data Master tidak sama dengan lokasi mesin |
| **Export Excel** (tab Absensi) | File absen 1 mesin. Pilih **periode cut off** (16 bulan lalu s.d. 15 bulan ini) yang otomatis mengisi tanggal **Dari–Sampai**, atau ubah tanggalnya sendiri (maks. 63 hari). Isi **Karyawan** (atau klik ikon Excel di baris karyawan) untuk export **1 karyawan saja**: semua tanggal di rentang termasuk hari tanpa scan, durasi, cara absen, dan ringkasan. Tanpa karyawan: Isi 3 sheet: **Rekap Kehadiran** (karyawan × tanggal, jam scan pertama/terakhir, jumlah hari hadir, scan tidak lengkap), **Detail Harian** (bisa difilter), **Log Scan** (semua scan mentah). Cara absen (sidik jari / password / kartu / wajah) tercatat di setiap scan; absen pakai **password** ditandai merah + huruf P dan dihitung di kolom *Absen Pakai Password* karena rawan titip absen |
| **Detail** → tab **Karyawan di Mesin** | User di mesin: PIN, nama di mesin, nama di Data Master, hak akses, jumlah sidik jari, kartu |
| **Tarik Data User dari Mesin** | Minta mesin mengirim ulang semua user & sidik jari (data di mesin tidak berubah) |
| **Transfer ke Mesin Lain** | Centang karyawan → pilih mesin tujuan → **Salin** (tetap ada di mesin asal) atau **Pindah** (dihapus dari mesin asal setelah semua mesin tujuan berhasil) |
| Kolom **Hak akses di mesin** | Karyawan biasa / Pendaftar / Admin / Super Admin |
| **Riwayat Perintah** | Status setiap perintah: Antre, Terkirim, Berhasil, Gagal; tombol Batalkan / Kirim ulang. `CHECK` langsung dianggap berhasil begitu terkirim karena mesin tidak menjawabnya |

Hak akses di mesin:

| Level | Bisa |
|---|---|
| Karyawan biasa | Hanya absen |
| Pendaftar | Mendaftar / mengubah sidik jari karyawan |
| Admin | Masuk menu pengaturan mesin, termasuk **Comm.** |
| Super Admin | Semua menu |

Menu yang bisa dibuka tiap level bisa sedikit berbeda menurut firmware. **Mesin tanpa Admin /
Super Admin bisa dibuka menunya oleh siapa saja**; halaman Karyawan memberi peringatan bila begitu.

Hak akses menu ini diatur di **Manajemen User → Hak Akses**, modul *Absensi - Mesin ADMS*
(fitur: Kelola Mesin, Transfer Karyawan, Ubah Hak Akses di Mesin). Akun dengan akses lokasi
terbatas hanya melihat mesin di lokasinya.

Catatan:
- Perintah dikirim saat mesin menghubungi server, kira-kira 1 perintah tiap 10 detik. Transfer
  1 karyawan dengan 2 sidik jari = 3 perintah. Mesin yang offline menerima perintah saat online lagi.
- Password mesin tidak ikut ditransfer; atur ulang di mesin tujuan bila karyawan memakai password.
- **Uji dulu di 2 mesin** (salin 1 karyawan, lalu coba absen di mesin tujuan) sebelum transfer massal.
  Firmware lama ada yang hanya menerima data user tanpa sidik jari; kalau begitu, karyawan daftar
  ulang sidik jari di mesin tujuan.
- Template sidik jari disimpan di database Shigeru HR (tabel `adms_fp`) untuk keperluan transfer,
  tidak pernah ditampilkan di web maupun log. Template ini ikut masuk ke file backup database (tidak terenkripsi),
  jadi jaga folder backup (`C:\shigeru-hr-backup`) dan salinannya sama ketatnya dengan data gaji.

## Zona waktu mesin (outlet WITA / WIT)

Server menyetel jam mesin setiap kali mesin tersambung, memakai zona waktu yang diatur di **Atur → Zona waktu mesin**
(default WIB). Untuk outlet di Bali, NTB, NTT, Sulawesi, Kalimantan Selatan/Timur/Utara pilih **WITA**; Maluku/Papua **WIT**.
Scan selalu dicatat dengan jam setempat outlet.

Bila outlet WITA sempat memakai WIB (jam scan 1 jam lebih awal):
1. Ubah zona di **Atur** lalu Simpan. Server mengantrekan `CHECK` supaya mesin langsung tersambung ulang.
2. Cek jam di layar mesin sudah benar (jam setempat). Log server menulis `zona waktu WITA (TimeZone=8) dikirim ke mesin`.
3. Koreksi scan yang terlanjur tercatat WIB (pratinjau dulu, lalu terapkan):
   ```powershell
   cd C:\shigeru-hr; node --env-file=.env scripts/adms.js geser-jam <SN>
   cd C:\shigeru-hr; node --env-file=.env scripts/adms.js geser-jam <SN> --ya
   ```
   Default: scan kiriman langsung sejak mesin pertama tersambung ke server ini sampai zona baru dikirim digeser
   +1 jam (WITA). Scan impor USB tidak disentuh, dan scan yang sudah dikoreksi tidak tergeser dua kali.
   Rentang bisa diatur dengan `--dari="yyyy-MM-dd HH:mm" --sampai="yyyy-MM-dd HH:mm"`.
4. Klik **Sync dari ADMS** lagi di menu Absensi untuk periode yang terkena.

## Perintah kelola mesin

| Perintah | Fungsi |
|---|---|
| `node --env-file=.env scripts/adms.js list` | Daftar mesin, status disetujui, IP, terakhir tersambung, jumlah scan |
| `... approve <SN> "Nama Toko"` | Setujui mesin |
| `... revoke <SN>` | Batalkan persetujuan (mis. mesin dipindah atau hilang) |
| `... refetch <SN\|all> [yyyy-MM-dd]` | Minta mesin kirim ulang log sejak tanggal tersebut |
| `... import-usb <SN> <file>` | Impor file attlog dari flashdisk |

## Kalau ada masalah

| Gejala | Cek |
|---|---|
| Mesin tidak muncul di `list` | IP/port di mesin; mesin bisa internet; port 8081 terbuka di Windows Firewall **dan** di panel penyedia VPS; tes `http://IP:8081/` dari HP |
| Mesin muncul, jumlah scan 0 | Tunggu beberapa menit; cek jam mesin; jalankan `refetch` |
| Menu Absensi: "Bridge ADMS merespons error (401)" | `ADMS_BRIDGE_KEY` di `.env` berubah; restart service |
| Menu Absensi: "Gagal menghubungi http://127.0.0.1:8899" | `ADMS_PORT`/`ADMS_BRIDGE_PORT` belum diisi, atau service belum direstart. Cek log |
| "Badge 'xxx' tidak ditemukan di Data Master" | User ID di mesin belum ada di Master Karyawan |
| Log: `Worker berhenti` | Lihat baris error di atasnya (biasanya koneksi database) |

## Catatan keamanan

- Mesin X105 mengirim data lewat **HTTP biasa** (tidak terenkripsi). Isinya hanya User ID dan jam scan.
- Port 8081 hanya melayani protokol mesin (`/iclock/...`); jalur lain menjawab `Not Found`.
- Scan dari mesin yang belum disetujui tidak pernah dipakai untuk absensi/payroll.
- Bridge `/scan` hanya mendengarkan di 127.0.0.1 dan wajib memakai key.
