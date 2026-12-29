<#
  CLT // ORBITAL - launch the companion with an elevated token.
  Elevation is optional and is used only to unlock CPU temperature through the
  installed, AMD-signed Ryzen Master SDK CLI. The normal shortcut keeps running
  without administrator rights.
#>
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot

function Test-IsAdministrator {
  try {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($identity)
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  } catch {
    return $false
  }
}

if (-not (Test-IsAdministrator)) {
  Write-Host '[CLT] Administrator approval is needed only for AMD Ryzen CPU temperature.'
  Write-Host '[CLT] The standard companion shortcut still works without elevation (temperature shows --).'
  try {
    $argLine = '-NoProfile -ExecutionPolicy Bypass -File "' + $PSCommandPath + '"'
    Start-Process -FilePath 'powershell.exe' -Verb RunAs -ArgumentList $argLine
    exit 0
  } catch {
    Write-Host '[CLT] Elevation was cancelled. No changes were made.'
    exit 1
  }
}

Set-Location -LiteralPath $root
try { $Host.UI.RawUI.WindowTitle = 'CLT // ORBITAL - Local Companion (Administrator / CPU temperature)' } catch {}

$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
  Write-Host '[CLT] Node.js 20+ was not found in PATH. Install it and try again.'
  exit 1
}

Write-Host '[CLT] Starting the elevated optional local companion at ws://127.0.0.1:17890'
Write-Host '[CLT] CPU temperature: AMD Ryzen Master SDK when installed (else ACPI thermal zone / --).'
Write-Host '[CLT] The companion binds loopback only. Close this window or press Ctrl+C to stop.'
& $node.Source 'companion\server.mjs'
$code = $LASTEXITCODE
if ($code -ne 0) { Write-Host "[CLT] Companion exited with code $code." }
Write-Host ''
Write-Host '[CLT] Companion stopped. Press Enter to close this window.'
[void](Read-Host)
exit $code
