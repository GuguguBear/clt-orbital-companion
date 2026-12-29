<#
  CLT // ORBITAL - optional Windows notification bridge (opt-in, Windows 10/11).

  Polls active toast notifications through UserNotificationListener and writes
  compact JSON lines to stdout:
    {"type":"ready","bucket":"notification","ignored":N}
    {"type":"events","data":[ ... clt-hud v1 events ... ]}
    {"type":"unavailable","bucket":"notification","reason":"..."}

  Privacy: notifications already present when the helper starts are used only
  for their identity and are never converted to text or emitted. Only new
  notifications observed while this process is running are read. Nothing is
  written to disk, sent over the network, or printed to stderr.

  -SelfTest is for automated tests: it formats synthetic fixtures and never
  calls the Windows notification APIs.
#>
param(
  [int]$IntervalMs = 1000,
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
  param([AllowNull()][object]$Value, [int]$Max)
  if ($null -eq $Value) { return '' }
  $s = [string]$Value
  $s = [regex]::Replace($s, '[\x00-\x1F\x7F]+', ' ')
  $s = [regex]::Replace($s, '\s+', ' ').Trim()
  if ($s.Length -gt $Max) { $s = $s.Substring(0, $Max).Trim() }
  return $s
}

function Get-ShortIdHash {
  param([string]$Text)
  try {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
      $bytes = $sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($Text))
      return ([System.BitConverter]::ToString($bytes).Replace('-', '').Substring(0, 10).ToLowerInvariant())
    } finally {
      $sha.Dispose()
    }
  } catch {
    return 'app'
  }
}

function New-NotificationEvent {
  param(
    [AllowNull()][object]$App,
    [AllowNull()][object]$Title,
    [AllowNull()][object]$Body,
    [AllowNull()][object]$EventId,
    [double]$CreatedMs
  )
  $appText = Limit-Text $App 80
  $titleText = Limit-Text $Title 200
  $bodyText = Limit-Text $Body 500
  if (-not $appText) { $appText = 'Windows' }
  if (-not $titleText -and -not $bodyText) { return $null }
  $ts = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  if ($CreatedMs -gt 0) { $ts = [long]$CreatedMs }
  $safeId = Limit-Text $EventId 64
  if (-not $safeId) { $safeId = 'win-' + $ts.ToString() }
  return [ordered]@{
    id = $safeId
    ts = $ts
    bucket = 'notification'
    app = $appText
    title = $titleText
    body = $bodyText
    severity = 'info'
  }
}

if ($SelfTest) {
  $events = @()
  $fixtures = @(
    @{ App = '  CLT Test App  '; Title = "  Hello`r`nWorld  "; Body = 'Body <tag> & "quoted" text'; Id = 'win-selftest-abc123-1'; Ts = 1700000000000 },
    @{ App = ''; Title = 'Only a title'; Body = ''; Id = 'win-selftest-abc123-2'; Ts = 1700000000001 },
    @{ App = 'Long App'; Title = ('T' * 260); Body = ('B' * 620); Id = 'win-selftest-abc123-3'; Ts = 1700000000002 }
  )
  foreach ($f in $fixtures) {
    $ev = New-NotificationEvent -App $f.App -Title $f.Title -Body $f.Body -EventId $f.Id -CreatedMs $f.Ts
    if ($null -ne $ev) { $events += $ev }
  }
  Write-JsonLine ([ordered]@{ type = 'events'; data = @($events); selfTest = $true })
  exit 0
}

function Write-Unavailable {
  param([string]$Reason)
  Write-JsonLine ([ordered]@{ type = 'unavailable'; bucket = 'notification'; reason = $Reason })
}

function Get-NotificationKey {
  param($Item)
  $aumid = ''
  $id = ''
  $ticks = ''
  try { $aumid = [string]$Item.AppInfo.AppUserModelId } catch {}
  try { $id = [string]$Item.Id } catch {}
  try { $ticks = [string]$Item.CreationTime.UtcTicks } catch {}
  return ($aumid + '|' + $id + '|' + $ticks)
}

function Get-NotificationAppName {
  param($Item, [string]$Aumid)
  $name = ''
  try { $name = [string]$Item.AppInfo.DisplayInfo.DisplayName } catch {}
  if (-not $name) { try { $name = [string]$Item.AppInfo.DisplayInfo.Description } catch {} }
  if (-not $name) { $name = $Aumid }
  return (Limit-Text $name 80)
}

function ConvertTo-NotificationEventFromItem {
  param($Item, [string]$Key)
  $aumid = ''
  $sourceId = ''
  $createdMs = 0
  try { $aumid = [string]$Item.AppInfo.AppUserModelId } catch {}
  try { $sourceId = [string]$Item.Id } catch {}
  try { $createdMs = [double]$Item.CreationTime.ToUnixTimeMilliseconds() } catch {
    try { $createdMs = [double][DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() } catch { $createdMs = 0 }
  }

  $parts = New-Object System.Collections.Generic.List[string]
  try {
    foreach ($binding in @($Item.Notification.Visual.Bindings)) {
      try {
        foreach ($element in @($binding.GetTextElements())) {
          $text = ''
          try { $text = [string]$element.Text } catch {}
          if ($text -and $text.Trim()) { [void]$parts.Add($text) }
        }
      } catch {}
    }
  } catch {}
  if ($parts.Count -eq 0) { return $null }

  $title = $parts[0]
  $body = ''
  if ($parts.Count -gt 1) {
    $tail = @()
    for ($i = 1; $i -lt $parts.Count; $i++) { $tail += $parts[$i] }
    $body = ($tail -join ' · ')
  }
  $app = Get-NotificationAppName -Item $Item -Aumid $aumid
  $eventId = 'win-' + (Get-ShortIdHash -Text $aumid) + '-' + $sourceId + '-' + ([long]$createdMs)
  return New-NotificationEvent -App $app -Title $title -Body $body -EventId $eventId -CreatedMs $createdMs
}

function Add-SeenKey {
  param([string]$Key)
  if (-not $Key) { return }
  if ($script:seen.Add($Key)) {
    [void]$script:order.Enqueue($Key)
    while ($script:seen.Count -gt 512 -and $script:order.Count -gt 0) {
      $old = $script:order.Dequeue()
      [void]$script:seen.Remove($old)
    }
  }
}

try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  [void][Windows.UI.Notifications.Management.UserNotificationListener, Windows.UI.Notifications.Management, ContentType = WindowsRuntime]
  [void][Windows.UI.Notifications.NotificationKinds, Windows.UI.Notifications, ContentType = WindowsRuntime]
  [void][Windows.UI.Notifications.UserNotification, Windows.UI.Notifications, ContentType = WindowsRuntime]
  [void][Windows.UI.Notifications.Management.UserNotificationListenerAccessStatus, Windows.UI.Notifications.Management, ContentType = WindowsRuntime]
  $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
      $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
    })[0]
  if ($null -eq $asTaskGeneric) { throw 'WinRT AsTask bridge unavailable' }

  $script:listener = [Windows.UI.Notifications.Management.UserNotificationListener]::Current
  if ($null -eq $script:listener) { throw 'Notification listener unavailable' }
  $access = [string]$script:listener.GetAccessStatus()
  if ($access -eq 'Unspecified') {
    $accessType = [Windows.UI.Notifications.Management.UserNotificationListenerAccessStatus, Windows.UI.Notifications.Management, ContentType = WindowsRuntime]
    $requestOp = $script:listener.RequestAccessAsync()
    $requestTask = ($asTaskGeneric.MakeGenericMethod($accessType)).Invoke($null, @($requestOp))
    if (-not $requestTask.Wait(30000)) {
      Write-Unavailable 'permission-timeout'
      exit 4
    }
    $access = [string]$requestTask.Result
  }
  if ($access -ne 'Allowed') {
    Write-Unavailable ('access-' + $access.ToLowerInvariant())
    exit 4
  }

  $notificationType = [Windows.UI.Notifications.UserNotification, Windows.UI.Notifications, ContentType = WindowsRuntime]
  $script:listType = [System.Collections.Generic.IReadOnlyList`1].MakeGenericType($notificationType)
  $script:toastKinds = [Windows.UI.Notifications.NotificationKinds]::Toast
} catch {
  Write-Unavailable 'winrt-unavailable'
  exit 4
}

function Get-ActiveNotifications {
  try {
    $op = $script:listener.GetNotificationsAsync($script:toastKinds)
    $task = ($script:asTaskGeneric.MakeGenericMethod($script:listType)).Invoke($null, @($op))
    if (-not $task.Wait(8000)) { return $null }
    $result = $task.Result
    if ($null -eq $result) { return @() }
    return @($result | Where-Object { $null -ne $_ })
  } catch {
    return $null
  }
}

$initial = Get-ActiveNotifications
if ($null -eq $initial) {
  Write-Unavailable 'baseline-failed'
  exit 4
}
$script:seen = New-Object 'System.Collections.Generic.HashSet[string]'
$script:order = New-Object 'System.Collections.Generic.Queue[string]'
foreach ($item in $initial) {
  $key = Get-NotificationKey $item
  if ($key) { Add-SeenKey $key }
}
Write-JsonLine ([ordered]@{ type = 'ready'; bucket = 'notification'; ignored = $script:seen.Count })

$failures = 0
while ($true) {
  Start-Sleep -Milliseconds ([Math]::Max(250, $IntervalMs))
  $active = Get-ActiveNotifications
  if ($null -eq $active) {
    $failures += 1
    if ($failures -ge 12) {
      Write-Unavailable 'query-failed'
      exit 5
    }
    continue
  }
  $failures = 0
  $events = New-Object System.Collections.ArrayList
  foreach ($item in $active) {
    $key = Get-NotificationKey $item
    if (-not $key -or $script:seen.Contains($key)) { continue }
    Add-SeenKey $key
    try {
      $ev = ConvertTo-NotificationEventFromItem -Item $item -Key $key
      if ($null -ne $ev) { [void]$events.Add($ev) }
    } catch {
      # Skip one malformed notification without leaking its content or stopping the bridge.
    }
  }
  if ($events.Count -gt 0) {
    for ($offset = 0; $offset -lt $events.Count; $offset += 32) {
      $count = [Math]::Min(32, $events.Count - $offset)
      $batch = @($events.GetRange($offset, $count))
      Write-JsonLine ([ordered]@{ type = 'events'; data = $batch })
    }
  }
}
