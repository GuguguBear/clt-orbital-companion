<#
  CLT // ORBITAL - local media-control helper.

  Reads whitelisted action names from stdin, one per line, and injects the
  matching Windows media/volume key. The Node server owns the process and only
  writes validated actions. No administrator rights are required.
#>
param(
  [string]$Action = '',
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class CltMediaKeys {
  [DllImport("user32.dll", SetLastError = true)]
  private static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
  public static void Press(byte key) {
    keybd_event(key, 0, 0, UIntPtr.Zero);
    System.Threading.Thread.Sleep(15);
    keybd_event(key, 0, 2, UIntPtr.Zero);
  }
}
"@

$script:KeyMap = @{
  prev      = 0xB1
  next      = 0xB0
  playpause = 0xB3
  mute      = 0xAD
  volup     = 0xAF
  voldown   = 0xAE
}

function Invoke-MediaControlAction {
  param([string]$Name)
  if (-not $Name -or -not $script:KeyMap.ContainsKey($Name)) { return $false }
  if (-not $DryRun) {
    [CltMediaKeys]::Press([byte]$script:KeyMap[$Name])
  }
  return $true
}

if ($Action) {
  if (Invoke-MediaControlAction -Name $Action) {
    [Console]::Out.WriteLine('ok')
    exit 0
  }
  [Console]::Out.WriteLine('err')
  exit 2
}

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $name = $line.Trim()
  $ok = $false
  try { $ok = Invoke-MediaControlAction -Name $name } catch { $ok = $false }
  [Console]::Out.WriteLine($(if ($ok) { 'ok' } else { 'err' }))
  [Console]::Out.Flush()
}
