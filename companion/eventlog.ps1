<#
  CLT // ORBITAL - optional local Windows event source (opt-in, Windows 10/11).

  Polls only new Critical/Error records in the System and Application logs and
  writes compact JSON lines to stdout:
    {"type":"ready","buckets":["security"],"logs":[...]}
    {"type":"events","data":[ ... clt-hud v1 events ... ]}
    {"type":"unavailable","reason":"..."}

  Existing records at start are used only as a RecordId baseline and are never
  emitted. The Security log is not read. No account, network, clipboard, screen,
  or stored notification history is accessed. -SelfTest uses synthetic fixtures.
#>
param(
  [int]$IntervalMs = 1600,
  [switch]$SelfTest
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {
  [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
  $OutputEncoding = New-Object System.Text.UTF8Encoding($false)
} catch {}

function Write-JsonLine {
  param([object]$Object)
  try {
    $json = $Object | ConvertTo-Json -Compress -Depth 6
    [Console]::Out.WriteLine($json)
    [Console]::Out.Flush()
  } catch {}
}

function Limit-Text {
  param([AllowNull()][object]$Value, [int]$Max, [switch]$FirstLine)
  if ($null -eq $Value) { return '' }
  $s = [string]$Value
  if ($FirstLine) {
    $lines = @($s -split '\r?\n' | Where-Object { $_.Trim().Length -gt 0 })
    if ($lines.Count -gt 0) { $s = [string]$lines[0] }
  }
  $s = [regex]::Replace($s, '[\x00-\x1F\x7F]+', ' ')
  $s = [regex]::Replace($s, '\s+', ' ').Trim()
  if ($s.Length -gt $Max) { $s = $s.Substring(0, $Max).Trim() }
  return $s
}

if ($SelfTest) {
  $fixtures = @(
    [ordered]@{
      id = 'eventlog-selftest-1'
      ts = [int64]1700000000000
      bucket = 'security'
      app = 'Windows Event Log'
      title = 'Disk error fixture'
      body = 'Microsoft-Windows-Ntfs - System - Event 7'
      severity = 'warning'
    },
    [ordered]@{
      id = 'eventlog-selftest-2'
      ts = [int64]1700000001000
      bucket = 'security'
      app = 'Windows Event Log'
      title = 'Application crash fixture'
      body = 'Application Error - Application - Event 1000'
      severity = 'critical'
    }
  )
  Write-JsonLine ([ordered]@{ type = 'ready'; buckets = @('security'); logs = @('system', 'application'); selfTest = $true })
  Write-JsonLine ([ordered]@{ type = 'events'; data = $fixtures; selfTest = $true })
  exit 0
}

$logNames = @('System', 'Application')

function Get-LatestRecordId {
  param([string]$LogName)
  try {
    $ev = Get-WinEvent -FilterHashtable @{ LogName = $LogName; Level = 1, 2 } -MaxEvents 1 -ErrorAction Stop
    if ($null -ne $ev) { return [int64]$ev.RecordId }
    return [int64]0
  } catch {
    $message = ''
    try { $message = [string]$_.Exception.Message } catch {}
    if ($message -match 'No events were found') { return [int64]0 }
    throw
  }
}

function ConvertTo-EventItem {
  param([object]$Event, [string]$LogName)
  try {
    $provider = Limit-Text $Event.ProviderName 100
    if (-not $provider) { $provider = 'Windows' }
    $eventId = [string]$Event.Id
    $logKey = ([regex]::Replace($LogName, '[^A-Za-z0-9]+', '').ToLowerInvariant())
    $title = Limit-Text $Event.Message 220 -FirstLine
    if (-not $title) { $title = "$provider event $eventId" }
    $severity = 'warning'
    if ([int]$Event.Level -eq 1) { $severity = 'critical' }
    $ts = [int64]0
    try {
      $dto = [DateTimeOffset]$Event.TimeCreated
      $ts = $dto.ToUnixTimeMilliseconds()
    } catch {
      $ts = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    }
    return [ordered]@{
      id = "eventlog-$logKey-$([string]$Event.RecordId)"
      ts = $ts
      bucket = 'security'
      app = 'Windows Event Log'
      title = $title
      body = Limit-Text "$provider - $LogName - Event $eventId" 600
      severity = $severity
    }
  } catch {
    return $null
  }
}

$activeLogs = New-Object System.Collections.ArrayList
$watermark = @{}
foreach ($logName in $logNames) {
  try {
    $watermark[$logName] = Get-LatestRecordId $logName
    [void]$activeLogs.Add($logName)
  } catch {
    # Skip a log that is missing, disabled or unreadable. The other log can
    # still provide useful events.
  }
}
if ($activeLogs.Count -eq 0) {
  Write-JsonLine ([ordered]@{ type = 'unavailable'; bucket = 'security'; reason = 'event-log-unavailable' })
  exit 5
}
Write-JsonLine ([ordered]@{ type = 'ready'; buckets = @('security'); logs = @($activeLogs); ignored = 0 })

$failures = 0
while ($true) {
  Start-Sleep -Milliseconds ([Math]::Max(500, $IntervalMs))
  $newItems = New-Object System.Collections.ArrayList
  $hadRealFailure = $false
  foreach ($logName in $activeLogs) {
    try {
      $list = @(Get-WinEvent -FilterHashtable @{ LogName = $logName; Level = 1, 2 } -MaxEvents 16 -ErrorAction Stop)
      if ($list.Count -eq 0) { continue }
      $maxId = [int64]0
      foreach ($ev in $list) {
        if ([int64]$ev.RecordId -gt $maxId) { $maxId = [int64]$ev.RecordId }
      }
      $old = [int64]$watermark[$logName]
      $fresh = @($list | Where-Object { [int64]$_.RecordId -gt $old } | Sort-Object RecordId)
      if ($maxId -gt $old) { $watermark[$logName] = $maxId }
      foreach ($ev in $fresh) {
        if ($newItems.Count -ge 16) { break }
        $item = ConvertTo-EventItem $ev $logName
        if ($null -ne $item) { [void]$newItems.Add($item) }
      }
    } catch {
      $message = ''
      try { $message = [string]$_.Exception.Message } catch {}
      if ($message -notmatch 'No events were found') {
        $hadRealFailure = $true
      }
    }
  }
  if ($hadRealFailure) {
    $failures += 1
    if ($failures -ge 12) {
      Write-JsonLine ([ordered]@{ type = 'unavailable'; bucket = 'security'; reason = 'query-failed' })
      exit 5
    }
  } else {
    $failures = 0
  }
  if ($newItems.Count -gt 0) {
    Write-JsonLine ([ordered]@{ type = 'events'; data = @($newItems) })
  }
}
