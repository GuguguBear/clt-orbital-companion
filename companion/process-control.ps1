<#
  CLT // ORBITAL - local process-control helper.

  The Node companion owns this helper and writes one validated JSON request per
  line on stdin:
    { "requestId": "...", "action": "kill-process", "pid": 1234, "name": "notepad" }

  Each response is one compact JSON line. The helper re-checks the live process
  name before terminating anything, refuses Windows-critical processes and the
  companion's own process, and supports -DryRun for tests. It never enumerates
  processes for the front-end and never logs command lines.
#>
param(
  [switch]$DryRun,
  [int]$TargetPid = 0,
  [string]$Name = '',
  [string]$RequestId = ''
)

$ErrorActionPreference = 'Stop'

$script:ProtectedNames = @(
  'system', 'idle', 'registry', 'memory compression', 'secure system',
  'smss', 'csrss', 'wininit', 'winlogon', 'services', 'lsass', 'lsaiso', 'lsm',
  'msmpeng', 'fontdrvhost'
)

function ConvertTo-CltProcessName {
  param([string]$Value)
  if (-not $Value) { return '' }
  return ([regex]::Replace($Value.Trim().ToLowerInvariant(), '\.exe$', '')).Trim()
}

function Invoke-CltProcessControl {
  param(
    [int]$TargetPid,
    [string]$ExpectedName,
    [switch]$TestOnly
  )

  $expected = ConvertTo-CltProcessName -Value $ExpectedName
  if ($TargetPid -lt 4 -or $TargetPid -gt 2147483647) { return @{ ok = $false; reason = 'invalid-pid' } }
  if (-not $expected -or $expected.Length -gt 80) { return @{ ok = $false; reason = 'invalid-name' } }
  if ($TargetPid -eq $PID -or $script:ProtectedNames -contains $expected) {
    return @{ ok = $false; reason = 'protected' }
  }

  $proc = Get-Process -Id $TargetPid -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $proc) { return @{ ok = $false; reason = 'not-found' } }

  $actual = ConvertTo-CltProcessName -Value ([string]$proc.ProcessName)
  if ($actual -ne $expected) { return @{ ok = $false; reason = 'name-mismatch' } }
  if ($script:ProtectedNames -contains $actual) { return @{ ok = $false; reason = 'protected' } }

  if ($DryRun -or $TestOnly) {
    return @{ ok = $true; pid = $TargetPid; name = $actual; reason = 'dry-run' }
  }

  try {
    Stop-Process -Id $TargetPid -Force -ErrorAction Stop
    return @{ ok = $true; pid = $TargetPid; name = $actual }
  } catch {
    if ($_.Exception -is [System.UnauthorizedAccessException]) {
      return @{ ok = $false; reason = 'access-denied' }
    }
    if ($_.Exception -is [System.ArgumentException]) {
      return @{ ok = $false; reason = 'not-found' }
    }
    return @{ ok = $false; reason = 'kill-failed' }
  }
}

function Write-CltResponse {
  param($Response, [string]$Id = '')
  if ($Id) { $Response['requestId'] = $Id }
  [Console]::Out.WriteLine(($Response | ConvertTo-Json -Compress -Depth 4))
  [Console]::Out.Flush()
}

if ($TargetPid -gt 0) {
  try {
    $result = Invoke-CltProcessControl -TargetPid $TargetPid -ExpectedName $Name -TestOnly:$DryRun
  } catch {
    $result = @{ ok = $false; reason = 'kill-failed' }
  }
  Write-CltResponse -Response $result -Id $RequestId
  if ($result.ok) { exit 0 } else { exit 2 }
}

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $text = $line.Trim()
  if (-not $text) { continue }
  $request = $null
  try { $request = $text | ConvertFrom-Json } catch { $request = $null }
  if (-not $request -or [string]$request.action -ne 'kill-process') {
    Write-CltResponse -Response @{ ok = $false; reason = 'bad-request' } -Id ''
    continue
  }
  $rid = ''
  if ($request.requestId) { $rid = [string]$request.requestId }
  if ($rid.Length -gt 80) { $rid = $rid.Substring(0, 80) }
  try {
    $targetPid = [int]$request.pid
    $result = Invoke-CltProcessControl -TargetPid $targetPid -ExpectedName ([string]$request.name)
  } catch {
    $result = @{ ok = $false; reason = 'kill-failed' }
  }
  Write-CltResponse -Response $result -Id $rid
}
