param([Parameter(Mandatory=$true)][string]$ImagePath,[switch]$NoHistory)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null=[Windows.ApplicationModel.DataTransfer.Clipboard,Windows.ApplicationModel.DataTransfer,ContentType=WindowsRuntime]
$null=[Windows.Storage.Streams.RandomAccessStreamReference,Windows.Storage.Streams,ContentType=WindowsRuntime]
$null=[Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]
$await=[System.WindowsRuntimeSystemExtensions].GetMethods()|Where-Object {$_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetGenericArguments().Count -eq 1 -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'}|Select-Object -First 1
function Get-BitmapReference([string]$filePath){
 $operation=[Windows.Storage.StorageFile]::GetFileFromPathAsync([IO.Path]::GetFullPath($filePath))
 $task=$await.MakeGenericMethod([Windows.Storage.StorageFile]).Invoke($null,@($operation))
 $file=$task.GetAwaiter().GetResult()
 [Windows.Storage.Streams.RandomAccessStreamReference]::CreateFromFile($file)
}
function Write-Bitmap($reference,[bool]$allowHistory){
 $package=New-Object Windows.ApplicationModel.DataTransfer.DataPackage
 $package.SetBitmap($reference)
 $options=New-Object Windows.ApplicationModel.DataTransfer.ClipboardContentOptions
 $options.IsAllowedInHistory=$allowHistory
 $options.IsRoamable=$false
 for($attempt=0;$attempt -lt 5;$attempt++){
  if([Windows.ApplicationModel.DataTransfer.Clipboard]::SetContentWithOptions($package,$options)){break}
  if($attempt -eq 4){throw 'Clipboard write was rejected.'}
  Start-Sleep -Milliseconds 50
 }
 [Windows.ApplicationModel.DataTransfer.Clipboard]::Flush()
}
Write-Bitmap (Get-BitmapReference $ImagePath) (!$NoHistory)
