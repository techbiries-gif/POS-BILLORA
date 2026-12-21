# Install the POS print helper for the current user (no administrator rights needed).
#   .\install.ps1 [-Binary <path to pos-print-helper-windows-x64.exe>]
# Copies the exe to %LOCALAPPDATA%\pos-print-helper, registers the Scheduled Task
# "POS Print Helper" (runs at logon of this user, restarts on failure 3 x 1 min),
# starts it now and checks GET /v1/hello within 10 seconds. Safe to run again.
# PowerShell 5.1 compatible.
[CmdletBinding()]
param(
  [string]$Binary
)

$ErrorActionPreference = 'Stop'
$TaskName = 'POS Print Helper'
$InstallDir = Join-Path $env:LOCALAPPDATA 'pos-print-helper'
$Exe = Join-Path $InstallDir 'pos-print-helper.exe'
$Wrapper = Join-Path $InstallDir 'pos-print-helper.vbs'

if (-not $Binary) {
  foreach ($name in 'pos-print-helper-windows-x64.exe', 'pos-print-helper.exe') {
    $candidate = Join-Path $PSScriptRoot $name
    if (Test-Path -LiteralPath $candidate) { $Binary = $candidate; break }
  }
}
if (-not $Binary -or -not (Test-Path -LiteralPath $Binary)) {
  Write-Error "Helper binary not found. Pass -Binary <path to pos-print-helper-windows-x64.exe>."
  exit 1
}

New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null

function Get-Hash([string]$Path) {
  if (Test-Path -LiteralPath $Path) { return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash }
  return $null
}

# Stop the running helper before replacing the exe (Windows locks running files).
$existing = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
$exeChanged = (Get-Hash $Binary) -ne (Get-Hash $Exe)
if ($exeChanged) {
  if ($existing) { Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue }
  Get-Process -Name 'pos-print-helper' -ErrorAction SilentlyContinue | Stop-Process -Force
  Start-Sleep -Milliseconds 500
  Copy-Item -LiteralPath $Binary -Destination $Exe -Force
  Write-Host "Binary: $Exe (updated)"
} else {
  Write-Host "Binary: $Exe (unchanged)"
}

# The helper is a console program. Started directly by a Scheduled Task with an
# interactive logon it would open a console window that the cashier could close
# by accident. wscript.exe //B runs this one-line wrapper, and the wrapper starts
# the exe with window style 0 (hidden). The VBS route works on every Windows 10/11
# version, unlike "conhost.exe --headless" (1809+ only).
$vbs = 'CreateObject("WScript.Shell").Run """" & "' + $Exe + '" & """", 0, False'
$currentVbs = $null
if (Test-Path -LiteralPath $Wrapper) { $currentVbs = (Get-Content -LiteralPath $Wrapper -Raw).TrimEnd() }
if ($currentVbs -ne $vbs) {
  Set-Content -LiteralPath $Wrapper -Value $vbs -Encoding ASCII
}

$user = "$env:USERDOMAIN\$env:USERNAME"
$action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument "//B //Nologo `"$Wrapper`"" -WorkingDirectory $InstallDir
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet `
  -RestartCount 3 `
  -RestartInterval (New-TimeSpan -Minutes 1) `
  -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -MultipleInstances IgnoreNew

try {
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger `
    -Principal $principal -Settings $settings `
    -Description 'Local printing bridge for the POS web app (listens on 127.0.0.1:9123).' `
    -Force | Out-Null
} catch [System.UnauthorizedAccessException] {
  Write-Error "Windows refused to register the task for your user ($($_.Exception.Message)). Ask your administrator to allow scheduled tasks for your account, or run this script once from an administrator PowerShell."
  exit 1
}
Write-Host "Task:   '$TaskName' registered (at logon of $user)"

# Start it now. wscript returns immediately, so make sure only one helper runs.
if (-not (Get-Process -Name 'pos-print-helper' -ErrorAction SilentlyContinue)) {
  Start-ScheduledTask -TaskName $TaskName
}

$deadline = (Get-Date).AddSeconds(10)
while ((Get-Date) -lt $deadline) {
  try {
    $hello = Invoke-RestMethod -Uri 'http://127.0.0.1:9123/v1/hello' -TimeoutSec 2
    Write-Host "Helper is answering on http://127.0.0.1:9123/v1/hello (version $($hello.version))"
    exit 0
  } catch {
    Start-Sleep -Milliseconds 500
  }
}
Write-Error 'The helper did not answer /v1/hello within 10 seconds. Check the logs in %LOCALAPPDATA%\pos-print-helper\logs.'
exit 1
