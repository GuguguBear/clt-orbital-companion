<#
  CLT // ORBITAL - optional AMD Ryzen Master SDK CPU temperature bridge.

  The SDK's CLI is installed by AMD / motherboard vendor software and is NOT
  redistributed with this project. It enforces an elevated process, so this
  bridge is only called by telemetry.ps1 when the companion is running as
  Administrator. The executable must be Authenticode-signed by AMD.
#>

function ConvertFrom-AmDRyzenMasterTemperature {
  param([AllowEmptyString()][string]$Text)
  if (-not $Text) { return $null }
  $m = [regex]::Match(
    $Text,
    'GetCurrentTemperature[\s.]+(-?\d+(?:\.\d+)?)\s+Celsius',
    [System.Text.RegularExpressions.RegexOptions]::IgnoreCase
  )
  if (-not $m.Success) { return $null }
  $v = 0.0
  $ok = [double]::TryParse(
    $m.Groups[1].Value,
    [System.Globalization.NumberStyles]::Float,
    [System.Globalization.CultureInfo]::InvariantCulture,
    [ref]$v
  )
  if (-not $ok -or $v -lt -20 -or $v -gt 150) { return $null }
  return [math]::Round($v, 1)
}

function Test-AmDRyzenMasterCli {
  param([string]$Path)
  if (-not $Path -or -not (Test-Path -LiteralPath $Path -PathType Leaf)) { return $false }
  try {
    $sig = Get-AuthenticodeSignature -LiteralPath $Path -ErrorAction Stop
    if ($sig.Status -ne 'Valid' -or -not $sig.SignerCertificate) { return $false }
    return [bool]($sig.SignerCertificate.Subject -match 'Advanced Micro Devices')
  } catch {
    return $false
  }
}

function Find-AmDRyzenMasterCli {
  $candidates = New-Object System.Collections.Generic.List[string]
  if ($env:ProgramFiles) {
    $candidates.Add((Join-Path $env:ProgramFiles 'AMD\RyzenMasterSDK\AMDRyzenMasterCLI\bin-prebuilt\AMDRyzenMasterCLI.exe'))
  }
  if (${env:ProgramFiles(x86)}) {
    $candidates.Add((Join-Path ${env:ProgramFiles(x86)} 'AMD\RyzenMasterSDK\AMDRyzenMasterCLI\bin-prebuilt\AMDRyzenMasterCLI.exe'))
  }
  foreach ($p in $candidates) {
    if (Test-AmDRyzenMasterCli -Path $p) { return $p }
  }
  return $null
}

function Read-AmDRyzenMasterTemperature {
  param([string]$CliPath, [int]$TimeoutMs = 5000)
  if (-not $CliPath -or -not (Test-Path -LiteralPath $CliPath -PathType Leaf)) { return $null }
  $outFile = [System.IO.Path]::GetTempFileName()
  $errFile = [System.IO.Path]::GetTempFileName()
  $proc = $null
  try {
    $proc = Start-Process -FilePath $CliPath `
      -ArgumentList @('--api', 'GetPMTableData') `
      -WindowStyle Hidden -PassThru `
      -RedirectStandardOutput $outFile -RedirectStandardError $errFile `
      -ErrorAction Stop
    if (-not $proc) { return $null }
    if (-not $proc.WaitForExit($TimeoutMs)) {
      try { $proc.Kill() } catch {}
      return $null
    }
    $text = ''
    try { $text = [System.IO.File]::ReadAllText($outFile) } catch {}
    if (-not $text) {
      try { $text = [System.IO.File]::ReadAllText($errFile) } catch {}
    }
    return ConvertFrom-AmDRyzenMasterTemperature -Text $text
  } catch {
    return $null
  } finally {
    if ($proc) { try { $proc.Dispose() } catch {} }
    Remove-Item -LiteralPath $outFile, $errFile -ErrorAction SilentlyContinue
  }
}
