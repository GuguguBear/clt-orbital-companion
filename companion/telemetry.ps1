<#
  CLT // ORBITAL - optional local telemetry helper (Windows PowerShell 5.1+)
  Runs as one persistent process, samples staggered performance counters and writes
  one compact JSON snapshot (wallpaper protocol "data") per line to stdout.
  Everything is local. The only ICMP probe (if enabled) targets the default gateway
  unless -LatencyHost is explicitly supplied.
#>
param(
  [int]$IntervalMs = 2000,
  [string]$LatencyHost = 'auto'
)

$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'
try {
  [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
  $OutputEncoding = New-Object System.Text.UTF8Encoding($false)
} catch {}

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class CltNative {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextLength(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  public static string ActiveTitle() {
    IntPtr h = GetForegroundWindow();
    if (h == IntPtr.Zero) return "";
    int len = GetWindowTextLength(h);
    if (len <= 0) return "";
    StringBuilder sb = new StringBuilder(len + 2);
    GetWindowText(h, sb, sb.Capacity);
    return sb.ToString();
  }
  public static uint ActivePid() {
    IntPtr h = GetForegroundWindow();
    if (h == IntPtr.Zero) return 0;
    uint pid;
    GetWindowThreadProcessId(h, out pid);
    return pid;
  }
}
"@

# Optional AMD Ryzen Master SDK bridge (only used when this process is elevated).
. (Join-Path $PSScriptRoot 'amd-temp.ps1')

function RoundOrNull([object]$v, [int]$digits = 1) {
  if ($null -eq $v) { return $null }
  $d = [double]$v
  if ([double]::IsNaN($d) -or [double]::IsInfinity($d)) { return $null }
  return [math]::Round($d, $digits)
}
function ClampNum([double]$v, [double]$lo, [double]$hi) {
  if ($v -lt $lo) { return $lo }
  if ($v -gt $hi) { return $hi }
  return $v
}

# ------------------------------ static host ------------------------------
$osInit = Get-CimInstance Win32_OperatingSystem
$cs = Get-CimInstance Win32_ComputerSystem
$cpuInfo = @(Get-CimInstance Win32_Processor) | Select-Object -First 1
$cores = if ($cpuInfo) { [int]$cpuInfo.NumberOfCores } else { [int]$cs.NumberOfProcessors }
$threads = if ($cpuInfo) { [int]$cpuInfo.NumberOfLogicalProcessors } else { [int]$cs.NumberOfLogicalProcessors }
$threads = [math]::Max(1, $threads)
$cores = [math]::Max(1, $cores)
$totalMemBytes = [double]$osInit.TotalVisibleMemorySize * 1024
$cpuModel = ''
if ($cpuInfo) { $cpuModel = ([string]$cpuInfo.Name -replace '\s+', ' ').Trim() }
$gpuList = @(Get-CimInstance Win32_VideoController)
$gpu = $gpuList | Where-Object { $_.Name -match 'NVIDIA|GeForce|RTX|GTX|Radeon RX|Radeon Pro|Arc' } | Select-Object -First 1
if (-not $gpu) { $gpu = $gpuList | Select-Object -First 1 }
$gpuName = if ($gpu) { [string]$gpu.Name } else { '' }
$gpuVram = $null
try {
  $classKey = 'HKLM:\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}'
  $found = $false
  foreach ($sub in @(Get-ChildItem $classKey | Where-Object { $_.PSChildName -match '^\d{4}$' })) {
    $props = Get-ItemProperty $sub.PSPath
    if ($props.DriverDesc -and ([string]$props.DriverDesc -eq $gpuName)) {
      $qw = $props.'HardwareInformation.qwMemorySize'
      if ($qw -is [byte[]] -and $qw.Length -ge 8) { $gpuVram = [BitConverter]::ToUInt64($qw, 0); $found = $true }
      elseif ($null -ne $qw) { $gpuVram = [double]$qw; $found = $true }
      if ($found) { break }
    }
  }
} catch { $gpuVram = $null }
$gpuVramBytes = $null
if ($null -ne $gpuVram -and [double]$gpuVram -gt 0) { $gpuVramBytes = [double]$gpuVram }

$systemDrive = $env:SystemDrive
if (-not $systemDrive) { $systemDrive = 'C:' }
$diskInfo = Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='$systemDrive'"
$diskTotalBytes = $null; $diskUsedBytes = $null; $diskUsedPct = $null
if ($diskInfo -and [double]$diskInfo.Size -gt 0) {
  $diskTotalBytes = [double]$diskInfo.Size
  $diskUsedBytes = [double]$diskInfo.Size - [double]$diskInfo.FreeSpace
  $diskUsedPct = RoundOrNull (($diskUsedBytes / $diskTotalBytes) * 100) 1
}
$batteryInfo = @(Get-CimInstance Win32_Battery) | Select-Object -First 1
$batteryPct = $null
if ($batteryInfo -and $null -ne $batteryInfo.EstimatedChargeRemaining) { $batteryPct = [double]$batteryInfo.EstimatedChargeRemaining }

$script:route = $null
$script:gateway = ''
$script:ifaceAlias = ''
$script:ifaceDesc = ''
$script:ifaceIndex = -1
$script:ip = ''
$script:prefixLength = $null
$script:dnsServers = @()
$script:linkSpeedMbps = $null
$script:linkStatus = ''
function Refresh-Route {
  $r = Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue | Sort-Object RouteMetric | Select-Object -First 1
  if ($r) {
    $script:route = $r
    $script:gateway = [string]$r.NextHop
    $script:ifaceAlias = [string]$r.InterfaceAlias
    $script:ifaceIndex = [int]$r.InterfaceIndex
    $ipObj = Get-NetIPAddress -InterfaceIndex $script:ifaceIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue | Select-Object -First 1
    $script:ip = if ($ipObj) { [string]$ipObj.IPAddress } else { '' }
    $script:prefixLength = if ($ipObj -and $null -ne $ipObj.PrefixLength) { [int]$ipObj.PrefixLength } else { $null }
    $dnsList = @()
    try {
      $dnsObj = Get-DnsClientServerAddress -InterfaceIndex $script:ifaceIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue | Select-Object -First 1
      if ($dnsObj -and $dnsObj.ServerAddresses) {
        $dnsList = @($dnsObj.ServerAddresses | Where-Object { $_ } | Select-Object -First 4)
      }
    } catch {}
    $script:dnsServers = @($dnsList)
    $script:ifaceDesc = ''
    $nicSpeed = 0.0
    $nicStatus = ''
    foreach ($nic in [System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()) {
      try {
        $p = $nic.GetIPProperties().GetIPv4Properties()
        if ($p -and $p.Index -eq $script:ifaceIndex) {
          $script:ifaceDesc = [string]$nic.Description
          try { $nicSpeed = [double]$nic.Speed } catch { $nicSpeed = 0.0 }
          try { $nicStatus = [string]$nic.OperationalStatus } catch { $nicStatus = '' }
          break
        }
      } catch {}
    }
    if (-not $script:ifaceDesc) { $script:ifaceDesc = $script:ifaceAlias }
    $script:linkSpeedMbps = if ($nicSpeed -gt 0) { RoundOrNull ($nicSpeed / 1e6) 0 } else { $null }
    $script:linkStatus = $nicStatus
  }
}
Refresh-Route

$proxy = @{ enable = $false; server = ''; pac = '' }
function Refresh-Proxy {
  $p = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings' -ErrorAction SilentlyContinue
  if ($p) {
    $proxy.enable = ([int]$p.ProxyEnable -eq 1)
    $proxy.server = if ($p.ProxyServer) { [string]$p.ProxyServer } else { '' }
    $proxy.pac = if ($p.AutoConfigURL) { [string]$p.AutoConfigURL } else { '' }
  }
}
Refresh-Proxy

function Get-RouteMode {
  if (-not $script:route) { return 'offline' }
  if ($proxy.enable -or $proxy.pac) { return 'proxy' }
  $text = ($script:ifaceAlias + ' ' + $script:ifaceDesc).ToLowerInvariant()
  if ($text -match 'vpn|wireguard|tunnel|tailscale|zerotier|openvpn|wintun|tap-windows|clash|mihomo|sing-box|proxy') { return 'vpn' }
  return 'direct'
}
function Get-NicTotals {
  if ($script:ifaceIndex -lt 0) { return $null }
  foreach ($nic in [System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()) {
    try {
      $p = $nic.GetIPProperties().GetIPv4Properties()
      if ($p -and $p.Index -eq $script:ifaceIndex) {
        $st = $nic.GetIPv4Statistics()
        return @{
          rx = [double]$st.BytesReceived
          tx = [double]$st.BytesSent
          rxPackets = [double]$st.UnicastPacketsReceived
          txPackets = [double]$st.UnicastPacketsSent
          rxErrors = [double]$st.IncomingPacketsWithErrors
          txErrors = [double]$st.OutgoingPacketsWithErrors
          rxDropped = [double]$st.IncomingPacketsDiscarded
          txDropped = [double]$st.OutgoingPacketsDiscarded
          speed = [double]$nic.Speed
          status = [string]$nic.OperationalStatus
        }
      }
    } catch {}
  }
  return $null
}

# ------------------------------- runtime state ---------------------------
$script:cpuLoad = 0.0; $script:cpuTemp = $null; $script:cpuCoreLoads = @()
$script:gpuLoad = $null; $script:gpuTemp = $null; $script:gpuMemUsed = $null; $script:gpuVramPct = $null
$script:diskRead = 0.0; $script:diskWrite = 0.0
$script:memUsedBytes = 0.0; $script:memUsedPct = 0.0
$script:netDown = 0.0; $script:netUp = 0.0
$script:netRxPps = 0.0; $script:netTxPps = 0.0
$script:rxBytes = 0.0; $script:txBytes = 0.0
$script:rxPackets = 0.0; $script:txPackets = 0.0
$script:rxErrors = 0.0; $script:txErrors = 0.0
$script:rxDropped = 0.0; $script:txDropped = 0.0
$script:latency = $null; $script:jitter = $null
$script:latencyMin = $null; $script:latencyAvg = $null; $script:latencyMax = $null
$script:lossPct = $null; $script:latencyTarget = ''
$script:ports = @(); $script:portCount = $null
$script:tcpConnections = 0; $script:tcpEstablished = 0; $script:tcpListen = 0; $script:tcpTimeWait = 0; $script:tcpOther = 0; $script:udpEndpoints = 0
$script:topProcs = @()
$script:activeWindow = $null
$script:lastRx = $null; $script:lastTx = $null; $script:lastRxPackets = $null; $script:lastTxPackets = $null; $script:lastNetTime = $null
$script:latSamples = New-Object System.Collections.Generic.List[double]
$script:latResults = New-Object System.Collections.Generic.List[bool]
$script:counter = 0
$script:sw = [System.Diagnostics.Stopwatch]::StartNew()
$script:acpiCpuTemp = $null
$script:amdTempCli = $null
$script:isElevated = $false
try {
  $principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
  $script:isElevated = $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
} catch {}
if ($script:isElevated) {
  try { $script:amdTempCli = Find-AmDRyzenMasterCli } catch {}
}

# Try a one-time ACPI thermal read; most desktops without admin return nothing.
try {
  $tz = Get-CimInstance -Namespace root/WMI -ClassName MSAcpi_ThermalZoneTemperature -ErrorAction Stop | Select-Object -First 1
  if ($tz -and $tz.CurrentTemperature -gt 0) {
    $script:acpiCpuTemp = RoundOrNull (($tz.CurrentTemperature / 10.0) - 273.15) 1
    $script:cpuTemp = $script:acpiCpuTemp
  }
} catch {}
# AMD Ryzen Master SDK gives the package temperature on Ryzen desktops where
# Windows has no ACPI thermal zones. Its CLI requires an elevated process.
if ($script:amdTempCli) {
  $sdkTemp = Read-AmDRyzenMasterTemperature -CliPath $script:amdTempCli
  if ($null -ne $sdkTemp) { $script:cpuTemp = $sdkTemp }
}

function Sample-CpuMem {
  $rows = @(Get-CimInstance Win32_PerfFormattedData_PerfOS_Processor -ErrorAction SilentlyContinue)
  $row = $rows | Where-Object { $_.Name -eq '_Total' } | Select-Object -First 1
  if ($row -and $null -ne $row.PercentProcessorTime) { $script:cpuLoad = RoundOrNull (ClampNum ([double]$row.PercentProcessorTime) 0 100) 1 }
  $coreRows = @($rows | Where-Object { $_.Name -match '^\d+$' } | Sort-Object { [int]$_.Name })
  if ($coreRows.Count -gt 0) {
    $cores = @()
    foreach ($coreRow in $coreRows) {
      if ($null -ne $coreRow.PercentProcessorTime) {
        $cores += [double](RoundOrNull (ClampNum ([double]$coreRow.PercentProcessorTime) 0 100) 1)
      }
    }
    if ($cores.Count -gt 0) { $script:cpuCoreLoads = @($cores | Select-Object -First 64) }
  }
  $osNow = Get-CimInstance Win32_OperatingSystem
  if ($osNow) {
    $tot = [double]$osNow.TotalVisibleMemorySize * 1024
    $free = [double]$osNow.FreePhysicalMemory * 1024
    if ($tot -gt 0) {
      $script:memUsedBytes = $tot - $free
      $script:memUsedPct = RoundOrNull (($script:memUsedBytes / $tot) * 100) 1
      $script:totalMemBytes = $tot
    }
    if ($osNow.LastBootUpTime) { $script:uptimeSec = [math]::Max(0, ((Get-Date) - $osNow.LastBootUpTime).TotalSeconds) }
  }
}
function Sample-Network {
  $now = $script:sw.Elapsed.TotalSeconds
  $tot = Get-NicTotals
  if ($tot) {
    if ($null -ne $tot.speed -and $tot.speed -gt 0) { $script:linkSpeedMbps = RoundOrNull ($tot.speed / 1e6) 0 }
    if ($tot.status) { $script:linkStatus = [string]$tot.status }
    $script:rxBytes = [double]$tot.rx; $script:txBytes = [double]$tot.tx
    $script:rxPackets = [double]$tot.rxPackets; $script:txPackets = [double]$tot.txPackets
    $script:rxErrors = [double]$tot.rxErrors; $script:txErrors = [double]$tot.txErrors
    $script:rxDropped = [double]$tot.rxDropped; $script:txDropped = [double]$tot.txDropped
    if ($null -ne $script:lastRx -and $null -ne $script:lastNetTime) {
      $dt = $now - $script:lastNetTime
      if ($dt -gt 0.1) {
        $script:netDown = RoundOrNull (ClampNum (($tot.rx - $script:lastRx) / $dt) 0 50000000000) 0
        $script:netUp = RoundOrNull (ClampNum (($tot.tx - $script:lastTx) / $dt) 0 50000000000) 0
        if ($null -ne $script:lastRxPackets -and $null -ne $script:lastTxPackets) {
          $script:netRxPps = RoundOrNull (ClampNum (($tot.rxPackets - $script:lastRxPackets) / $dt) 0 10000000) 0
          $script:netTxPps = RoundOrNull (ClampNum (($tot.txPackets - $script:lastTxPackets) / $dt) 0 10000000) 0
        }
      }
    }
    $script:lastRx = $tot.rx; $script:lastTx = $tot.tx
    $script:lastRxPackets = $tot.rxPackets; $script:lastTxPackets = $tot.txPackets
    $script:lastNetTime = $now
  } else {
    $script:netDown = 0.0; $script:netUp = 0.0; $script:netRxPps = 0.0; $script:netTxPps = 0.0
  }
}
function Sample-Latency {
  $target = ''
  if ($LatencyHost -and $LatencyHost -ne 'auto' -and $LatencyHost -ne 'none') { $target = $LatencyHost }
  elseif ($LatencyHost -eq 'auto') { $target = $script:gateway }
  $script:latencyTarget = $target
  if (-not $target) {
    $script:latency = $null; $script:jitter = $null
    $script:latencyMin = $null; $script:latencyAvg = $null; $script:latencyMax = $null; $script:lossPct = $null
    $script:latSamples.Clear(); $script:latResults.Clear()
    return
  }
  $success = $false
  try {
    $ping = New-Object System.Net.NetworkInformation.Ping
    $reply = $ping.Send($target, 1000)
    if ($reply -and $reply.Status -eq [System.Net.NetworkInformation.IPStatus]::Success) {
      $success = $true
      $ms = [double]$reply.RoundtripTime
      $script:latency = RoundOrNull $ms 0
      $script:latSamples.Add($ms)
      while ($script:latSamples.Count -gt 8) { $script:latSamples.RemoveAt(0) }
      $stats = $script:latSamples | Measure-Object -Minimum -Maximum -Average
      $script:latencyMin = RoundOrNull $stats.Minimum 1
      $script:latencyAvg = RoundOrNull $stats.Average 1
      $script:latencyMax = RoundOrNull $stats.Maximum 1
      if ($script:latSamples.Count -ge 2) {
        $mean = $stats.Average
        $sum = 0.0
        foreach ($x in $script:latSamples) { $sum += [math]::Pow($x - $mean, 2) }
        $script:jitter = RoundOrNull ([math]::Sqrt($sum / $script:latSamples.Count)) 1
      } else { $script:jitter = 0.0 }
    } else { $script:latency = $null; $script:jitter = $null }
  } catch { $script:latency = $null; $script:jitter = $null; $success = $false }
  $script:latResults.Add([bool]$success)
  while ($script:latResults.Count -gt 16) { $script:latResults.RemoveAt(0) }
  if ($script:latResults.Count -gt 0) {
    $lost = @($script:latResults | Where-Object { -not $_ }).Count
    $script:lossPct = RoundOrNull (($lost / $script:latResults.Count) * 100) 1
  } else { $script:lossPct = $null }
}
function Sample-Gpu {
  $engines = @(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine)
  $max = 0.0
  foreach ($e in $engines) {
    $v = [double]$e.UtilizationPercentage
    if ($null -ne $e.UtilizationPercentage -and $v -gt $max) { $max = $v }
  }
  if ($engines.Count -gt 0) { $script:gpuLoad = RoundOrNull (ClampNum $max 0 100) 1 }
  $rows = @(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUAdapterMemory)
  $maxDed = 0.0
  foreach ($r in $rows) {
    $v = [double]$r.DedicatedUsage
    if ($null -ne $r.DedicatedUsage -and $v -gt $maxDed) { $maxDed = $v }
  }
  if ($rows.Count -gt 0) {
    $script:gpuMemUsed = $maxDed
    if ($gpuVramBytes -and $gpuVramBytes -gt 0) { $script:gpuVramPct = RoundOrNull (ClampNum (($maxDed / $gpuVramBytes) * 100) 0 100) 1 }
  }
}
function Sample-DiskPerf {
  $d = Get-CimInstance Win32_PerfFormattedData_PerfDisk_PhysicalDisk -Filter "Name='_Total'" | Select-Object -First 1
  if ($d) {
    if ($null -ne $d.DiskReadBytesPersec) { $script:diskRead = [math]::Max(0, [double]$d.DiskReadBytesPersec) }
    if ($null -ne $d.DiskWriteBytesPersec) { $script:diskWrite = [math]::Max(0, [double]$d.DiskWriteBytesPersec) }
  }
}
function Sample-Processes {
  $rows = @(Get-CimInstance Win32_PerfFormattedData_PerfProc_Process)
  $total = if ($script:totalMemBytes -and $script:totalMemBytes -gt 0) { $script:totalMemBytes } else { $totalMemBytes }
  $processById = @{}
  foreach ($gp in @(Get-Process -ErrorAction SilentlyContinue)) {
    if ($gp -and $null -ne $gp.Id) { $processById[[int]$gp.Id] = $gp }
  }
  $out = New-Object System.Collections.Generic.List[object]
  $count = 0
  foreach ($p in $rows) {
    $rawName = [string]$p.Name
    if (-not $rawName -or $rawName -eq '_Total' -or $rawName -eq 'Idle') { continue }
    $count++
    $cpuRaw = 0.0
    if ($null -ne $p.PercentProcessorTime) { $cpuRaw = [double]$p.PercentProcessorTime }
    $cpu = RoundOrNull (ClampNum ($cpuRaw / $threads) 0 100) 1
    if ($null -eq $cpu) { $cpu = 0.0 }
    $ws = 0.0
    if ($null -ne $p.WorkingSetPrivate) { $ws = [double]$p.WorkingSetPrivate }
    if ($ws -le 0 -and $null -ne $p.WorkingSet) { $ws = [double]$p.WorkingSet }
    $name = [regex]::Replace($rawName, '#\d+$', '')
    $procId = [int]$p.IDProcess
    $proc = $processById[$procId]
    $exePath = ''
    $startedAt = $null
    if ($proc) {
      try { if ($proc.Path) { $exePath = [string]$proc.Path } } catch { $exePath = '' }
      try {
        if ($proc.StartTime) { $startedAt = ([DateTimeOffset]$proc.StartTime).ToUnixTimeMilliseconds() }
      } catch { $startedAt = $null }
    }
    $out.Add([pscustomobject]@{
      pid = $procId
      name = $name
      cpu = $cpu
      memPct = RoundOrNull (($ws / $total) * 100) 2
      memMb = RoundOrNull ($ws / 1MB) 1
      path = $exePath
      startedAt = $startedAt
    })
  }
  $script:portProcessCount = $count
  $script:topProcs = @($out | Sort-Object cpu -Descending | Select-Object -First 40)
}
function Sample-Ports {
  $tcp = @(Get-NetTCPConnection)
  $udp = @(Get-NetUDPEndpoint)
  $tcpEstablished = 0; $tcpListen = 0; $tcpTimeWait = 0
  foreach ($c in $tcp) {
    $state = [string]$c.State
    if ($state -eq 'Established') { $tcpEstablished++ }
    elseif ($state -eq 'Listen') { $tcpListen++ }
    elseif ($state -eq 'TimeWait') { $tcpTimeWait++ }
  }
  $script:tcpConnections = $tcp.Count
  $script:tcpEstablished = $tcpEstablished
  $script:tcpListen = $tcpListen
  $script:tcpTimeWait = $tcpTimeWait
  $script:tcpOther = [math]::Max(0, $tcp.Count - $tcpEstablished - $tcpListen - $tcpTimeWait)
  $script:udpEndpoints = $udp.Count
  $map = @{}
  foreach ($c in $tcp) {
    $port = [int]$c.LocalPort
    if ($port -le 0) { continue }
    $key = 'TCP:' + $port
    if ($map.ContainsKey($key)) { $map[$key].count++ } else { $map[$key] = [pscustomobject]@{ port = $port; proto = 'TCP'; count = 1 } }
  }
  foreach ($u in $udp) {
    $port = [int]$u.LocalPort
    if ($port -le 0) { continue }
    $key = 'UDP:' + $port
    if ($map.ContainsKey($key)) { $map[$key].count++ } else { $map[$key] = [pscustomobject]@{ port = $port; proto = 'UDP'; count = 1 } }
  }
  $script:ports = @($map.Values | Sort-Object count -Descending | Select-Object -First 8)
  $script:portCount = $map.Count
}
function Sample-ActiveWindow {
  $title = ''
  $fgPid = 0
  try { $title = [string][CltNative]::ActiveTitle(); $fgPid = [int][CltNative]::ActivePid() } catch {}
  if ($fgPid -gt 0) {
    $app = ''
    $proc = Get-Process -Id $fgPid -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($proc) { $app = [string]$proc.ProcessName }
    if ($app) { $script:activeWindow = [ordered]@{ app = $app; title = $title } } else { $script:activeWindow = $null }
  } else { $script:activeWindow = $null }
}

# Initial expensive samples
Sample-CpuMem
Sample-Network
Sample-Gpu
Sample-DiskPerf
Sample-Processes
Sample-Ports
Sample-Latency
Sample-ActiveWindow

$script:uptimeSec = 0
$osNow = Get-CimInstance Win32_OperatingSystem
if ($osNow -and $osNow.LastBootUpTime) { $script:uptimeSec = [math]::Max(0, ((Get-Date) - $osNow.LastBootUpTime).TotalSeconds) }

while ($true) {
  $script:counter++
  if ($script:counter -gt 1) {
    Sample-CpuMem
    Sample-Network
    if ($script:counter % 2 -eq 0) { Sample-Gpu; Sample-Latency }
    if ($script:amdTempCli -and ($script:counter % 4 -eq 0)) {
      $sdkTemp = Read-AmDRyzenMasterTemperature -CliPath $script:amdTempCli
      if ($null -ne $sdkTemp) { $script:cpuTemp = $sdkTemp }
    }
    if ($script:counter % 3 -eq 0) { Sample-DiskPerf; Sample-Processes }
    if ($script:counter % 6 -eq 0) { Sample-Ports }
    if ($script:counter % 4 -eq 0) { Refresh-Proxy }
    if ($script:counter % 20 -eq 0) { Refresh-Route }
    if ($script:counter % 20 -eq 0) {
      $di = Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='$systemDrive'"
      if ($di -and [double]$di.Size -gt 0) {
        $diskTotalBytes = [double]$di.Size; $diskUsedBytes = [double]$di.Size - [double]$di.FreeSpace
        $diskUsedPct = RoundOrNull (($diskUsedBytes / $diskTotalBytes) * 100) 1
      }
    }
    Sample-ActiveWindow
  }

  $mode = Get-RouteMode
  $detail = ''
  if ($mode -eq 'proxy') {
    if ($proxy.server) { $detail = $proxy.server } elseif ($proxy.pac) { $detail = $proxy.pac }
  } elseif ($mode -eq 'vpn') { $detail = $script:ifaceAlias }
  else { $detail = $script:gateway }
  if ($detail.Length -gt 100) { $detail = $detail.Substring(0, 100) }
  $ifaceText = $script:ifaceAlias
  if ($script:ifaceDesc -and $script:ifaceDesc -ne $script:ifaceAlias) { $ifaceText = $script:ifaceAlias + ' - ' + $script:ifaceDesc }
  if ($ifaceText.Length -gt 80) { $ifaceText = $ifaceText.Substring(0, 80) }
  $adapterText = if ($script:ifaceDesc) { [string]$script:ifaceDesc } else { [string]$script:ifaceAlias }
  if ($adapterText.Length -gt 120) { $adapterText = $adapterText.Substring(0, 120) }
  $utilPct = $null
  if ($script:linkSpeedMbps -and $script:linkSpeedMbps -gt 0) {
    $utilPct = RoundOrNull (ClampNum ([math]::Max($script:netDown, $script:netUp) / ($script:linkSpeedMbps * 125000.0) * 100) 0 100) 3
  }

  $entryName = ''
  $osLabel = ''
  if ($osInit) {
    $osLabel = ([string]$osInit.Caption + ' ' + [string]$osInit.Version).Trim()
    if ($osLabel.Length -gt 118) { $osLabel = $osLabel.Substring(0, 118) }
  }
  $up = 0
  if ($script:uptimeSec) { $up = [int][math]::Round($script:uptimeSec) }
  $snapshot = [ordered]@{
    ts = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    source = 'live'
    host = [ordered]@{
      hostname = [string]$env:COMPUTERNAME
      os = $osLabel
      arch = [string]$env:PROCESSOR_ARCHITECTURE
      uptimeSec = $up
      cpuModel = $cpuModel
      cores = $cores
      threads = $threads
      totalMemBytes = [double]$totalMemBytes
      gpuModel = $gpuName
      gpuMemBytes = $gpuVramBytes
      diskLabel = $systemDrive
      account = [string]$env:USERNAME
      ip = $script:ip
    }
    metrics = [ordered]@{
      cpuLoad = $script:cpuLoad
      cpuCoreLoads = @($script:cpuCoreLoads)
      cpuTemp = $script:cpuTemp
      cpuFreqGhz = $null
      gpuLoad = $script:gpuLoad
      gpuTemp = $script:gpuTemp
      gpuVramUsedPct = $script:gpuVramPct
      memUsedPct = $script:memUsedPct
      memUsedBytes = $script:memUsedBytes
      memTotalBytes = $script:totalMemBytes
      diskUsedPct = $diskUsedPct
      diskUsedBytes = $diskUsedBytes
      diskTotalBytes = $diskTotalBytes
      diskReadBps = $script:diskRead
      diskWriteBps = $script:diskWrite
      netDownBps = $script:netDown
      netUpBps = $script:netUp
      netLatencyMs = $script:latency
      netJitterMs = $script:jitter
      batteryPct = $batteryPct
      processCount = if ($null -ne $script:portProcessCount) { [int]$script:portProcessCount } else { 0 }
      portCount = $script:portCount
    }
    processes = @($script:topProcs)
    network = [ordered]@{
      iface = $ifaceText
      mode = $mode
      detail = $detail
      ports = @($script:ports)
      adapter = $adapterText
      ipv4 = $script:ip
      prefixLength = $script:prefixLength
      gateway = $script:gateway
      dns = @($script:dnsServers)
      linkSpeedMbps = $script:linkSpeedMbps
      linkStatus = $script:linkStatus
      rxBytes = $script:rxBytes
      txBytes = $script:txBytes
      rxPackets = $script:rxPackets
      txPackets = $script:txPackets
      rxPps = $script:netRxPps
      txPps = $script:netTxPps
      rxErrors = $script:rxErrors
      txErrors = $script:txErrors
      rxDropped = $script:rxDropped
      txDropped = $script:txDropped
      utilPct = $utilPct
      lossPct = $script:lossPct
      latencyMinMs = $script:latencyMin
      latencyAvgMs = $script:latencyAvg
      latencyMaxMs = $script:latencyMax
      latencyTarget = $script:latencyTarget
      tcpConnections = $script:tcpConnections
      tcpEstablished = $script:tcpEstablished
      tcpListen = $script:tcpListen
      tcpTimeWait = $script:tcpTimeWait
      tcpOther = $script:tcpOther
      udpEndpoints = $script:udpEndpoints
    }
    activeWindow = $script:activeWindow
  }
  try {
    $json = $snapshot | ConvertTo-Json -Compress -Depth 6
    [Console]::Out.WriteLine($json)
    [Console]::Out.Flush()
  } catch {}
  Start-Sleep -Milliseconds ([math]::Max(500, $IntervalMs))
}
