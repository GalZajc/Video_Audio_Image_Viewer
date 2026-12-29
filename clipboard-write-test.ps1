param([Parameter(Mandatory=$true)][string]$ImagePath)
& (Join-Path $PSScriptRoot 'clipboard-write.ps1') -ImagePath $ImagePath -NoHistory
