$ErrorActionPreference = 'Stop'
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$exe = Join-Path $dir 'WinShiftSDedup.exe'
if (-not (Test-Path $exe)) { throw "Missing $exe - run build.ps1 first." }
Set-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name 'WinShiftSDedup' -Value "`"$exe`""
Write-Host "Autostart enabled in HKCU:\Software\Microsoft\Windows\CurrentVersion\Run -> WinShiftSDedup"
