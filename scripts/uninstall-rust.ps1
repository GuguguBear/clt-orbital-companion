param(
  [switch]$Purge
)

$ErrorActionPreference = 'Stop'
$localRoot = Join-Path $env:LOCALAPPDATA 'CLT-ORBITAL'
$roamingRoot = Join-Path $env:APPDATA 'CLT-ORBITAL'
$desktop = [Environment]::GetFolderPath('Desktop')
$programs = [Environment]::GetFolderPath('Programs')

$running = Get-Process -Name 'clt-backend' -ErrorAction SilentlyContinue
if ($running) {
  Write-Host 'CLT // ORBITAL Companion is still running. Quit it from the tray menu first.'
  Write-Host 'No files were removed.'
  exit 1
}

$links = @()
if ($desktop) { $links += (Join-Path $desktop 'CLT ORBITAL.lnk') }
if ($programs) {
  $links += (Join-Path $programs 'CLT ORBITAL.lnk')
  $links += (Join-Path $programs 'Uninstall CLT ORBITAL.lnk')
}
foreach ($link in $links) {
  if (Test-Path -LiteralPath $link) {
    Remove-Item -LiteralPath $link -Force
    Write-Host "Removed $link"
  }
}

if (Test-Path -LiteralPath $localRoot) {
  Remove-Item -LiteralPath $localRoot -Recurse -Force
  Write-Host "Removed $localRoot"
}

if ($Purge) {
  if (Test-Path -LiteralPath $roamingRoot) {
    Remove-Item -LiteralPath $roamingRoot -Recurse -Force
    Write-Host "Removed $roamingRoot"
  }
  Write-Host 'Removed AI provider settings, action/automation configuration, audit logs and model caches.'
} else {
  Write-Host "Kept user configuration and audit logs at $roamingRoot. Use -Purge to remove them too."
}

Write-Host 'Uninstall complete. Project files and .clt-process-token were not modified.'
$taskName = 'CLT ORBITAL Companion'
& schtasks.exe /Query /TN $taskName *> $null
if ($LASTEXITCODE -eq 0) {
  & schtasks.exe /Delete /TN $taskName /F *> $null
  if ($LASTEXITCODE -eq 0) {
    Write-Host 'Removed the optional logon auto-start task.'
  } else {
    Write-Host "The optional logon task '$taskName' could not be removed without elevation. Disable it from the companion tray menu or remove it in Task Scheduler."
  }
}
