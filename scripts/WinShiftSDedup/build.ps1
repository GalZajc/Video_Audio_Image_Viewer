$ErrorActionPreference = 'Stop'
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$cs = Join-Path $dir 'WinShiftSDedup.cs'
$exe = Join-Path $dir 'WinShiftSDedup.exe'

$csc = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$rt = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\System.Runtime.WindowsRuntime.dll'
$w1 = 'C:\Windows\System32\WinMetadata\Windows.ApplicationModel.winmd'
$w2 = 'C:\Windows\System32\WinMetadata\Windows.Storage.winmd'
$w3 = 'C:\Windows\System32\WinMetadata\Windows.Foundation.winmd'

& $csc /nologo /optimize+ /target:winexe /out:$exe /r:$rt /r:$w1 /r:$w2 /r:$w3 /r:System.Runtime.dll /r:System.Runtime.InteropServices.WindowsRuntime.dll /r:System.Windows.Forms.dll $cs
if ($LASTEXITCODE -ne 0) { throw "Compilation failed with exit code $LASTEXITCODE" }
Write-Host "Built: $exe"
