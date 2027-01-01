param(
  [Parameter(Mandatory = $true)][string]$Target,
  [Parameter(Mandatory = $true)][string]$WorkingDirectory,
  [string]$DesktopDirectory = '',
  [string]$StartMenuDirectory = '',
  [string]$UninstallScript = '',
  [switch]$SkipDesktop,
  [switch]$SkipStartMenu
)

$ErrorActionPreference = 'Stop'

function New-CLTShortcut {
  param(
    [Parameter(Mandatory = $true)][string]$Path,
    [Parameter(Mandatory = $true)][string]$ShortcutTarget,
    [string]$ShortcutWorkDir = '',
    [string]$Icon = '',
    [string]$Description = '',
    [string]$Arguments = ''
  )
  $shell = New-Object -ComObject WScript.Shell
  $shortcut = $shell.CreateShortcut($Path)
  $shortcut.TargetPath = $ShortcutTarget
  if ($ShortcutWorkDir) { $shortcut.WorkingDirectory = $ShortcutWorkDir }
  if ($Icon) { $shortcut.IconLocation = $Icon }
  if ($Description) { $shortcut.Description = $Description }
  if ($Arguments) { $shortcut.Arguments = $Arguments }
  $shortcut.Save()
  Write-Output $Path
}

if (-not $SkipDesktop) {
  if ($DesktopDirectory) { $desktop = $DesktopDirectory } else { $desktop = [Environment]::GetFolderPath('Desktop') }
  if (-not $desktop) { throw 'Desktop folder is unavailable.' }
  New-Item -ItemType Directory -Force -Path $desktop | Out-Null
  New-CLTShortcut -Path (Join-Path $desktop 'CLT ORBITAL.lnk') -ShortcutTarget $Target `
    -ShortcutWorkDir $WorkingDirectory -Icon ($Target + ',0') -Description 'CLT // ORBITAL Companion'
}

if (-not $SkipStartMenu) {
  if ($StartMenuDirectory) { $programs = $StartMenuDirectory } else { $programs = [Environment]::GetFolderPath('Programs') }
  if (-not $programs) { throw 'Start Menu folder is unavailable.' }
  New-Item -ItemType Directory -Force -Path $programs | Out-Null
  New-CLTShortcut -Path (Join-Path $programs 'CLT ORBITAL.lnk') -ShortcutTarget $Target `
    -ShortcutWorkDir $WorkingDirectory -Icon ($Target + ',0') -Description 'CLT // ORBITAL Companion'
  if ($UninstallScript -and (Test-Path -LiteralPath $UninstallScript)) {
    $powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $arguments = '-NoProfile -ExecutionPolicy Bypass -File "' + $UninstallScript + '"'
    New-CLTShortcut -Path (Join-Path $programs 'Uninstall CLT ORBITAL.lnk') -ShortcutTarget $powershell `
      -ShortcutWorkDir (Split-Path -Parent $UninstallScript) -Icon ($Target + ',0') `
      -Description 'Uninstall CLT // ORBITAL' -Arguments $arguments
  }
}
