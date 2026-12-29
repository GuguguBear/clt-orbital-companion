import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

test(
  'AMD Ryzen Master temperature parser accepts real Celsius values and rejects unavailable sensors',
  { skip: process.platform !== 'win32' ? 'Windows PowerShell is only available on Windows' : false },
  () => {
    const helper = resolve(root, 'companion/amd-temp.ps1').replace(/'/g, "''");
    const script = [
      "$ErrorActionPreference = 'Stop'",
      `. '${helper}'`,
      '$cases = @(',
      "  @{ Text = 'GetCurrentTemperature ............................. 51.27 Celsius'; Expected = 51.3 },",
      "  @{ Text = 'GetCurrentTemperature              47.50 Celsius'; Expected = 47.5 },",
      "  @{ Text = \"Platform init failed`r`nGetCurrentTemperature    47.80 Celsius\"; Expected = 47.8 },",
      "  @{ Text = 'GetCurrentTemperature Not supported'; Expected = $null },",
      "  @{ Text = 'GetCurrentTemperature 200 Celsius'; Expected = $null },",
      "  @{ Text = ''; Expected = $null },",
      "  @{ Text = 'getcurrenttemperature 45.00 celsius'; Expected = 45.0 }",
      ')',
      '$bad = 0',
      'foreach ($c in $cases) {',
      '  $v = ConvertFrom-AmDRyzenMasterTemperature -Text $c.Text',
      '  if ($null -eq $c.Expected) {',
      '    if ($null -ne $v) { $bad++; Write-Host "expected null, got $v for [$($c.Text)]" }',
      '  } elseif ($null -eq $v -or [math]::Abs([double]$v - [double]$c.Expected) -gt 0.0001) {',
      '    $bad++; Write-Host "expected $($c.Expected), got $v for [$($c.Text)]"',
      '  }',
      '}',
      'if ($bad -gt 0) { exit 3 }',
      'exit 0',
    ].join('\n');
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    const res = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { encoding: 'utf8', windowsHide: true, timeout: 20000 },
    );
    assert.equal(res.status, 0, `PowerShell parser check failed: ${res.stdout ?? ''} ${res.stderr ?? ''}`);

    // The SDK's legacy single-value command is deprecated on current CLI builds
    // (it returns "Deprecated API. Use GetPMTableData"), so guard the newer call.
    const helperSource = readFileSync(resolve(root, 'companion/amd-temp.ps1'), 'utf8');
    assert.match(helperSource, /ArgumentList\s+@\('--api',\s*'GetPMTableData'\)/, 'AMD bridge must call the non-deprecated PM-table API');
    assert.doesNotMatch(helperSource, /ArgumentList\s+@\('--api',\s*'GetCurrentTemperature'\)/);
  },
);
