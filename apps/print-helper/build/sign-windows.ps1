# Authenticode-sign a Windows binary in CI. Skips (exit 0) when the certificate secret is absent.
# Usage: pwsh build/sign-windows.ps1 -File dist/pos-print-helper-windows-x64.exe
# Env: WINDOWS_CERT_PFX_BASE64 (base64 PFX), WINDOWS_CERT_PASSWORD.
param([Parameter(Mandatory = $true)][string]$File)
$ErrorActionPreference = 'Stop'

if (-not $env:WINDOWS_CERT_PFX_BASE64) {
  Write-Host 'WINDOWS_CERT_PFX_BASE64 not set: leaving the binary unsigned.'
  exit 0
}

$signtool = Get-ChildItem -Path "${env:ProgramFiles(x86)}\Windows Kits\10\bin" -Recurse -Filter signtool.exe -ErrorAction SilentlyContinue |
  Where-Object { $_.FullName -match '\\x64\\' } | Sort-Object FullName -Descending | Select-Object -First 1
if (-not $signtool) { throw 'signtool.exe not found (install the Windows SDK).' }

$tempDir = if ($env:RUNNER_TEMP) { $env:RUNNER_TEMP } else { [IO.Path]::GetTempPath() }
$pfx = Join-Path $tempDir 'codesign.pfx'
[IO.File]::WriteAllBytes($pfx, [Convert]::FromBase64String($env:WINDOWS_CERT_PFX_BASE64))
try {
  & $signtool.FullName sign /fd SHA256 /f $pfx /p $env:WINDOWS_CERT_PASSWORD `
    /tr http://timestamp.digicert.com /td SHA256 $File
  if ($LASTEXITCODE -ne 0) { throw "signtool sign failed ($LASTEXITCODE)" }
  & $signtool.FullName verify /pa /v $File
  if ($LASTEXITCODE -ne 0) { throw "signtool verify failed ($LASTEXITCODE)" }
  Write-Host "Signed and verified $File"
} finally {
  Remove-Item -Force $pfx -ErrorAction SilentlyContinue
}
