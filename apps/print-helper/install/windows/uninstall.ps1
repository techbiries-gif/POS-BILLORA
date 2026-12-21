# Remove the POS print helper: stops it, deletes the Scheduled Task, the exe and the
# wrapper. The logs folder in %LOCALAPPDATA%\pos-print-helper\logs is kept.
# Safe to run when already removed. PowerShell 5.1 compatible.
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$TaskName = 'POS Print Helper'
$InstallDir = Join-Path $env:LOCALAPPDATA 'pos-print-helper'

if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
  Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
}
Get-Process -Name 'pos-print-helper' -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Milliseconds 500

foreach ($f in 'pos-print-helper.exe', 'pos-print-helper.vbs') {
  Remove-Item -LiteralPath (Join-Path $InstallDir $f) -Force -ErrorAction SilentlyContinue
}
Write-Host "Removed the POS print helper. Logs kept in $InstallDir\logs"
