param(
  [ValidateSet('hotkey', 'listen', 'speak', 'selftest', 'record', 'playaudio')]
  [string]$Mode = 'hotkey',
  [int]$ParentPid = 0,
  [string]$OutFile = '',
  [string]$AudioPath = '',
  [int]$MaxMs = 14000,
  [int]$StartTimeoutMs = 6500,
  [int]$EndSilenceMs = 1100
)

# CLT // ORBITAL desktop assistant voice helper.
# Kept ASCII-only for Windows PowerShell 5.1. The Node bridge reads one JSON
# object per stdout line; no secrets are passed to or printed by this helper.
$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = $utf8
[Console]::InputEncoding = $utf8
$OutputEncoding = $utf8

function Write-Event {
  param([hashtable]$Payload)
  $line = ($Payload | ConvertTo-Json -Compress -Depth 5)
  [Console]::Out.WriteLine($line)
  [Console]::Out.Flush()
}

function Write-VoiceError {
  param([string]$Reason, [string]$Detail = '')
  $payload = @{ type = 'error'; reason = $Reason }
  if ($Detail) { $payload.detail = $Detail.Substring(0, [Math]::Min(240, $Detail.Length)) }
  Write-Event $payload
}

$recorderSource = @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public sealed class CltRecordResult {
  public bool Ok;
  public string Reason;
  public string Detail;
  public string File;
  public int Rate;
  public int DurationMs;
  public int Bytes;
}

public static class CltAudioRecorder {
  [StructLayout(LayoutKind.Sequential)]
  private struct WAVEFORMATEX {
    public ushort wFormatTag;
    public ushort nChannels;
    public uint nSamplesPerSec;
    public uint nAvgBytesPerSec;
    public ushort nBlockAlign;
    public ushort wBitsPerSample;
    public ushort cbSize;
  }
  [StructLayout(LayoutKind.Sequential)]
  private struct WAVEHDR {
    public IntPtr lpData;
    public uint dwBufferLength;
    public uint dwBytesRecorded;
    public IntPtr dwUser;
    public uint dwFlags;
    public uint dwLoops;
    public IntPtr lpNext;
    public IntPtr reserved;
  }
  [DllImport("winmm.dll")] private static extern uint waveInGetNumDevs();
  [DllImport("winmm.dll")] private static extern int waveInOpen(out IntPtr hwi, uint uDeviceID, ref WAVEFORMATEX pwfx, IntPtr dwCallback, IntPtr dwInstance, uint fdwOpen);
  [DllImport("winmm.dll")] private static extern int waveInPrepareHeader(IntPtr hwi, IntPtr pwh, uint cbwh);
  [DllImport("winmm.dll")] private static extern int waveInUnprepareHeader(IntPtr hwi, IntPtr pwh, uint cbwh);
  [DllImport("winmm.dll")] private static extern int waveInAddBuffer(IntPtr hwi, IntPtr pwh, uint cbwh);
  [DllImport("winmm.dll")] private static extern int waveInStart(IntPtr hwi);
  [DllImport("winmm.dll")] private static extern int waveInStop(IntPtr hwi);
  [DllImport("winmm.dll")] private static extern int waveInReset(IntPtr hwi);
  [DllImport("winmm.dll")] private static extern int waveInClose(IntPtr hwi);
  private const uint WHDR_DONE = 0x00000001;

  public static int DeviceCount() { return (int)waveInGetNumDevs(); }

  private static CltRecordResult Fail(string reason, string detail) {
    CltRecordResult r = new CltRecordResult();
    r.Ok = false; r.Reason = reason; r.Detail = detail; r.File = ""; r.Bytes = 0; r.DurationMs = 0;
    return r;
  }

  public static CltRecordResult Record(string outFile, int maxMs, int startTimeoutMs, int endSilenceMs) {
    if (DeviceCount() <= 0) return Fail("no-microphone", "no capture device");
    int[] rates = new int[] { 16000, 44100, 48000 };
    string last = "";
    foreach (int rate in rates) {
      string err;
      CltRecordResult r = RecordAt(outFile, rate, maxMs, startTimeoutMs, endSilenceMs, out err);
      if (r != null) return r;
      last = err;
    }
    return Fail("audio-error", last);
  }

  private static CltRecordResult RecordAt(string outFile, int rate, int maxMs, int startTimeoutMs, int endSilenceMs, out string error) {
    error = "";
    IntPtr hwi = IntPtr.Zero;
    IntPtr data = IntPtr.Zero;
    IntPtr hdrPtr = IntPtr.Zero;
    bool prepared = false;
    bool opened = false;
    try {
      WAVEFORMATEX fmt = new WAVEFORMATEX();
      fmt.wFormatTag = 1; fmt.nChannels = 1; fmt.nSamplesPerSec = (uint)rate; fmt.wBitsPerSample = 16;
      fmt.nBlockAlign = (ushort)(fmt.nChannels * fmt.wBitsPerSample / 8);
      fmt.nAvgBytesPerSec = fmt.nSamplesPerSec * fmt.nBlockAlign;
      int rc = waveInOpen(out hwi, 0xFFFFFFFFu, ref fmt, IntPtr.Zero, IntPtr.Zero, 0);
      if (rc != 0) { error = "waveInOpen=" + rc; return null; }
      opened = true;
      int frameMs = 100;
      int bufferBytes = (int)((long)rate * 2L * frameMs / 1000L);
      data = Marshal.AllocHGlobal(bufferBytes);
      hdrPtr = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(WAVEHDR)));
      WAVEHDR hdr = new WAVEHDR();
      hdr.lpData = data; hdr.dwBufferLength = (uint)bufferBytes;
      Marshal.StructureToPtr(hdr, hdrPtr, false);
      rc = waveInPrepareHeader(hwi, hdrPtr, (uint)Marshal.SizeOf(typeof(WAVEHDR)));
      if (rc != 0) { error = "waveInPrepareHeader=" + rc; return null; }
      prepared = true;
      rc = waveInAddBuffer(hwi, hdrPtr, (uint)Marshal.SizeOf(typeof(WAVEHDR)));
      if (rc != 0) { error = "waveInAddBuffer=" + rc; return null; }
      rc = waveInStart(hwi);
      if (rc != 0) { error = "waveInStart=" + rc; return null; }
      MemoryStream pcm = new MemoryStream();
      int elapsed = 0;
      int silenceFrames = 0;
      int endFrames = Math.Max(1, endSilenceMs / frameMs + 1);
      bool speech = false;
      while (elapsed < maxMs) {
        int waited = 0;
        uint flags = 0;
        uint recorded = 0;
        while (waited < 700) {
          hdr = (WAVEHDR)Marshal.PtrToStructure(hdrPtr, typeof(WAVEHDR));
          flags = hdr.dwFlags;
          recorded = hdr.dwBytesRecorded;
          if ((flags & WHDR_DONE) != 0) break;
          Thread.Sleep(10);
          waited += 10;
        }
        if ((flags & WHDR_DONE) == 0) break;
        int bytes = (int)Math.Min(recorded, hdr.dwBufferLength);
        if (bytes > 0) {
          byte[] chunk = new byte[bytes];
          Marshal.Copy(data, chunk, 0, bytes);
          pcm.Write(chunk, 0, bytes);
          int count = bytes / 2;
          double sum = 0;
          for (int i = 0; i < count; i++) {
            short sample = (short)(chunk[i * 2] | (chunk[i * 2 + 1] << 8));
            sum += (double)sample * (double)sample;
          }
          double rms = count > 0 ? Math.Sqrt(sum / count) : 0;
          bool voiced = rms > 280.0;
          if (!speech) {
            if (voiced) { speech = true; silenceFrames = 0; }
            else if (elapsed >= startTimeoutMs) { break; }
          } else {
            if (voiced) silenceFrames = 0; else silenceFrames++;
          }
        }
        elapsed += frameMs;
        if (speech && silenceFrames >= endFrames) break;
        hdr = (WAVEHDR)Marshal.PtrToStructure(hdrPtr, typeof(WAVEHDR));
        hdr.dwFlags = 0; hdr.dwBytesRecorded = 0;
        Marshal.StructureToPtr(hdr, hdrPtr, false);
        rc = waveInAddBuffer(hwi, hdrPtr, (uint)Marshal.SizeOf(typeof(WAVEHDR)));
        if (rc != 0) break;
      }
      try { waveInStop(hwi); } catch { }
      try { waveInReset(hwi); } catch { }
      Thread.Sleep(60);
      byte[] all = pcm.ToArray();
      pcm.Dispose();
      if (!speech || all.Length < bufferBytes) {
        CltRecordResult none = Fail("no-speech", "no speech detected");
        none.Bytes = all.Length;
        return none;
      }
      using (FileStream fs = new FileStream(outFile, FileMode.Create, FileAccess.Write, FileShare.Read)) {
        using (BinaryWriter w = new BinaryWriter(fs)) {
          w.Write(Encoding.ASCII.GetBytes("RIFF"));
          w.Write((uint)(36 + all.Length));
          w.Write(Encoding.ASCII.GetBytes("WAVE"));
          w.Write(Encoding.ASCII.GetBytes("fmt "));
          w.Write((uint)16);
          w.Write((ushort)1);
          w.Write((ushort)1);
          w.Write((uint)rate);
          w.Write((uint)(rate * 2));
          w.Write((ushort)2);
          w.Write((ushort)16);
          w.Write(Encoding.ASCII.GetBytes("data"));
          w.Write((uint)all.Length);
          w.Write(all);
        }
      }
      CltRecordResult ok = new CltRecordResult();
      ok.Ok = true; ok.File = outFile; ok.Rate = rate; ok.Bytes = all.Length; ok.DurationMs = elapsed;
      return ok;
    } catch (Exception ex) {
      error = ex.Message; return null;
    } finally {
      if (opened) {
        try { waveInStop(hwi); } catch { }
        try { waveInReset(hwi); } catch { }
        Thread.Sleep(50);
        if (prepared) { try { waveInUnprepareHeader(hwi, hdrPtr, (uint)Marshal.SizeOf(typeof(WAVEHDR))); } catch { } }
        try { waveInClose(hwi); } catch { }
      }
      if (hdrPtr != IntPtr.Zero) Marshal.FreeHGlobal(hdrPtr);
      if (data != IntPtr.Zero) Marshal.FreeHGlobal(data);
    }
  }
}
'@

$playerSource = @'
using System;
using System.Windows.Media;
using System.Windows.Threading;
public static class CltAudioPlayer {
  public static string Play(string path, int timeoutMs, bool mute) {
    MediaPlayer player = new MediaPlayer();
    bool finished = false;
    string err = "";
    player.MediaEnded += (s, e) => { finished = true; };
    player.MediaFailed += (s, e) => { err = e.ErrorException != null ? e.ErrorException.Message : "media failed"; finished = true; };
    player.MediaOpened += (s, e) => { if (mute) player.IsMuted = true; player.Play(); };
    player.Open(new Uri(path, UriKind.Absolute));
    DispatcherFrame frame = new DispatcherFrame();
    DispatcherTimer timer = new DispatcherTimer(DispatcherPriority.Background);
    timer.Interval = TimeSpan.FromMilliseconds(50);
    DateTime start = DateTime.UtcNow;
    timer.Tick += (s, e) => { if (finished || (DateTime.UtcNow - start).TotalMilliseconds > timeoutMs) frame.Continue = false; };
    timer.Start();
    Dispatcher.PushFrame(frame);
    timer.Stop();
    player.Stop();
    player.Close();
    if (err != "") return "error:" + err;
    return finished ? "ended" : "timeout";
  }
}
'@

function Get-SpeechSummary {
  Add-Type -AssemblyName System.Speech
  $installed = [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers()
  $synthesizer = New-Object System.Speech.Synthesis.SpeechSynthesizer
  try {
    $voices = @($synthesizer.GetInstalledVoices())
    return @{
      recognizers = @($installed | ForEach-Object { $_.Culture.Name })
      voices = @($voices | ForEach-Object { $_.VoiceInfo.Culture.Name })
    }
  } finally {
    $synthesizer.Dispose()
  }
}

function Get-PreferredRecognizer {
  param($Recognizers)
  $want = [string]$env:CLT_ASSISTANT_CULTURE
  if (-not $want) { $want = [System.Globalization.CultureInfo]::CurrentUICulture.Name }
  $picked = @($Recognizers | Where-Object { $_.Culture.Name -eq $want }) | Select-Object -First 1
  if (-not $picked) { $picked = @($Recognizers | Where-Object { $_.Culture.Name -like 'zh-CN*' }) | Select-Object -First 1 }
  if (-not $picked) { $picked = @($Recognizers | Where-Object { $_.Culture.Name -like 'en-*' }) | Select-Object -First 1 }
  if (-not $picked) { $picked = @($Recognizers) | Select-Object -First 1 }
  return $picked
}

if ($Mode -eq 'selftest') {
  try {
    $summary = Get-SpeechSummary
    $recordDevices = -1
    try {
      Add-Type -TypeDefinition $recorderSource
      $recordDevices = [CltAudioRecorder]::DeviceCount()
    } catch { }
    Write-Event @{
      type = 'ready'
      mode = 'selftest'
      recognizers = $summary.recognizers.Count
      voices = $summary.voices.Count
      recorders = $recordDevices
      cultures = $summary.recognizers
      voiceCultures = $summary.voices
    }
    exit 0
  } catch {
    Write-VoiceError 'helper-failed' $_.Exception.Message
    exit 1
  }
}

if ($Mode -eq 'listen') {
  $engine = $null
  try {
    Add-Type -AssemblyName System.Speech
    $recognizers = @([System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers())
    if (-not $recognizers.Count) {
      Write-VoiceError 'no-recognizer' 'Windows has no installed speech recognizer.'
      exit 2
    }
    $picked = Get-PreferredRecognizer $recognizers
    $engine = New-Object System.Speech.Recognition.SpeechRecognitionEngine -ArgumentList $picked
    $grammar = New-Object System.Speech.Recognition.DictationGrammar
    $engine.LoadGrammar($grammar)
    $engine.InitialSilenceTimeout = [TimeSpan]::FromSeconds(7)
    $engine.BabbleTimeout = [TimeSpan]::FromSeconds(14)
    $engine.EndSilenceTimeout = [TimeSpan]::FromMilliseconds(1200)
    $engine.EndSilenceTimeoutAmbiguous = [TimeSpan]::FromMilliseconds(1500)
    try {
      $engine.SetInputToDefaultAudioDevice()
    } catch {
      Write-VoiceError 'no-microphone' $_.Exception.Message
      exit 3
    }
    Write-Event @{ type = 'ready'; mode = 'listen'; culture = $picked.Culture.Name }
    $result = $engine.Recognize()
    if ($null -eq $result) {
      Write-VoiceError 'no-match' 'The recognizer returned no phrase.'
      exit 4
    }
    $text = [string]$result.Text
    $text = ($text -replace '\s+', ' ').Trim()
    if (-not $text) {
      Write-VoiceError 'no-match' 'The recognized phrase was empty.'
      exit 5
    }
    Write-Event @{
      type = 'final'
      text = $text
      confidence = [double]$result.Confidence
      culture = $picked.Culture.Name
    }
    exit 0
  } catch {
    Write-VoiceError 'audio-error' $_.Exception.Message
    exit 6
  } finally {
    if ($null -ne $engine) {
      try { $engine.Dispose() } catch { }
    }
  }
}

if ($Mode -eq 'speak') {
  $speaker = $null
  try {
    Add-Type -AssemblyName System.Speech
    try {
      $text = [Console]::In.ReadToEnd()
    } catch {
      $text = ''
    }
    $text = ([string]$text -replace '\s+', ' ').Trim()
    if (-not $text) {
      Write-VoiceError 'speech-failed' 'No text was provided on stdin.'
      exit 2
    }
    $speaker = New-Object System.Speech.Synthesis.SpeechSynthesizer
    $voices = @($speaker.GetInstalledVoices())
    if (-not $voices.Count) {
      Write-VoiceError 'speech-failed' 'Windows has no installed speech voice.'
      exit 3
    }
    $wanted = ''
    if ($text -match '[\u3040-\u30ff]') { $wanted = 'ja-JP' }
    elseif ($text -match '[\uac00-\ud7af]') { $wanted = 'ko-KR' }
    elseif ($text -match '[\u4e00-\u9fff]') {
      $ui = [System.Globalization.CultureInfo]::CurrentUICulture.Name
      $wanted = if ($ui -like 'zh-*') { $ui } else { 'zh-CN' }
    }
    elseif ($text -match '[\u0400-\u04ff]') { $wanted = 'ru-RU' }
    else {
      $ui = [System.Globalization.CultureInfo]::CurrentUICulture.Name
      $wanted = if ($ui -like 'en-*') { $ui } else { 'en-US' }
    }
    $picked = @($voices | Where-Object { $_.VoiceInfo.Culture.Name -eq $wanted }) | Select-Object -First 1
    if (-not $picked) {
      $prefix = $wanted.Substring(0, 2)
      $picked = @($voices | Where-Object { $_.VoiceInfo.Culture.Name -like "$prefix*" }) | Select-Object -First 1
    }
    if (-not $picked) {
      $ui = [System.Globalization.CultureInfo]::CurrentUICulture.Name
      $picked = @($voices | Where-Object { $_.VoiceInfo.Culture.Name -eq $ui }) | Select-Object -First 1
    }
    if (-not $picked) { $picked = $voices[0] }
    try { $speaker.SelectVoice($picked.VoiceInfo.Name) } catch { }
    $speaker.Rate = 0
    $speaker.Volume = 100
    Write-Event @{ type = 'speak-start'; voice = $picked.VoiceInfo.Name; culture = $picked.VoiceInfo.Culture.Name }
    $speaker.Speak($text)
    Write-Event @{ type = 'speak-end' }
    exit 0
  } catch {
    Write-VoiceError 'speech-failed' $_.Exception.Message
    exit 4
  } finally {
    if ($null -ne $speaker) {
      try { $speaker.Dispose() } catch { }
    }
  }
}

if ($Mode -eq 'record') {
  if (-not $OutFile) {
    Write-VoiceError 'audio-error' 'No output path was provided.'
    exit 2
  }
  try {
    Add-Type -TypeDefinition $recorderSource
    $devices = [CltAudioRecorder]::DeviceCount()
    if ($devices -le 0) {
      Write-VoiceError 'no-microphone' 'No capture device is available.'
      exit 3
    }
    Write-Event @{ type = 'ready'; mode = 'record'; devices = $devices }
    $maxMs = [Math]::Max(300, [Math]::Min(20000, $MaxMs))
    $startMs = [Math]::Max(0, [Math]::Min(15000, $StartTimeoutMs))
    $endMs = [Math]::Max(200, [Math]::Min(3000, $EndSilenceMs))
    $result = [CltAudioRecorder]::Record($OutFile, $maxMs, $startMs, $endMs)
    if (-not $result.Ok) {
      Write-VoiceError $result.Reason $result.Detail
      exit 4
    }
    Write-Event @{
      type = 'final'
      mode = 'record'
      path = $result.File
      durationMs = $result.DurationMs
      rate = $result.Rate
      bytes = $result.Bytes
    }
    exit 0
  } catch {
    Write-VoiceError 'audio-error' $_.Exception.Message
    exit 6
  }
}

if ($Mode -eq 'playaudio') {
  if (-not $AudioPath -or -not (Test-Path -LiteralPath $AudioPath -PathType Leaf)) {
    Write-VoiceError 'speech-failed' 'The audio file is missing.'
    exit 2
  }
  try {
    Add-Type -AssemblyName PresentationCore
    Add-Type -AssemblyName WindowsBase
    Add-Type -TypeDefinition $playerSource -ReferencedAssemblies PresentationCore,WindowsBase
    $result = [CltAudioPlayer]::Play($AudioPath, 300000, $false)
    if ($result -ne 'ended') {
      Write-VoiceError 'speech-failed' $result
      exit 3
    }
    exit 0
  } catch {
    Write-VoiceError 'speech-failed' $_.Exception.Message
    exit 4
  }
}

# Mode: hotkey (global hotkey + tray affordance; the microphone is not opened here)
try {
  Add-Type -AssemblyName System.Windows.Forms
  Add-Type -AssemblyName System.Drawing
  try { $summary = Get-SpeechSummary } catch { $summary = @{ recognizers = @(); voices = @() } }
  $source = @"
using System;
using System.Runtime.InteropServices;
using System.Windows.Forms;
public sealed class CltHotkeyWindow : NativeWindow, IDisposable
{
    private const int HotkeyId = 1;
    private const int WmHotkey = 0x0312;
    public event EventHandler Pressed;
    public bool Registered { get; private set; }
    public CltHotkeyWindow()
    {
        CreateHandle(new CreateParams());
        Registered = RegisterHotKey(Handle, HotkeyId, 0x0001u | 0x0002u | 0x4000u, 0x20u);
    }
    protected override void WndProc(ref Message m)
    {
        if (m.Msg == WmHotkey && m.WParam.ToInt32() == HotkeyId)
        {
            var handler = Pressed;
            if (handler != null) handler(this, EventArgs.Empty);
        }
        base.WndProc(ref m);
    }
    public void Dispose()
    {
        if (Registered)
        {
            Registered = false;
            UnregisterHotKey(Handle, HotkeyId);
        }
        if (Handle != IntPtr.Zero) DestroyHandle();
    }
    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool RegisterHotKey(IntPtr hWnd, int id, uint fsModifiers, uint vk);
    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool UnregisterHotKey(IntPtr hWnd, int id);
}
"@
  Add-Type -TypeDefinition $source -ReferencedAssemblies System.Windows.Forms
  function Send-TalkRequest {
    Write-Event @{ type = 'hotkey'; source = 'hotkey' }
  }
  function Exit-Assistant {
    try { if ($script:cltNotify) { $script:cltNotify.Visible = $false; $script:cltNotify.Dispose() } } catch { }
    try { if ($script:cltHotkey) { $script:cltHotkey.Dispose() } } catch { }
    [System.Windows.Forms.Application]::ExitThread()
  }
  $hotkey = New-Object CltHotkeyWindow
  $script:cltHotkey = $hotkey
  $onPressed = [System.EventHandler]{
    Send-TalkRequest
  }
  $hotkey.add_Pressed($onPressed)
  $notify = New-Object System.Windows.Forms.NotifyIcon
  $script:cltNotify = $notify
  $notify.Icon = [System.Drawing.SystemIcons]::Application
  $notify.Text = 'CLT // ORBITAL - AI assistant (Ctrl+Alt+Space)'
  $menu = New-Object System.Windows.Forms.ContextMenuStrip
  $talkItem = New-Object System.Windows.Forms.ToolStripMenuItem
  $talkItem.Text = 'Talk to AI (Ctrl+Alt+Space)'
  $talkItem.Add_Click({
    Send-TalkRequest
  })
  $exitItem = New-Object System.Windows.Forms.ToolStripMenuItem
  $exitItem.Text = 'Quit CLT assistant voice'
  $exitItem.Add_Click({
    Exit-Assistant
  })
  [void]$menu.Items.Add($talkItem)
  [void]$menu.Items.Add($exitItem)
  $notify.ContextMenuStrip = $menu
  $notify.Add_DoubleClick({
    Send-TalkRequest
  })
  $notify.Visible = $true

  $watch = New-Object System.Windows.Forms.Timer
  $watch.Interval = 2500
  $watch.Add_Tick({
    if ($ParentPid -gt 0) {
      try {
        $null = Get-Process -Id $ParentPid -ErrorAction Stop
      } catch {
        Exit-Assistant
      }
    }
  })
  $watch.Start()

  Write-Event @{
    type = 'ready'
    mode = 'hotkey'
    hotkey = 'Ctrl+Alt+Space'
    hotkeyRegistered = [bool]$hotkey.Registered
    recognizers = $summary.recognizers.Count
    voices = $summary.voices.Count
    culture = [System.Globalization.CultureInfo]::CurrentUICulture.Name
  }

  $context = New-Object System.Windows.Forms.ApplicationContext
  [System.Windows.Forms.Application]::Run($context)
  $watch.Stop()
  $watch.Dispose()
  try { $hotkey.remove_Pressed($onPressed) } catch { }
  try { $hotkey.Dispose() } catch { }
  try { $notify.Visible = $false; $notify.Dispose() } catch { }
  exit 0
} catch {
  Write-VoiceError 'helper-failed' $_.Exception.Message
  exit 1
}
