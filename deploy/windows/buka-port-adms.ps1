<#
  Buka port ADMS (mesin finger) di Windows Firewall, TANPA mematikan firewall.
  Jalankan di PowerShell "Run as Administrator":

    powershell -ExecutionPolicy Bypass -File C:\shigeru-hr\deploy\windows\buka-port-adms.ps1

  Skrip ini juga memastikan firewall menyala di semua profil, dan menampilkan port lain yang
  terbuka untuk umum supaya bisa dicek.
#>
param([int]$Port = 8081)
$ErrorActionPreference = "Stop"

# 1. Firewall wajib menyala (penyebab insiden ransomware di VPS lama: firewall dimatikan total).
Set-NetFirewallProfile -Profile Domain, Private, Public -Enabled True
Write-Host "Firewall menyala di semua profil."

# 2. Aturan masuk khusus port ADMS
$nama = "Shigeru HR - ADMS mesin finger (TCP $Port)"
Get-NetFirewallRule -DisplayName $nama -ErrorAction SilentlyContinue | Remove-NetFirewallRule
New-NetFirewallRule -DisplayName $nama -Direction Inbound -Action Allow -Protocol TCP -LocalPort $Port -Profile Any | Out-Null
Write-Host "Aturan dibuat: $nama"

# 3. Pastikan port internal TIDAK dibuka untuk umum
foreach ($p in 3100, 5432, 8899) {
  $terbuka = Get-NetFirewallPortFilter -Protocol TCP -ErrorAction SilentlyContinue |
    Where-Object { $_.LocalPort -eq "$p" } | Get-NetFirewallRule | Where-Object { $_.Enabled -eq "True" -and $_.Direction -eq "Inbound" -and $_.Action -eq "Allow" }
  if ($terbuka) { Write-Warning "Port $p dibuka oleh aturan: $($terbuka.DisplayName -join ', '). Port ini seharusnya hanya dipakai di dalam VPS." }
}

# 4. Cek service mendengarkan
$listen = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
if ($listen) { Write-Host "OK: ada proses yang mendengarkan port $Port (PID $($listen[0].OwningProcess))." }
else { Write-Warning "Belum ada yang mendengarkan port $Port. Pastikan ADMS_PORT=$Port di .env lalu restart service ShigeruHR." }

try {
  $ip = Invoke-RestMethod -UseBasicParsing -TimeoutSec 10 https://api.ipify.org
  Write-Host "Isi di mesin finger: Server Address = $ip, Server Port = $Port"
} catch {
  Write-Host "Isi di mesin finger: Server Address = IP publik VPS, Server Port = $Port"
}
