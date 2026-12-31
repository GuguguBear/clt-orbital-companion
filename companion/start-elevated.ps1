<#
  CLT // ORBITAL - full local companion launcher.

  Default -Tray mode starts the elevated companion without a persistent console
  window and shows a notification-area icon. The icon menu provides status,
  Open AI Console, Copy Shared Token, Open Logs Folder, Restart and Quit.
  Without -Tray the script keeps the old visible console mode for diagnostics.

  Elevation is used for AMD Ryzen CPU temperature and for the ability to end
  protected processes on request. Everything stays on loopback; AI requests,
  neural TTS and optional cloud transcription only run after user action.
#>
param([switch]$Tray)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$appVersion = '0.0.0'
try {
  $package = Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
  if ($package.version) { $appVersion = [string]$package.version }
} catch { }

function Initialize-WinForms {
  if ('System.Windows.Forms.Application' -as [type]) { return }
  Add-Type -AssemblyName System.Windows.Forms
  Add-Type -AssemblyName System.Drawing
}

function Show-ErrorMessage {
  param([string]$Message)
  if ($Tray) {
    try {
      Initialize-WinForms
      [void][System.Windows.Forms.MessageBox]::Show(
        $Message,
        'CLT Companion',
        [System.Windows.Forms.MessageBoxButtons]::OK,
        [System.Windows.Forms.MessageBoxIcon]::Error
      )
    } catch { }
    return
  }
  Write-Host "[CLT] $Message"
  [void](Read-Host 'Press Enter to close')
}

function Stop-WithError {
  param([string]$Message)
  Show-ErrorMessage $Message
  exit 1
}

function Read-UserConfirmation {
  param([string]$PromptText)
  if ($Tray) {
    Initialize-WinForms
    $result = [System.Windows.Forms.MessageBox]::Show(
      $PromptText,
      'CLT Companion',
      [System.Windows.Forms.MessageBoxButtons]::YesNo,
      [System.Windows.Forms.MessageBoxIcon]::Question,
      [System.Windows.Forms.MessageBoxDefaultButton]::Button2
    )
    return ($result -eq [System.Windows.Forms.DialogResult]::Yes)
  }
  $answer = Read-Host $PromptText
  return ($answer -match '^(?i:y|yes)$')
}

function Test-IsAdministrator {
  try {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($identity)
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  } catch {
    return $false
  }
}

function Ensure-RuntimeDependencies {
  param([string]$NodeExe)
  $depsScript = Join-Path $root 'scripts\check-deps.mjs'
  if (-not (Test-Path -LiteralPath $depsScript)) { return }

  $probe = Start-Process -FilePath $NodeExe -ArgumentList @('scripts\check-deps.mjs') -WorkingDirectory $root -WindowStyle Hidden -Wait -PassThru
  if ($null -ne $probe -and $probe.ExitCode -eq 0) { return }

  if ($Tray) {
    Initialize-WinForms
    [void][System.Windows.Forms.MessageBox]::Show(
      'Runtime dependencies are missing or out of date. Click OK to install them. This may take a moment.',
      'CLT Companion',
      [System.Windows.Forms.MessageBoxButtons]::OK,
      [System.Windows.Forms.MessageBoxIcon]::Information
    )
  } else {
    Write-Host '[CLT] Runtime dependencies are missing or out of date. Installing them...'
  }
  $npm = Get-Command npm.cmd -ErrorAction SilentlyContinue
  if (-not $npm) { Stop-WithError 'npm was not found in PATH. Install Node.js 20+ with npm and try again.' }
  $install = Start-Process -FilePath $npm.Source -ArgumentList @('install', '--no-audit', '--no-fund') -WorkingDirectory $root -WindowStyle Hidden -Wait -PassThru
  if ($null -eq $install -or $install.ExitCode -ne 0) {
    Stop-WithError 'Dependency installation failed. Open a terminal in the project folder and run: npm install'
  }
  $verify = Start-Process -FilePath $NodeExe -ArgumentList @('scripts\check-deps.mjs') -WorkingDirectory $root -WindowStyle Hidden -Wait -PassThru
  if ($null -eq $verify -or $verify.ExitCode -ne 0) {
    Stop-WithError 'Runtime dependencies are still incomplete after npm install. Run npm install in the project folder and try again.'
  }
}

function Show-TrayBalloon {
  param([string]$Message, [System.Windows.Forms.ToolTipIcon]$Icon = [System.Windows.Forms.ToolTipIcon]::Info)
  try {
    if ($script:NotifyIcon -and $script:NotifyIcon.Visible) {
      $script:NotifyIcon.ShowBalloonTip(4500, 'CLT Companion', $Message, $Icon)
    }
  } catch { }
}

function Open-AiConsole {
  try {
    Start-Process -FilePath ("http://127.0.0.1:" + [string]$script:AiPort + "/")
  } catch {
    Show-TrayBalloon 'Could not open the default browser.' ([System.Windows.Forms.ToolTipIcon]::Error)
  }
}

function Copy-SharedToken {
  try {
    [System.Windows.Forms.Clipboard]::SetText([string]$script:Token)
    Show-TrayBalloon 'Shared token copied to the clipboard.'
  } catch {
    try {
      Set-Clipboard -Value ([string]$script:Token)
      Show-TrayBalloon 'Shared token copied to the clipboard.'
    } catch {
      Show-TrayBalloon 'Could not copy the token. Read it from .clt-process-token in the project folder.' ([System.Windows.Forms.ToolTipIcon]::Error)
    }
  }
}

function Open-LogsFolder {
  try {
    Start-Process -FilePath ([string]$script:LogDir)
  } catch {
    Show-TrayBalloon ('Could not open logs: ' + [string]$script:LogDir) ([System.Windows.Forms.ToolTipIcon]::Error)
  }
}

function Stop-CompanionChild {
  $proc = $script:CompanionProcess
  $script:CompanionProcess = $null
  if ($null -eq $proc) { return }
  try {
    if (-not $proc.HasExited) {
      $taskkill = Join-Path $env:SystemRoot 'System32\taskkill.exe'
      if (Test-Path -LiteralPath $taskkill) {
        & $taskkill /PID $proc.Id /T /F 2>$null | Out-Null
      } else {
        Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
      }
      try { [void]$proc.WaitForExit(5000) } catch { }
    }
  } catch { }
}

function Rotate-CompanionLogs {
  # Keep the most recent five previous launches of each log stream. Rotation
  # happens at startup because Start-Process redirects truncate their targets.
  foreach ($base in @($script:StdoutLog, $script:StderrLog)) {
    for ($index = 4; $index -ge 1; $index--) {
      $source = $base + '.' + [string]$index
      $target = $base + '.' + [string]($index + 1)
      if (Test-Path -LiteralPath $source) {
        try {
          Remove-Item -LiteralPath $target -Force -ErrorAction SilentlyContinue
          Move-Item -LiteralPath $source -Destination $target -Force
        } catch { }
      }
    }
    if (Test-Path -LiteralPath $base) {
      try {
        $info = Get-Item -LiteralPath $base -ErrorAction Stop
        if ($info.Length -gt 0) {
          Move-Item -LiteralPath $base -Destination ($base + '.1') -Force
        }
      } catch { }
    }
  }
}

function Start-CompanionChild {
  if ($script:CompanionProcess -and -not $script:CompanionProcess.HasExited) { return $true }
  try {
    Rotate-CompanionLogs
    $script:CompanionProcess = Start-Process -FilePath $script:NodeExe -ArgumentList $script:NodeArgs -WorkingDirectory $root -WindowStyle Hidden -RedirectStandardOutput $script:StdoutLog -RedirectStandardError $script:StderrLog -PassThru
    return ($null -ne $script:CompanionProcess)
  } catch {
    $script:CompanionProcess = $null
    return $false
  }
}

function Update-TrayStatus {
  $alive = $false
  if ($script:CompanionProcess) {
    try { $alive = -not $script:CompanionProcess.HasExited } catch { $alive = $false }
  }
  if ($script:StatusItem) {
    if ($alive) { $script:StatusItem.Text = 'Companion: running (PID ' + [string]$script:CompanionProcess.Id + ')' }
    else { $script:StatusItem.Text = 'Companion: stopped' }
  }
  if ($script:OpenConsoleItem) { $script:OpenConsoleItem.Enabled = $alive }
  if ($script:NotifyIcon) {
    if ($alive) { $script:NotifyIcon.Text = 'CLT Companion - running' }
    else { $script:NotifyIcon.Text = 'CLT Companion - stopped' }
  }
  if ($script:WasAlive -eq $true -and -not $alive -and -not $script:Quitting) {
    Show-TrayBalloon 'Companion stopped. Use Restart Companion from the tray menu.'
  }
  if ($alive) { $script:WasAlive = $true }
  elseif (-not $script:Quitting) { $script:WasAlive = $false }
}

$mutexName = 'Local\CLT-ORBITAL-CompanionTray'
if ($Tray) {
  try {
    $existing = [System.Threading.Mutex]::OpenExisting($mutexName)
    $existing.Dispose()
    exit 0
  } catch { }
}

if (-not (Test-IsAdministrator)) {
  if ($Tray) {
    try {
      $argLine = '-NoProfile -ExecutionPolicy Bypass -Sta -WindowStyle Hidden -File "' + $PSCommandPath + '" -Tray'
      Start-Process -FilePath 'powershell.exe' -Verb RunAs -ArgumentList $argLine
      exit 0
    } catch {
      Show-ErrorMessage 'Administrator approval was cancelled. CLT Companion was not started.'
      exit 1
    }
  }
  Write-Host '[CLT] The full companion needs administrator approval for CPU temperature.'
  Write-Host '[CLT] Everything else is included in the same launch: live telemetry, notifications, media controls,'
  Write-Host '[CLT] protected process termination, on-demand network diagnostics, and the local AI Bridge.'
  try {
    $argLine = '-NoProfile -ExecutionPolicy Bypass -File "' + $PSCommandPath + '"'
    Start-Process -FilePath 'powershell.exe' -Verb RunAs -ArgumentList $argLine
    exit 0
  } catch {
    Write-Host '[CLT] Elevation was cancelled. No changes were made.'
    exit 1
  }
}

if ($Tray) {
  try {
    $createdNew = $false
    $script:TrayMutex = New-Object System.Threading.Mutex($true, $mutexName, [ref]$createdNew)
    if (-not $createdNew) {
      try { $script:TrayMutex.Dispose() } catch { }
      exit 0
    }
  } catch {
    Stop-WithError 'Could not create the tray single-instance mutex.'
  }
}

Set-Location -LiteralPath $root
if (-not $Tray) {
  try { $Host.UI.RawUI.WindowTitle = 'CLT // ORBITAL - Full Local Companion (administrator)' } catch { }
}

$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
  Stop-WithError 'Node.js 20+ was not found in PATH. Install it and try again.'
}

Ensure-RuntimeDependencies -NodeExe $node.Source

if (-not $Tray) {
  Write-Host "[CLT] CLT // ORBITAL v$appVersion - FULL local companion"
  Write-Host '[CLT] Included: real telemetry, CPU temperature attempt, Windows toast notifications, media controls,'
  Write-Host '[CLT] protected process termination, on-demand network diagnostics, and the local AI Bridge.'
  Write-Host '[CLT] Loopback only (ws://127.0.0.1:17890). Telemetry stays local. Keep this window open.'
  Write-Host '[CLT] AI requests, neural TTS and optional cloud transcription only run after you configure or use them.'
}

# A previous launcher may still own the loopback port. Only offer to stop a
# verified companion process, and only after explicit confirmation.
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
    Stop-WithError "Port $port is already in use by PID $oldPid. Close that program or set CLT_COMPANION_PORT and try again."
  }
  if (-not (Read-UserConfirmation "An older CLT companion is already running (PID $oldPid) on port $port. Stop it and start the full-feature companion?")) {
    if (-not $Tray) { Write-Host '[CLT] Cancelled. Close the old companion window, then run this shortcut again.' }
    exit 1
  }
  try {
    Stop-Process -Id $oldPid -Force -ErrorAction Stop
    if (-not $Tray) { Write-Host "[CLT] Stopped old companion PID $oldPid." }
    Start-Sleep -Milliseconds 900
  } catch {
    Stop-WithError "Could not stop the old companion: $($_.Exception.Message)"
  }
}

# The AI Bridge can also be started separately with `npm run ai -- --assistant`.
# Only verified CLT AI processes are ever offered for stopping.
$aiPort = 17891
if ($env:CLT_AI_PORT) {
  $parsedAiPort = 0
  if ([int]::TryParse([string]$env:CLT_AI_PORT, [ref]$parsedAiPort)) { $aiPort = $parsedAiPort }
} elseif ($port -lt 65535) {
  $aiPort = $port + 1
}
if ($aiPort -ne $port) {
  try {
    $aiListener = Get-NetTCPConnection -State Listen -LocalPort $aiPort -ErrorAction SilentlyContinue | Select-Object -First 1
  } catch {
    $aiListener = $null
  }
  if ($aiListener) {
    $aiPid = [int]$aiListener.OwningProcess
    $aiProcess = Get-CimInstance Win32_Process -Filter "ProcessId=$aiPid" -ErrorAction SilentlyContinue
    $aiIsClt = $false
    if ($aiProcess -and $aiProcess.Name -match '^node(\.exe)?$' -and $aiProcess.CommandLine) {
      if ($aiProcess.CommandLine -match 'ai[\\/]+standalone\.mjs') { $aiIsClt = $true }
      if ($aiProcess.CommandLine -match 'companion[\\/]+server\.mjs' -and $aiProcess.CommandLine -match '--ai-bridge') { $aiIsClt = $true }
    }
    if (-not $aiIsClt) {
      Stop-WithError "AI port $aiPort is already in use by PID $aiPid. Close that program or set CLT_AI_PORT and try again."
    }
    if (-not (Read-UserConfirmation "An older CLT AI Bridge is already running (PID $aiPid) on port $aiPort. Stop it and continue with the new version?")) {
      if (-not $Tray) { Write-Host '[CLT] Cancelled. Close the old AI Bridge/companion, then run this shortcut again.' }
      exit 1
    }
    try {
      Stop-Process -Id $aiPid -Force -ErrorAction Stop
      if (-not $Tray) { Write-Host "[CLT] Stopped old CLT AI Bridge PID $aiPid." }
      Start-Sleep -Milliseconds 900
    } catch {
      Stop-WithError "Could not stop the old AI Bridge: $($_.Exception.Message)"
    }
  }
}

# The token is stored in .clt-process-token at the repository root (git-ignored).
# It is never put on the PowerShell/UAC command line; only the elevated Node
# child receives it through its own process arguments.
$tokenOutput = & $node.Source 'companion\process-token.mjs'
$tokenCode = $LASTEXITCODE
$token = (($tokenOutput | Select-Object -Last 1) + '').Trim()
if ($tokenCode -ne 0 -or $token.Length -lt 32) {
  Stop-WithError 'Could not create or read the local shared token (.clt-process-token). Check write access to the repository folder and try again.'
}

$nodeBaseArgs = @('companion\server.mjs', '--notifications', '--allow-process-control', '--ai-bridge', '--assistant', '--local-events', '--token', $token)

if (-not $Tray) {
  Write-Host ''
  Write-Host '[CLT] Paste this shared token into Wallpaper Engine > Local Companion > companion_token:'
  Write-Host ''
  Write-Host "      $token"
  Write-Host ''
  Write-Host '[CLT] It unlocks protected process termination and on-demand network diagnostics.'
  Write-Host "[CLT] AI console: http://127.0.0.1:$aiPort/  - enter the shared token printed above."
  Write-Host '[CLT] Desktop AI: press Ctrl+Alt+Space or click the HUD AI button. The microphone opens only after you ask.'
  Write-Host '[CLT] Default replies use Edge neural TTS online; local fallback voice and cloud transcription are available in Voice Settings.'
  Write-Host '[CLT] Local real events are opt-in: real telemetry health alerts and new System/Application errors share the security bucket.'
  Write-Host '[CLT] The token is saved in .clt-process-token (ignored by git). Keep it private.'
  Write-Host ''

  & $node.Source @nodeBaseArgs
  $code = $LASTEXITCODE
  if ($code -ne 0) { Write-Host "[CLT] Companion exited with code $code." }
  Write-Host ''
  Write-Host '[CLT] Companion stopped. Press Enter to close this window.'
  [void](Read-Host)
  exit $code
}

$script:NodeExe = $node.Source
$script:AiPort = $aiPort
$script:Token = $token
$script:WasAlive = $false
$script:Quitting = $false
$script:CompanionProcess = $null
$script:NotifyIcon = $null
$script:StatusItem = $null
$script:OpenConsoleItem = $null
$script:TrayTimer = $null

$script:LogDir = Join-Path (Join-Path $env:LOCALAPPDATA 'CLT-ORBITAL') 'logs'
try {
  New-Item -ItemType Directory -Path $script:LogDir -Force | Out-Null
} catch {
  Stop-WithError "Could not create the companion log directory: $($script:LogDir)"
}
$script:StdoutLog = Join-Path $script:LogDir 'companion.log'
$script:StderrLog = Join-Path $script:LogDir 'companion.err.log'

$script:NodeArgs = @()
$script:NodeArgs += $nodeBaseArgs
$script:NodeArgs += @('--parent-pid', [string]$PID)
if ($env:CLT_COMPANION_VERBOSE -eq '1') { $script:NodeArgs += '--verbose' }

Initialize-WinForms
$script:NotifyIcon = New-Object System.Windows.Forms.NotifyIcon
$script:NotifyIcon.Icon = [System.Drawing.SystemIcons]::Information
$script:NotifyIcon.Text = 'CLT Companion - starting'
$menu = New-Object System.Windows.Forms.ContextMenuStrip

$script:StatusItem = New-Object System.Windows.Forms.ToolStripMenuItem
$script:StatusItem.Text = 'Companion: starting...'
$script:StatusItem.Enabled = $false
[void]$menu.Items.Add($script:StatusItem)
[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))

$script:OpenConsoleItem = New-Object System.Windows.Forms.ToolStripMenuItem
$script:OpenConsoleItem.Text = 'Open AI Console'
$script:OpenConsoleItem.Add_Click({ Open-AiConsole })
[void]$menu.Items.Add($script:OpenConsoleItem)

$copyTokenItem = New-Object System.Windows.Forms.ToolStripMenuItem
$copyTokenItem.Text = 'Copy Shared Token'
$copyTokenItem.Add_Click({ Copy-SharedToken })
[void]$menu.Items.Add($copyTokenItem)

$openLogsItem = New-Object System.Windows.Forms.ToolStripMenuItem
$openLogsItem.Text = 'Open Logs Folder'
$openLogsItem.Add_Click({ Open-LogsFolder })
[void]$menu.Items.Add($openLogsItem)

[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))

$restartItem = New-Object System.Windows.Forms.ToolStripMenuItem
$restartItem.Text = 'Restart Companion'
$restartItem.Add_Click({
  Stop-CompanionChild
  Start-Sleep -Milliseconds 600
  if (Start-CompanionChild) {
    $script:WasAlive = $true
    Update-TrayStatus
  } else {
    $script:WasAlive = $false
    Update-TrayStatus
    Show-TrayBalloon 'Could not restart the companion. Check Open Logs Folder for details.' ([System.Windows.Forms.ToolTipIcon]::Error)
  }
})
[void]$menu.Items.Add($restartItem)

$quitItem = New-Object System.Windows.Forms.ToolStripMenuItem
$quitItem.Text = 'Quit CLT Companion'
$quitItem.Add_Click({
  $script:Quitting = $true
  try { if ($script:TrayTimer) { $script:TrayTimer.Stop() } } catch { }
  Stop-CompanionChild
  try {
    if ($script:NotifyIcon) {
      $script:NotifyIcon.Visible = $false
      $script:NotifyIcon.Dispose()
      $script:NotifyIcon = $null
    }
  } catch { }
  [System.Windows.Forms.Application]::ExitThread()
})
[void]$menu.Items.Add($quitItem)

$script:NotifyIcon.ContextMenuStrip = $menu
$script:NotifyIcon.Add_DoubleClick({ Open-AiConsole })
$script:NotifyIcon.Visible = $true

if (-not (Start-CompanionChild)) {
  try {
    $script:NotifyIcon.Visible = $false
    $script:NotifyIcon.Dispose()
  } catch { }
  Stop-WithError 'Could not start the companion process. Check Node.js and the project folder.'
}

$script:TrayTimer = New-Object System.Windows.Forms.Timer
$script:TrayTimer.Interval = 2000
$script:TrayTimer.Add_Tick({ Update-TrayStatus })
$script:TrayTimer.Start()

Update-TrayStatus
Start-Sleep -Milliseconds 450
$stillAlive = $false
try { $stillAlive = -not $script:CompanionProcess.HasExited } catch { $stillAlive = $false }
if ($stillAlive) {
  Show-TrayBalloon 'Running in the background. Right-click for the shared token, AI console, logs, restart, or quit.'
} else {
  Update-TrayStatus
}

$script:TrayContext = New-Object System.Windows.Forms.ApplicationContext
[System.Windows.Forms.Application]::Run($script:TrayContext)

try { if ($script:TrayTimer) { $script:TrayTimer.Stop() } } catch { }
Stop-CompanionChild
try {
  if ($script:NotifyIcon) {
    $script:NotifyIcon.Visible = $false
    $script:NotifyIcon.Dispose()
    $script:NotifyIcon = $null
  }
} catch { }
try {
  if ($script:TrayMutex) {
    $script:TrayMutex.ReleaseMutex()
    $script:TrayMutex.Dispose()
  }
} catch { }
exit 0
