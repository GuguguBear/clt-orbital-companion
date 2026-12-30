<#
  CLT // ORBITAL - single full-feature local companion launcher.
  Elevation is used for AMD Ryzen CPU temperature, and the same session enables
  new Windows toast notifications, media controls, protected process termination
  (token required) and on-demand network diagnostics (shared token).
  Loopback only; close the window or press Ctrl+C to stop.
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
  Write-Host '[CLT] The full companion needs administrator approval for CPU temperature.'
  Write-Host '[CLT] Everything else is included in the same launch: live telemetry, notifications, media controls,'
  Write-Host '[CLT] protected process termination, and on-demand network diagnostics.'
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
try { $Host.UI.RawUI.WindowTitle = 'CLT // ORBITAL - Full Local Companion (administrator)' } catch {}

$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
  Write-Host '[CLT] Node.js 20+ was not found in PATH. Install it and try again.'
  [void](Read-Host 'Press Enter to close')
  exit 1
}

Write-Host '[CLT] CLT // ORBITAL - FULL local companion'
Write-Host '[CLT] Included: real telemetry, CPU temperature attempt, Windows toast notifications, media controls,'
Write-Host '[CLT] protected process termination, and on-demand network diagnostics.'
Write-Host '[CLT] Loopback only (ws://127.0.0.1:17890). No data is uploaded. Keep this window open.'

# A previous launcher may still own the loopback port. Only offer to stop a
# verified companion process, and only after explicit confirmation in this window.
$port = 17890
if ($env:CLT_COMPANION_PORT) {
  $parsedPort = 0
  if ([int]::TryParse([string]$env:CLT_COMPANION_PORT, [ref]$parsedPort)) { $port = $parsedPort }
}
try {
  $listener = Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue | Select-Object -First 1
} catch {
  $listener = $null
}
if ($listener) {
  $oldPid = [int]$listener.OwningProcess
  $oldProcess = Get-CimInstance Win32_Process -Filter "ProcessId=$oldPid" -ErrorAction SilentlyContinue
  $oldIsCompanion = $false
  if ($oldProcess -and $oldProcess.Name -match '^node(\.exe)?$' -and $oldProcess.CommandLine -match 'companion[\\/]+server\.mjs') {
    $oldIsCompanion = $true
  }
  if (-not $oldIsCompanion) {
    Write-Host "[CLT] Port $port is already in use by PID $oldPid. Close that program or set CLT_COMPANION_PORT and try again."
    [void](Read-Host 'Press Enter to close')
    exit 1
  }
  Write-Host "[CLT] An older CLT companion is already running (PID $oldPid) on port $port."
  $answer = Read-Host 'Stop it and start the full-feature companion? [Y/N]'
  if ($answer -notmatch '^(?i:y|yes)$') {
    Write-Host '[CLT] Cancelled. Close the old companion window, then run this shortcut again.'
    exit 1
  }
  try {
    Stop-Process -Id $oldPid -Force -ErrorAction Stop
    Write-Host "[CLT] Stopped old companion PID $oldPid."
    Start-Sleep -Milliseconds 900
  } catch {
    Write-Host "[CLT] Could not stop the old companion: $($_.Exception.Message)"
    [void](Read-Host 'Press Enter to close')
    exit 1
  }
}

# The token is stored in .clt-process-token at the repository root (git-ignored).
# It is never put on the PowerShell/UAC command line; only the elevated Node
# process receives it, and it is printed here for the one-time wallpaper setup.
$tokenOutput = & $node.Source 'companion\process-token.mjs'
$tokenCode = $LASTEXITCODE
$token = (($tokenOutput | Select-Object -Last 1) + '').Trim()
if ($tokenCode -ne 0 -or $token.Length -lt 32) {
  Write-Host '[CLT] Could not create or read the local shared token (.clt-process-token).'
  Write-Host '[CLT] Check write access to the repository folder and try again.'
  [void](Read-Host 'Press Enter to close')
  exit 1
}

Write-Host ''
Write-Host '[CLT] Paste this shared token into Wallpaper Engine > Local Companion > companion_token:'
Write-Host ''
Write-Host "      $token"
Write-Host ''
Write-Host '[CLT] It unlocks protected process termination and on-demand network diagnostics.'
Write-Host '[CLT] The token is saved in .clt-process-token (ignored by git). Keep it private.'
Write-Host '[CLT] If notifications are unavailable, check Windows notification access and restart this launcher.'
Write-Host ''

& $node.Source 'companion\server.mjs' '--notifications' '--allow-process-control' '--token' $token
$code = $LASTEXITCODE
if ($code -ne 0) { Write-Host "[CLT] Companion exited with code $code." }
Write-Host ''
Write-Host '[CLT] Companion stopped. Press Enter to close this window.'
[void](Read-Host)
exit $code
