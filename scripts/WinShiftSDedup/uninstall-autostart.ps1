$ErrorActionPreference = 'SilentlyContinue'
Remove-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name 'WinShiftSDedup'
Get-Process -Name 'WinShiftSDedup' | Stop-Process -Force
Write-Host "Autostart removed and running WinShiftSDedup stopped."
