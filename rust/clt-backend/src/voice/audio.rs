//! Audio capture and playback for the desktop voice runtime.
//!
//! Capture mirrors `assistant-voice.ps1`'s WinMM recorder: 100 ms 16-bit mono
//! frames, RMS-based speech start, 1.1 s trailing silence, 6.5 s start timeout
//! and a 14 s maximum. Playback uses rodio for both the Edge MP3 and the local
//! SAPI WAV files.

use std::fs::OpenOptions;
use std::io::{Cursor, Write};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use windows::Win32::Media::Audio::{
    CALLBACK_NULL, HWAVEIN, WAVE_FORMAT_PCM, WAVE_MAPPER, WAVEFORMATEX, WAVEHDR, WHDR_DONE,
    waveInAddBuffer, waveInClose, waveInGetNumDevs, waveInOpen, waveInPrepareHeader, waveInReset,
    waveInStart, waveInStop, waveInUnprepareHeader,
};
use windows::core::PSTR;

pub(super) const VOICE_RMS_THRESHOLD: f64 = 280.0;
pub(super) const RECORD_FRAME_MS: u32 = 100;
pub(super) const CLOUD_RECORD_RATES: [u32; 3] = [16_000, 44_100, 48_000];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct RecordTuning {
    pub max_ms: u32,
    pub start_timeout_ms: u32,
    pub end_silence_ms: u32,
}

impl Default for RecordTuning {
    fn default() -> Self {
        Self {
            max_ms: 14_000,
            start_timeout_ms: 6_500,
            end_silence_ms: 1_100,
        }
    }
}

impl RecordTuning {
    /// PowerShell clamps: MaxMs 300..20000, StartTimeoutMs 0..15000,
    /// EndSilenceMs 200..3000.
    pub(super) fn clamped(self) -> Self {
        Self {
            max_ms: self.max_ms.clamp(300, 20_000),
            start_timeout_ms: self.start_timeout_ms.clamp(0, 15_000),
            end_silence_ms: self.end_silence_ms.clamp(200, 3_000),
        }
    }

    fn end_frames(self) -> u32 {
        (self.end_silence_ms / RECORD_FRAME_MS + 1).max(1)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct RecordedPcm {
    pub rate: u32,
    pub pcm: Vec<u8>,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct RecordFailure {
    pub reason: &'static str,
    pub detail: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum RecordOutcome {
    Captured(RecordedPcm),
    Failed(RecordFailure),
    Canceled,
}

/// Number of WinMM capture devices (Node helper `CltAudioRecorder.DeviceCount`).
pub(super) fn input_device_count() -> u32 {
    unsafe { waveInGetNumDevs() }
}

/// RMS of 16-bit little-endian mono PCM samples, exactly like the PowerShell
/// recorder (`sqrt(mean(sample^2))`).
pub(super) fn frame_rms(chunk: &[u8]) -> f64 {
    let count = chunk.len() / 2;
    if count == 0 {
        return 0.0;
    }
    let sum: f64 = chunk
        .chunks_exact(2)
        .map(|pair| {
            let sample = i16::from_le_bytes([pair[0], pair[1]]) as f64;
            sample * sample
        })
        .sum();
    (sum / count as f64).sqrt()
}

/// One 100 ms frame classification helper (kept pure for tests).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct SpeechGate {
    pub speech_started: bool,
    pub silence_frames: u32,
}

impl SpeechGate {
    /// Advance one frame. The returned `bool` is the PowerShell
    /// `!speech && elapsed >= StartTimeoutMs` early break (checked before
    /// `elapsed += 100`). End-of-speech is checked by the caller after the
    /// elapsed-time increment, matching the helper.
    pub(super) fn step(self, voiced: bool, elapsed_ms: u32, tuning: RecordTuning) -> (Self, bool) {
        if !self.speech_started {
            if voiced {
                (
                    Self {
                        speech_started: true,
                        silence_frames: 0,
                    },
                    false,
                )
            } else {
                (self, elapsed_ms >= tuning.start_timeout_ms)
            }
        } else if voiced {
            (
                Self {
                    speech_started: true,
                    silence_frames: 0,
                },
                false,
            )
        } else {
            (
                Self {
                    speech_started: true,
                    silence_frames: self.silence_frames + 1,
                },
                false,
            )
        }
    }
}

struct WaveInCapture {
    handle: HWAVEIN,
    header: Box<WAVEHDR>,
    data: Vec<u8>,
    prepared: bool,
    started: bool,
    stopped: bool,
}

impl WaveInCapture {
    fn open(rate: u32) -> Result<Self, String> {
        let format = WAVEFORMATEX {
            wFormatTag: WAVE_FORMAT_PCM as u16,
            nChannels: 1,
            nSamplesPerSec: rate,
            nAvgBytesPerSec: rate * 2,
            nBlockAlign: 2,
            wBitsPerSample: 16,
            cbSize: 0,
        };
        let mut handle = HWAVEIN::default();
        let rc = unsafe {
            waveInOpen(
                Some(&mut handle),
                WAVE_MAPPER,
                &format,
                None,
                None,
                CALLBACK_NULL,
            )
        };
        if rc != 0 {
            return Err(format!("waveInOpen={rc}"));
        }
        let buffer_bytes = ((rate as u64) * 2 * RECORD_FRAME_MS as u64 / 1000) as usize;
        let data = vec![0u8; buffer_bytes];
        let mut header = Box::new(WAVEHDR::default());
        unsafe {
            let raw = header.as_mut() as *mut WAVEHDR;
            std::ptr::write(
                std::ptr::addr_of_mut!((*raw).lpData),
                PSTR(data.as_ptr() as *mut u8),
            );
            std::ptr::write(
                std::ptr::addr_of_mut!((*raw).dwBufferLength),
                buffer_bytes as u32,
            );
            std::ptr::write(std::ptr::addr_of_mut!((*raw).dwBytesRecorded), 0);
            std::ptr::write(std::ptr::addr_of_mut!((*raw).dwFlags), 0);
            std::ptr::write(std::ptr::addr_of_mut!((*raw).dwLoops), 0);
            std::ptr::write(std::ptr::addr_of_mut!((*raw).lpNext), std::ptr::null_mut());
            std::ptr::write(std::ptr::addr_of_mut!((*raw).dwUser), 0);
            std::ptr::write(std::ptr::addr_of_mut!((*raw).reserved), 0);
        }
        let header_ptr = header.as_mut() as *mut WAVEHDR;
        let header_size = std::mem::size_of::<WAVEHDR>() as u32;
        let rc = unsafe { waveInPrepareHeader(handle, header_ptr, header_size) };
        if rc != 0 {
            unsafe {
                let _ = waveInClose(handle);
            }
            return Err(format!("waveInPrepareHeader={rc}"));
        }
        Ok(Self {
            handle,
            header,
            data,
            prepared: true,
            started: false,
            stopped: false,
        })
    }

    fn header_ptr(&mut self) -> *mut WAVEHDR {
        self.header.as_mut() as *mut WAVEHDR
    }

    fn start(&mut self) -> Result<(), String> {
        let header = self.header_ptr();
        let header_size = std::mem::size_of::<WAVEHDR>() as u32;
        let rc = unsafe { waveInAddBuffer(self.handle, header, header_size) };
        if rc != 0 {
            return Err(format!("waveInAddBuffer={rc}"));
        }
        let rc = unsafe { waveInStart(self.handle) };
        if rc != 0 {
            return Err(format!("waveInStart={rc}"));
        }
        self.started = true;
        Ok(())
    }

    fn flags(&self) -> u32 {
        unsafe { std::ptr::read(std::ptr::addr_of!(self.header.dwFlags)) }
    }

    fn recorded_bytes(&self) -> usize {
        let recorded = unsafe { std::ptr::read(std::ptr::addr_of!(self.header.dwBytesRecorded)) };
        let buffer_length =
            unsafe { std::ptr::read(std::ptr::addr_of!(self.header.dwBufferLength)) };
        (recorded.min(buffer_length) as usize).min(self.data.len())
    }

    fn copy_recorded(&self) -> Vec<u8> {
        self.data[..self.recorded_bytes()].to_vec()
    }

    fn rearm(&mut self) -> Result<(), u32> {
        // Keep WHDR_PREPARED (and the other driver flags) intact: clearing
        // dwFlags makes waveInAddBuffer fail with WAVERR_UNPREPARED (34).
        // Only the byte count is reset before re-queuing the prepared header.
        unsafe {
            let raw = self.header_ptr();
            std::ptr::write(std::ptr::addr_of_mut!((*raw).dwBytesRecorded), 0);
        }
        let header = self.header_ptr();
        let header_size = std::mem::size_of::<WAVEHDR>() as u32;
        let rc = unsafe { waveInAddBuffer(self.handle, header, header_size) };
        if rc == 0 { Ok(()) } else { Err(rc) }
    }

    fn finish(&mut self) {
        if self.stopped {
            return;
        }
        self.stopped = true;
        unsafe {
            if self.started {
                let _ = waveInStop(self.handle);
            }
            let _ = waveInReset(self.handle);
        }
        std::thread::sleep(Duration::from_millis(60));
    }
}

impl Drop for WaveInCapture {
    fn drop(&mut self) {
        if !self.stopped {
            // Early error/cancel path: stop and drain before unpreparing.
            self.finish();
            std::thread::sleep(Duration::from_millis(10));
        }
        if self.prepared {
            let header = self.header_ptr();
            let header_size = std::mem::size_of::<WAVEHDR>() as u32;
            unsafe {
                let _ = waveInUnprepareHeader(self.handle, header, header_size);
            }
            self.prepared = false;
        }
        unsafe {
            let _ = waveInClose(self.handle);
        }
    }
}

enum RateOutcome {
    Captured(RecordedPcm),
    NoSpeech,
    Canceled,
    Failed(String),
}

fn record_at_rate(rate: u32, canceled: &AtomicBool, tuning: RecordTuning) -> RateOutcome {
    let mut capture = match WaveInCapture::open(rate) {
        Ok(capture) => capture,
        Err(error) => return RateOutcome::Failed(error),
    };
    if let Err(error) = capture.start() {
        return RateOutcome::Failed(error);
    }
    let buffer_bytes = capture.data.len();
    let mut pcm: Vec<u8> = Vec::new();
    let mut elapsed: u32 = 0;
    let mut gate = SpeechGate {
        speech_started: false,
        silence_frames: 0,
    };
    while elapsed < tuning.max_ms {
        let mut waited = 0u32;
        loop {
            if canceled.load(Ordering::SeqCst) {
                return RateOutcome::Canceled;
            }
            if capture.flags() & WHDR_DONE != 0 {
                break;
            }
            if waited >= 700 {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
            waited += 10;
        }
        if capture.flags() & WHDR_DONE == 0 {
            break;
        }
        let chunk = capture.copy_recorded();
        if !chunk.is_empty() {
            let voiced = frame_rms(&chunk) > VOICE_RMS_THRESHOLD;
            pcm.extend_from_slice(&chunk);
            let (next_gate, stop) = gate.step(voiced, elapsed, tuning);
            gate = next_gate;
            if stop {
                break;
            }
        }
        elapsed = elapsed.saturating_add(RECORD_FRAME_MS);
        if gate.speech_started && gate.silence_frames >= tuning.end_frames() {
            break;
        }
        if capture.rearm().is_err() {
            break;
        }
    }
    capture.finish();
    if !gate.speech_started || pcm.len() < buffer_bytes {
        return RateOutcome::NoSpeech;
    }
    RateOutcome::Captured(RecordedPcm {
        rate,
        pcm,
        duration_ms: elapsed as u64,
    })
}

/// Record one cloud-STT utterance with speech-end detection. Tries 16 kHz
/// first and falls back to 44.1 / 48 kHz only when the device cannot open at
/// that rate, exactly like the Node helper; the actual rate is reported in
/// [`RecordedPcm`]. The caller owns WAV file creation and cleanup.
pub(super) fn record_cloud_wav(canceled: &AtomicBool, tuning: RecordTuning) -> RecordOutcome {
    if unsafe { waveInGetNumDevs() } == 0 {
        return RecordOutcome::Failed(RecordFailure {
            reason: "no-microphone",
            detail: "no capture device".to_owned(),
        });
    }
    let tuning = tuning.clamped();
    let mut last_error = String::new();
    for rate in CLOUD_RECORD_RATES {
        match record_at_rate(rate, canceled, tuning) {
            RateOutcome::Captured(captured) => return RecordOutcome::Captured(captured),
            RateOutcome::Canceled => return RecordOutcome::Canceled,
            RateOutcome::NoSpeech => {
                return RecordOutcome::Failed(RecordFailure {
                    reason: "no-speech",
                    detail: "no speech detected".to_owned(),
                });
            }
            RateOutcome::Failed(error) => last_error = error,
        }
    }
    RecordOutcome::Failed(RecordFailure {
        reason: "audio-error",
        detail: last_error,
    })
}

/// PCM (16-bit mono) WAV bytes with a canonical 44-byte header.
pub(super) fn wav_bytes(rate: u32, pcm: &[u8]) -> Vec<u8> {
    let data_len = pcm.len() as u32;
    let mut wav = Vec::with_capacity(44 + pcm.len());
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&(36u32.saturating_add(data_len)).to_le_bytes());
    wav.extend_from_slice(b"WAVE");
    wav.extend_from_slice(b"fmt ");
    wav.extend_from_slice(&16u32.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes()); // PCM
    wav.extend_from_slice(&1u16.to_le_bytes()); // mono
    wav.extend_from_slice(&rate.to_le_bytes());
    wav.extend_from_slice(&(rate.saturating_mul(2)).to_le_bytes());
    wav.extend_from_slice(&2u16.to_le_bytes()); // block align
    wav.extend_from_slice(&16u16.to_le_bytes()); // bits per sample
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&data_len.to_le_bytes());
    wav.extend_from_slice(pcm);
    wav
}

/// Securely create the recording file (create-new, never overwrite) and write
/// the WAV. Returns a descriptive error for the `audio-error` voice event.
pub(super) fn write_wav_create_new(path: &Path, rate: u32, pcm: &[u8]) -> Result<(), String> {
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(|error| format!("create recording: {error}"))?;
    file.write_all(&wav_bytes(rate, pcm))
        .map_err(|error| format!("write recording: {error}"))?;
    file.flush()
        .map_err(|error| format!("flush recording: {error}"))?;
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum PlaybackOutcome {
    Finished,
    Canceled,
    Failed(String),
}

/// Play a WAV or MP3 file through the default output device while polling
/// `canceled` every 20 ms. The audio device is opened per utterance; the
/// sink is stopped immediately on cancellation.
pub(super) fn play_audio_file(path: &Path, canceled: &dyn Fn() -> bool) -> PlaybackOutcome {
    if canceled() {
        return PlaybackOutcome::Canceled;
    }
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) => return PlaybackOutcome::Failed(format!("read audio: {error}")),
    };
    let (_stream, handle) = match rodio::OutputStream::try_default() {
        Ok(pair) => pair,
        Err(error) => return PlaybackOutcome::Failed(format!("audio output: {error}")),
    };
    let sink = match rodio::Sink::try_new(&handle) {
        Ok(sink) => sink,
        Err(error) => return PlaybackOutcome::Failed(format!("audio output: {error}")),
    };
    let decoder = match rodio::Decoder::new(Cursor::new(bytes)) {
        Ok(decoder) => decoder,
        Err(error) => return PlaybackOutcome::Failed(format!("audio decode: {error}")),
    };
    sink.append(decoder);
    loop {
        if canceled() {
            sink.stop();
            return PlaybackOutcome::Canceled;
        }
        if sink.empty() {
            return PlaybackOutcome::Finished;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn record_tuning_clamps_like_powershell() {
        let tuning = RecordTuning {
            max_ms: 1,
            start_timeout_ms: 99_999,
            end_silence_ms: 1,
        }
        .clamped();
        assert_eq!(tuning.max_ms, 300);
        assert_eq!(tuning.start_timeout_ms, 15_000);
        assert_eq!(tuning.end_silence_ms, 200);
        let tuning = RecordTuning {
            max_ms: 99_999,
            start_timeout_ms: 0,
            end_silence_ms: 99_999,
        }
        .clamped();
        assert_eq!(tuning.max_ms, 20_000);
        assert_eq!(tuning.start_timeout_ms, 0);
        assert_eq!(tuning.end_silence_ms, 3_000);
        let defaults = RecordTuning::default().clamped();
        assert_eq!(defaults, RecordTuning::default());
        assert_eq!(defaults.max_ms, 14_000);
        assert_eq!(defaults.start_timeout_ms, 6_500);
        assert_eq!(defaults.end_silence_ms, 1_100);
        assert_eq!(defaults.end_frames(), 12);
    }

    #[test]
    fn rms_matches_powershell_formula_and_threshold() {
        assert_eq!(frame_rms(&[]), 0.0);
        assert_eq!(frame_rms(&[0, 0, 0, 0]), 0.0);
        assert_eq!(frame_rms(&280i16.to_le_bytes()), 280.0);
        assert_eq!(frame_rms(&281i16.to_le_bytes()), 281.0);
        assert_eq!(frame_rms(&(-280i16).to_le_bytes()), 280.0);
        assert!((frame_rms(&1000i16.to_le_bytes()) - 1000.0).abs() < 1e-9);
        // Mixed silence and a loud sample: sqrt(mean(square)).
        let mut mixed = Vec::new();
        mixed.extend_from_slice(&0i16.to_le_bytes());
        mixed.extend_from_slice(&1000i16.to_le_bytes());
        assert!((frame_rms(&mixed) - (500_000.0f64).sqrt()).abs() < 1e-9);
        assert!(VOICE_RMS_THRESHOLD == 280.0);
        let voiced = frame_rms(&[0x88, 0x2F]); // 12168
        assert!(voiced > VOICE_RMS_THRESHOLD);
        let quiet = frame_rms(&[0xF0, 0x00]); // 240
        assert!(quiet <= VOICE_RMS_THRESHOLD);
    }

    #[test]
    fn speech_gate_matches_powershell_state_machine() {
        let tuning = RecordTuning::default();
        let mut gate = SpeechGate {
            speech_started: false,
            silence_frames: 0,
        };
        // Unvoiced frames before speech: stop once elapsed reaches StartTimeoutMs.
        let (next, stop) = gate.step(false, 6_400, tuning);
        assert!(!next.speech_started);
        assert!(!stop);
        gate = next;
        let (next, stop) = gate.step(false, 6_500, tuning);
        assert!(!next.speech_started);
        assert!(stop);
        // A voiced frame starts speech; silence counts trailing frames.
        gate = SpeechGate {
            speech_started: false,
            silence_frames: 0,
        };
        let (next, stop) = gate.step(true, 100, tuning);
        assert_eq!(
            next,
            SpeechGate {
                speech_started: true,
                silence_frames: 0
            }
        );
        assert!(!stop);
        gate = next;
        for index in 1..=12 {
            let (next, stop) = gate.step(false, 200 + index * 100, tuning);
            gate = next;
            assert_eq!(gate.silence_frames, index);
            assert!(!stop, "end-of-speech is checked after the elapsed tick");
        }
        assert!(gate.speech_started && gate.silence_frames >= tuning.end_frames());
        assert_eq!(tuning.end_frames(), 12, "end frames = 1100/100 + 1 = 12");
        // A voiced frame resets the trailing silence counter.
        gate = SpeechGate {
            speech_started: true,
            silence_frames: 7,
        };
        let (next, stop) = gate.step(true, 1000, tuning);
        assert_eq!(
            next,
            SpeechGate {
                speech_started: true,
                silence_frames: 0
            }
        );
        assert!(!stop);
    }

    #[test]
    fn wav_bytes_have_canonical_header_and_payload() {
        let pcm: Vec<u8> = (0..3200).map(|index| (index % 251) as u8).collect();
        let wav = wav_bytes(16_000, &pcm);
        assert_eq!(wav.len(), 44 + pcm.len());
        assert_eq!(&wav[..4], b"RIFF");
        assert_eq!(
            u32::from_le_bytes(wav[4..8].try_into().unwrap()) as usize,
            36 + pcm.len()
        );
        assert_eq!(&wav[8..12], b"WAVE");
        assert_eq!(&wav[12..16], b"fmt ");
        assert_eq!(u32::from_le_bytes(wav[16..20].try_into().unwrap()), 16);
        assert_eq!(
            u16::from_le_bytes(wav[20..22].try_into().unwrap()),
            1,
            "PCM"
        );
        assert_eq!(
            u16::from_le_bytes(wav[22..24].try_into().unwrap()),
            1,
            "mono"
        );
        assert_eq!(u32::from_le_bytes(wav[24..28].try_into().unwrap()), 16_000);
        assert_eq!(u32::from_le_bytes(wav[28..32].try_into().unwrap()), 32_000);
        assert_eq!(u16::from_le_bytes(wav[32..34].try_into().unwrap()), 2);
        assert_eq!(u16::from_le_bytes(wav[34..36].try_into().unwrap()), 16);
        assert_eq!(&wav[36..40], b"data");
        assert_eq!(
            u32::from_le_bytes(wav[40..44].try_into().unwrap()) as usize,
            pcm.len()
        );
        assert_eq!(&wav[44..], &pcm[..]);
        let empty = wav_bytes(48_000, &[]);
        assert_eq!(empty.len(), 44);
        assert_eq!(u32::from_le_bytes(empty[4..8].try_into().unwrap()), 36);
    }

    #[test]
    fn write_wav_create_new_never_overwrites() {
        // Keep test scratch files beside the test executable (inside the cargo
        // target tree) instead of the OS temp directory, which some sandboxes
        // restrict for workspace binaries.
        let dir = std::env::current_exe()
            .unwrap()
            .parent()
            .unwrap()
            .join(format!("clt-voice-audio-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("out.wav");
        write_wav_create_new(&path, 16_000, &[1, 2, 3, 4]).unwrap();
        let data = std::fs::read(&path).unwrap();
        assert_eq!(&data[..4], b"RIFF");
        assert_eq!(&data[44..], &[1, 2, 3, 4]);
        let error = write_wav_create_new(&path, 16_000, &[9, 9]).unwrap_err();
        assert!(error.contains("create recording"), "{error}");
        assert_eq!(
            std::fs::read(&path).unwrap(),
            data,
            "existing file is untouched"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    #[ignore = "live audio diagnostics: opens each WinMM capture rate and prints frame progress for 300 ms"]
    fn live_wavein_probe() {
        println!("input devices: {}", input_device_count());
        for rate in CLOUD_RECORD_RATES {
            match WaveInCapture::open(rate) {
                Ok(mut capture) => {
                    let buffer_bytes = capture.data.len();
                    match capture.start() {
                        Ok(()) => {
                            let started = std::time::Instant::now();
                            println!("rate {rate}: started, buffer={buffer_bytes} bytes");
                            for _ in 0..3 {
                                std::thread::sleep(Duration::from_millis(100));
                                let recorded = unsafe {
                                    std::ptr::read(std::ptr::addr_of!(
                                        capture.header.dwBytesRecorded
                                    ))
                                };
                                println!(
                                    "  t={:?} flags=0x{:X} recorded={recorded}",
                                    started.elapsed(),
                                    capture.flags()
                                );
                            }
                            capture.finish();
                            println!("  captured={} bytes", capture.copy_recorded().len());
                            // Probe re-arm on the 16 kHz stream: reset flags, sleep, print.
                            if rate == 16_000 {
                                let mut second = match WaveInCapture::open(rate) {
                                    Ok(capture) => capture,
                                    Err(error) => {
                                        println!("  second open failed: {error}");
                                        continue;
                                    }
                                };
                                println!("  second start: {:?}", second.start());
                                std::thread::sleep(Duration::from_millis(150));
                                println!(
                                    "  before rearm flags=0x{:X} recorded={}",
                                    second.flags(),
                                    unsafe {
                                        std::ptr::read(std::ptr::addr_of!(
                                            second.header.dwBytesRecorded
                                        ))
                                    }
                                );
                                let rearmed = second.rearm();
                                println!("  rearm => {rearmed:?}");
                                std::thread::sleep(Duration::from_millis(150));
                                println!(
                                    "  after rearm flags=0x{:X} recorded={}",
                                    second.flags(),
                                    unsafe {
                                        std::ptr::read(std::ptr::addr_of!(
                                            second.header.dwBytesRecorded
                                        ))
                                    }
                                );
                                second.finish();
                            }
                        }
                        Err(error) => println!("rate {rate}: start failed: {error}"),
                    }
                }
                Err(error) => println!("rate {rate}: open failed: {error}"),
            }
        }
    }
}
