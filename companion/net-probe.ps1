<#
  CLT // ORBITAL - on-demand network probe helper.

  Invoked only by companion/server.mjs for explicitly clicked diagnostics.
  Targets are chosen by the server (default gateway or configured public probe
  targets), never supplied raw by a browser client. Emits one compact JSON line.

  Actions:
    ping  - four ICMP echoes via System.Net.NetworkInformation.Ping
    dns   - A-record lookup via Resolve-DnsName
    tcp   - TCP connect timing via System.Net.Sockets.TcpClient
#>
param(
  [ValidateSet('ping', 'dns', 'tcp')]
  [string]$Action = 'ping',
  [string]$Target = '',
  [int]$Port = 443,
  [int]$Count = 4,
  [int]$TimeoutMs = 1000
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {
  [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
  $OutputEncoding = New-Object System.Text.UTF8Encoding($false)
} catch {}

function Round-CltProbeResult {
  param([object]$Value, [int]$Digits = 1)
  if ($null -eq $Value) { return $null }
  return [math]::Round([double]$Value, $Digits)
}

function Write-CltProbeResult {
  param($Result)
  [Console]::Out.WriteLine(($Result | ConvertTo-Json -Compress -Depth 4))
  [Console]::Out.Flush()
}

if (-not $Target -or $Target.Length -gt 200) {
  Write-CltProbeResult @{ ok = $false; reason = 'bad-request' }
  exit 0
}

try {
  switch ($Action) {
    'ping' {
      $attempts = [math]::Max(1, [math]::Min(10, $Count))
      $sent = 0
      $received = 0
      $times = New-Object System.Collections.Generic.List[double]
      $ping = New-Object System.Net.NetworkInformation.Ping
      for ($i = 0; $i -lt $attempts; $i++) {
        try {
          $reply = $ping.Send($Target, $TimeoutMs)
          $sent++
          if ($reply -and $reply.Status -eq [System.Net.NetworkInformation.IPStatus]::Success) {
            $received++
            $times.Add([double]$reply.RoundtripTime)
          }
        } catch {
          $sent++
        }
      }
      $lossPct = Round-CltProbeResult (($sent - $received) / [double][math]::Max(1, $sent) * 100) 1
      $minMs = $null; $avgMs = $null; $maxMs = $null; $jitterMs = $null
      if ($times.Count -gt 0) {
        $stats = $times | Measure-Object -Minimum -Maximum -Average
        $minMs = Round-CltProbeResult $stats.Minimum 1
        $avgMs = Round-CltProbeResult $stats.Average 1
        $maxMs = Round-CltProbeResult $stats.Maximum 1
        if ($times.Count -ge 2) {
          $sum = 0.0
          foreach ($x in $times) { $sum += [math]::Pow($x - $stats.Average, 2) }
          $jitterMs = Round-CltProbeResult ([math]::Sqrt($sum / $times.Count)) 1
        } else {
          $jitterMs = 0.0
        }
      }
      Write-CltProbeResult @{
        ok = $true; kind = 'ping'; target = $Target; sent = $sent; received = $received
        lossPct = $lossPct; minMs = $minMs; avgMs = $avgMs; maxMs = $maxMs; jitterMs = $jitterMs
      }
    }
    'dns' {
      $sw = [System.Diagnostics.Stopwatch]::StartNew()
      try {
        $records = @(Resolve-DnsName -Name $Target -Type A -DnsOnly -ErrorAction Stop)
        $addresses = @($records | Where-Object { $_.IPAddress } | ForEach-Object { [string]$_.IPAddress } | Select-Object -Unique -First 4)
        $sw.Stop()
        if ($addresses.Count -eq 0) {
          Write-CltProbeResult @{ ok = $false; reason = 'dns-failed'; target = $Target; durationMs = Round-CltProbeResult $sw.Elapsed.TotalMilliseconds 0 }
        } else {
          Write-CltProbeResult @{
            ok = $true; kind = 'dns'; target = $Target; addresses = @($addresses)
            durationMs = Round-CltProbeResult $sw.Elapsed.TotalMilliseconds 0
          }
        }
      } catch {
        $sw.Stop()
        Write-CltProbeResult @{ ok = $false; reason = 'dns-failed'; target = $Target; durationMs = Round-CltProbeResult $sw.Elapsed.TotalMilliseconds 0 }
      }
    }
    'tcp' {
      $sw = [System.Diagnostics.Stopwatch]::StartNew()
      $client = New-Object System.Net.Sockets.TcpClient
      $connected = $false
      try {
        $task = $client.ConnectAsync($Target, $Port)
        $connected = $task.Wait($TimeoutMs) -and $client.Connected
      } catch {
        $connected = $false
      } finally {
        $sw.Stop()
        try { $client.Close() } catch {}
      }
      if ($connected) {
        Write-CltProbeResult @{
          ok = $true; kind = 'tcp'; target = $Target; port = $Port
          durationMs = Round-CltProbeResult $sw.Elapsed.TotalMilliseconds 0
        }
      } else {
        Write-CltProbeResult @{
          ok = $false; reason = 'connect-failed'; target = $Target; port = $Port
          durationMs = Round-CltProbeResult $sw.Elapsed.TotalMilliseconds 0
        }
      }
    }
    default {
      Write-CltProbeResult @{ ok = $false; reason = 'bad-request' }
    }
  }
} catch {
  Write-CltProbeResult @{ ok = $false; reason = 'probe-failed' }
}
exit 0
