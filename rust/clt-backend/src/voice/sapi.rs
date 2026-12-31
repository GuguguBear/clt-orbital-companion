//! Native Windows SAPI (COM) helpers used by the voice runtime.
//!
//! * installed recognizer / TTS voice summary (for the `Ready` event)
//! * local one-shot dictation with the in-process recognizer
//! * local offline TTS rendered by `SpVoice` to a temporary WAV file
//!
//! No PowerShell, System.Speech host or Node helper is involved. Every caller
//! runs on its own worker thread and initializes COM there.

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use windows::Win32::Globalization::{
    GetUserDefaultLocaleName, GetUserDefaultUILanguage, LCIDToLocaleName,
};
use windows::Win32::Media::Audio::WAVEFORMATEX;
use windows::Win32::Media::Speech::{
    ISpObjectToken, ISpObjectTokenCategory, ISpRecoContext, ISpRecoGrammar, ISpRecoResult,
    ISpRecognizer, ISpStream, ISpVoice, SPCAT_AUDIOIN, SPCAT_RECOGNIZERS, SPCAT_VOICES,
    SPEI_END_SR_STREAM, SPEI_FALSE_RECOGNITION, SPEI_RECOGNITION, SPEI_RESERVED1, SPEI_RESERVED2,
    SPEI_SOUND_START, SPET_LPARAM_IS_OBJECT, SPET_LPARAM_IS_POINTER, SPET_LPARAM_IS_STRING,
    SPEVENT, SPFM_CREATE_ALWAYS, SPLO_STATIC, SPPHRASE_50, SPRS_ACTIVE, SPRS_INACTIVE,
    SPRST_ACTIVE, SPRST_INACTIVE, SVSFIsNotXML, SpInprocRecognizer, SpObjectToken,
    SpObjectTokenCategory, SpStream, SpVoice,
};
use windows::Win32::System::Com::{
    CLSCTX_ALL, COINIT_APARTMENTTHREADED, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx,
    CoTaskMemFree, CoUninitialize,
};
use windows::core::{GUID, IUnknown, Interface, PCWSTR, PWSTR, w};

/// SPDFID_WaveFormatEx from sapi.h.
const SPDFID_WAVE_FORMAT_EX: GUID = GUID::from_u128(0xc31adbae_527f_4ff5_a230_f62bb61ff70c);

const INITIAL_SILENCE_TIMEOUT_MS: i32 = 7_000;
const BABBLE_TIMEOUT_MS: i32 = 14_000;
const END_SILENCE_TIMEOUT_MS: i32 = 1_200;
const END_SILENCE_TIMEOUT_AMBIGUOUS_MS: i32 = 1_500;

pub(super) struct SpeechSummary {
    pub recognizers: usize,
    pub voices: usize,
    #[allow(dead_code)]
    pub recognizer_cultures: Vec<String>,
    #[allow(dead_code)]
    pub voice_cultures: Vec<String>,
    pub culture: String,
}

pub(super) enum RecognizeOutcome {
    Transcript {
        text: String,
        confidence: Option<f64>,
    },
    Error {
        reason: &'static str,
        detail: String,
    },
    Canceled,
}

struct ComGuard {
    initialized: bool,
}

impl ComGuard {
    fn init(multithreaded: bool) -> Self {
        let mode = if multithreaded {
            COINIT_MULTITHREADED
        } else {
            COINIT_APARTMENTTHREADED
        };
        let hr = unsafe { CoInitializeEx(None, mode) };
        Self {
            initialized: hr.is_ok(),
        }
    }
}

impl Drop for ComGuard {
    fn drop(&mut self) {
        if self.initialized {
            unsafe { CoUninitialize() };
        }
    }
}

fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

fn lcid_to_locale_name(lcid: u32) -> Option<String> {
    let mut buffer = [0u16; 85];
    let length = unsafe { LCIDToLocaleName(lcid, Some(&mut buffer), 0) };
    if length <= 0 {
        return None;
    }
    let end = (length as usize).saturating_sub(1).min(buffer.len());
    String::from_utf16(&buffer[..end]).ok()
}

/// Current UI culture (Node `CultureInfo.CurrentUICulture.Name`), e.g. `zh-CN`.
pub(super) fn ui_culture() -> String {
    let language_id = unsafe { GetUserDefaultUILanguage() };
    if let Some(name) = lcid_to_locale_name(language_id as u32) {
        return name;
    }
    let mut buffer = [0u16; 85];
    let length = unsafe { GetUserDefaultLocaleName(&mut buffer) };
    if length > 0 {
        let end = (length as usize).saturating_sub(1).min(buffer.len());
        if let Ok(name) = String::from_utf16(&buffer[..end]) {
            return name;
        }
    }
    String::new()
}

fn token_attribute(token: &ISpObjectToken, name: &str) -> Option<String> {
    let wide_name = wide(name);
    unsafe {
        let attributes = token.OpenKey(w!("Attributes")).ok()?;
        let value: PWSTR = attributes.GetStringValue(PCWSTR(wide_name.as_ptr())).ok()?;
        if value.0.is_null() {
            return None;
        }
        let text = value.to_string().ok();
        CoTaskMemFree(Some(value.0 as *const core::ffi::c_void));
        text.map(|text| text.trim().to_owned())
            .filter(|text| !text.is_empty())
    }
}

/// SAPI token `Language` attributes are hexadecimal LCIDs ("409", "804");
/// accept a full locale name untouched if a provider stores one.
pub(super) fn language_attribute_to_culture(language: &str) -> String {
    let first = language.split(';').next().unwrap_or("").trim();
    let hex = first
        .strip_prefix("0x")
        .or_else(|| first.strip_prefix("0X"))
        .unwrap_or(first);
    match u16::from_str_radix(hex, 16) {
        Ok(lcid) => lcid_to_locale_name(lcid as u32).unwrap_or_else(|| first.to_owned()),
        Err(_) => first.to_owned(),
    }
}

pub(super) struct TokenEntry {
    pub token: ISpObjectToken,
    pub culture: String,
    #[allow(dead_code)]
    pub name: String,
}

fn enumerate_tokens(category: PCWSTR) -> Vec<TokenEntry> {
    let mut entries = Vec::new();
    unsafe {
        let Ok(category_object) =
            CoCreateInstance::<_, ISpObjectTokenCategory>(&SpObjectTokenCategory, None, CLSCTX_ALL)
        else {
            return entries;
        };
        if category_object.SetId(category, false).is_err() {
            return entries;
        }
        let Ok(enumerator) = category_object.EnumTokens(PCWSTR::null(), PCWSTR::null()) else {
            return entries;
        };
        loop {
            let mut token: Option<ISpObjectToken> = None;
            let mut fetched = 0u32;
            if enumerator.Next(1, &mut token, Some(&mut fetched)).is_err() || fetched == 0 {
                break;
            }
            let Some(token) = token else { break };
            let culture = token_attribute(&token, "Language")
                .map(|language| language_attribute_to_culture(&language))
                .unwrap_or_default();
            let name = token_attribute(&token, "Name").unwrap_or_default();
            entries.push(TokenEntry {
                token,
                culture,
                name,
            });
        }
    }
    entries
}

fn default_token(category: PCWSTR) -> Option<ISpObjectToken> {
    unsafe {
        let category_object: ISpObjectTokenCategory =
            CoCreateInstance(&SpObjectTokenCategory, None, CLSCTX_ALL).ok()?;
        category_object.SetId(category, false).ok()?;
        let token_id: PWSTR = category_object.GetDefaultTokenId().ok()?;
        if token_id.0.is_null() {
            return None;
        }
        let id = token_id.to_string().ok();
        CoTaskMemFree(Some(token_id.0 as *const core::ffi::c_void));
        let id = id?;
        let token: ISpObjectToken = CoCreateInstance(&SpObjectToken, None, CLSCTX_ALL).ok()?;
        let wide_id = wide(&id);
        token
            .SetId(PCWSTR::null(), PCWSTR(wide_id.as_ptr()), false)
            .ok()?;
        Some(token)
    }
}

/// One summary pass for the `Ready` event and `selftest`-like diagnostics.
/// Never panics when SAPI or its registry keys are unavailable.
pub(super) fn speech_summary() -> SpeechSummary {
    let _com = ComGuard::init(true);
    let recognizers = enumerate_tokens(SPCAT_RECOGNIZERS);
    let voices = enumerate_tokens(SPCAT_VOICES);
    SpeechSummary {
        recognizers: recognizers.len(),
        voices: voices.len(),
        recognizer_cultures: recognizers
            .iter()
            .map(|entry| entry.culture.clone())
            .collect(),
        voice_cultures: voices.iter().map(|entry| entry.culture.clone()).collect(),
        culture: ui_culture(),
    }
}

/// Node PowerShell `Get-PreferredRecognizer`: env override, UI culture,
/// first `zh-CN*`, first `en-*`, then the first installed recognizer.
pub(super) fn pick_preferred_recognizer(entries: &[TokenEntry], ui: &str) -> Option<usize> {
    let env_wanted = std::env::var("CLT_ASSISTANT_CULTURE")
        .ok()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty());
    pick_preferred_recognizer_for(entries, ui, env_wanted.as_deref())
}

fn pick_preferred_recognizer_for(
    entries: &[TokenEntry],
    ui: &str,
    override_culture: Option<&str>,
) -> Option<usize> {
    let cultures: Vec<&str> = entries.iter().map(|entry| entry.culture.as_str()).collect();
    preferred_recognizer_index(&cultures, ui, override_culture)
}

/// Pure counterpart used by tests and by the wrapper above.
pub(super) fn preferred_recognizer_index(
    cultures: &[&str],
    ui: &str,
    override_culture: Option<&str>,
) -> Option<usize> {
    let wanted = override_culture.unwrap_or(ui);
    let find_case_insensitive =
        |predicate: &dyn Fn(&str) -> bool| cultures.iter().position(|culture| predicate(culture));
    find_case_insensitive(&|culture| culture.eq_ignore_ascii_case(&wanted))
        .or_else(|| {
            find_case_insensitive(&|culture| culture.to_ascii_lowercase().starts_with("zh-cn"))
        })
        .or_else(|| {
            find_case_insensitive(&|culture| culture.to_ascii_lowercase().starts_with("en-"))
        })
        .or_else(|| (!cultures.is_empty()).then_some(0))
}

fn spfei(event: windows::Win32::Media::Speech::SPEVENTENUM) -> u64 {
    1u64 << (event.0 as u64)
}

unsafe fn cleanup_recognizer(recognizer: &ISpRecognizer, grammar: &ISpRecoGrammar) {
    unsafe {
        let _ = grammar.SetDictationState(SPRS_INACTIVE);
        let _ = recognizer.SetRecoState(SPRST_INACTIVE);
    }
}

/// One-shot local dictation using `SpInprocRecognizer` + a dictation grammar.
/// `on_ready` runs after the recognizer and default audio input are ready; it
/// returns `false` to abort (canceled). Errors map to the Node helper's
/// reasons (`no-recognizer`, `no-microphone`, `audio-error`, `no-match`).
pub(super) fn recognize_once(
    canceled: &AtomicBool,
    on_ready: &mut dyn FnMut(&str) -> bool,
) -> RecognizeOutcome {
    if canceled.load(Ordering::SeqCst) {
        return RecognizeOutcome::Canceled;
    }
    let _com = ComGuard::init(true);
    let entries = enumerate_tokens(SPCAT_RECOGNIZERS);
    if entries.is_empty() {
        return RecognizeOutcome::Error {
            reason: "no-recognizer",
            detail: "Windows has no installed speech recognizer.".to_owned(),
        };
    }
    let ui = ui_culture();
    let Some(index) = pick_preferred_recognizer(&entries, &ui) else {
        return RecognizeOutcome::Error {
            reason: "no-recognizer",
            detail: "Windows has no installed speech recognizer.".to_owned(),
        };
    };
    let picked = &entries[index];
    let culture = picked.culture.clone();

    unsafe {
        let recognizer: ISpRecognizer =
            match CoCreateInstance(&SpInprocRecognizer, None, CLSCTX_ALL) {
                Ok(recognizer) => recognizer,
                Err(error) => {
                    return RecognizeOutcome::Error {
                        reason: "audio-error",
                        detail: format!("SpInprocRecognizer: {error}"),
                    };
                }
            };
        if let Err(error) = recognizer.SetRecognizer(&picked.token) {
            return RecognizeOutcome::Error {
                reason: "audio-error",
                detail: format!("SetRecognizer: {error}"),
            };
        }

        let mut input_set = false;
        if let Some(input) = default_token(SPCAT_AUDIOIN) {
            if let Ok(input_unknown) = input.cast::<IUnknown>() {
                if recognizer.SetInput(&input_unknown, false).is_ok() {
                    input_set = true;
                }
            }
        }
        if !input_set && recognizer.SetInput(None::<&IUnknown>, true).is_err() {
            return RecognizeOutcome::Error {
                reason: "no-microphone",
                detail: "Unable to set the default audio input device.".to_owned(),
            };
        }

        let context: ISpRecoContext = match recognizer.CreateRecoContext() {
            Ok(context) => context,
            Err(error) => {
                return RecognizeOutcome::Error {
                    reason: "audio-error",
                    detail: format!("CreateRecoContext: {error}"),
                };
            }
        };
        let grammar: ISpRecoGrammar = match context.CreateGrammar(0) {
            Ok(grammar) => grammar,
            Err(error) => {
                return RecognizeOutcome::Error {
                    reason: "audio-error",
                    detail: format!("CreateGrammar: {error}"),
                };
            }
        };
        if let Err(error) = grammar.LoadDictation(PCWSTR::null(), SPLO_STATIC) {
            return RecognizeOutcome::Error {
                reason: "audio-error",
                detail: format!("LoadDictation: {error}"),
            };
        }
        // Match System.Speech's Recognize() timeouts: 7 s initial silence,
        // 14 s babble, 1.2 s / 1.5 s end silence. Unsupported properties are
        // ignored; our wait loop also has an upper bound.
        let _ = recognizer.SetPropertyNum(w!("InitialSilenceTimeout"), INITIAL_SILENCE_TIMEOUT_MS);
        let _ = recognizer.SetPropertyNum(w!("BabbleTimeout"), BABBLE_TIMEOUT_MS);
        let _ = recognizer.SetPropertyNum(w!("EndSilenceTimeout"), END_SILENCE_TIMEOUT_MS);
        let _ = recognizer.SetPropertyNum(
            w!("EndSilenceTimeoutAmbiguous"),
            END_SILENCE_TIMEOUT_AMBIGUOUS_MS,
        );

        // SAPI requires the two reserved event bits in every ISpRecoContext
        // interest mask (SetInterest returns E_INVALIDARG without them; the
        // sapi-lite reference sets the same two bits).
        let interest = spfei(SPEI_RECOGNITION)
            | spfei(SPEI_SOUND_START)
            | spfei(SPEI_END_SR_STREAM)
            | spfei(SPEI_FALSE_RECOGNITION)
            | spfei(SPEI_RESERVED1)
            | spfei(SPEI_RESERVED2);
        if let Err(error) = context.SetInterest(interest, interest) {
            return RecognizeOutcome::Error {
                reason: "audio-error",
                detail: format!("SetInterest: {error}"),
            };
        }
        if let Err(error) = context.SetNotifyWin32Event() {
            return RecognizeOutcome::Error {
                reason: "audio-error",
                detail: format!("SetNotifyWin32Event: {error}"),
            };
        }
        if let Err(error) = grammar.SetDictationState(SPRS_ACTIVE) {
            return RecognizeOutcome::Error {
                reason: "audio-error",
                detail: format!("SetDictationState: {error}"),
            };
        }
        let _ = recognizer.SetRecoState(SPRST_ACTIVE);

        if canceled.load(Ordering::SeqCst) || !on_ready(&culture) {
            cleanup_recognizer(&recognizer, &grammar);
            return RecognizeOutcome::Canceled;
        }

        let started = Instant::now();
        let hard_deadline = Duration::from_millis(30_000);
        let initial_silence_deadline =
            Duration::from_millis(INITIAL_SILENCE_TIMEOUT_MS as u64 + 250);
        let mut sound_started = false;
        loop {
            if canceled.load(Ordering::SeqCst) {
                cleanup_recognizer(&recognizer, &grammar);
                return RecognizeOutcome::Canceled;
            }
            let elapsed = started.elapsed();
            if elapsed >= hard_deadline || (!sound_started && elapsed >= initial_silence_deadline) {
                cleanup_recognizer(&recognizer, &grammar);
                return RecognizeOutcome::Error {
                    reason: "no-match",
                    detail: "The recognizer returned no phrase.".to_owned(),
                };
            }
            if let Err(error) = context.WaitForNotifyEvent(100) {
                cleanup_recognizer(&recognizer, &grammar);
                return RecognizeOutcome::Error {
                    reason: "audio-error",
                    detail: format!("WaitForNotifyEvent: {error}"),
                };
            }
            loop {
                let mut event = std::mem::zeroed::<SPEVENT>();
                let mut fetched = 0u32;
                if let Err(error) = context.GetEvents(1, &mut event, &mut fetched) {
                    cleanup_recognizer(&recognizer, &grammar);
                    return RecognizeOutcome::Error {
                        reason: "audio-error",
                        detail: format!("GetEvents: {error}"),
                    };
                }
                if fetched == 0 {
                    break;
                }
                let bits = event._bitfield as u32;
                let event_id = (bits & 0xFFFF) as i32;
                let param_type = (bits >> 16) as i32;
                let lparam = event.lParam.0;
                if param_type == SPET_LPARAM_IS_OBJECT.0 {
                    if lparam != 0 {
                        // GetEvents transfers ownership of object lParams.
                        let unknown = IUnknown::from_raw(lparam as *mut core::ffi::c_void);
                        if event_id == SPEI_RECOGNITION.0 {
                            let outcome = match unknown.cast::<ISpRecoResult>() {
                                Ok(result) => match extract_recognition(&result) {
                                    Ok((text, confidence)) => {
                                        RecognizeOutcome::Transcript { text, confidence }
                                    }
                                    Err(error) => RecognizeOutcome::Error {
                                        reason: "audio-error",
                                        detail: error,
                                    },
                                },
                                Err(error) => RecognizeOutcome::Error {
                                    reason: "audio-error",
                                    detail: format!("ISpRecoResult: {error}"),
                                },
                            };
                            cleanup_recognizer(&recognizer, &grammar);
                            return outcome;
                        }
                    }
                } else if param_type == SPET_LPARAM_IS_STRING.0
                    || param_type == SPET_LPARAM_IS_POINTER.0
                {
                    if lparam != 0 {
                        CoTaskMemFree(Some(lparam as *const core::ffi::c_void));
                    }
                } else if event_id == SPEI_SOUND_START.0 {
                    sound_started = true;
                } else if event_id == SPEI_END_SR_STREAM.0 {
                    // The recognizer ended without a phrase; the loop's
                    // deadline (or cancellation) resolves the turn.
                } else if event_id == SPEI_FALSE_RECOGNITION.0 {
                    // Babble/incomprehensible input; keep listening until the
                    // overall deadline like System.Speech's single Recognize.
                }
            }
        }
    }
}

unsafe fn extract_recognition(result: &ISpRecoResult) -> Result<(String, Option<f64>), String> {
    unsafe {
        let mut text = String::new();
        let mut text_ptr = PWSTR::null();
        if let Err(error) = result.GetText(0, u32::MAX, true, &mut text_ptr, None) {
            return Err(format!("GetText: {error}"));
        }
        if !text_ptr.0.is_null() {
            if let Ok(value) = text_ptr.to_string() {
                text = value;
            }
            CoTaskMemFree(Some(text_ptr.0 as *const core::ffi::c_void));
        }
        let mut confidence = None;
        if let Ok(phrase_ptr) = result.GetPhrase() {
            if !phrase_ptr.is_null() {
                let phrase = &*(phrase_ptr as *const SPPHRASE_50);
                let value = phrase.Rule.SREngineConfidence;
                if value.is_finite() {
                    confidence = Some(value as f64);
                }
            }
        }
        Ok((text, confidence))
    }
}

/// Node PowerShell's language heuristic for picking an installed SAPI voice.
pub(super) fn wanted_voice_culture(text: &str, ui_culture: &str) -> String {
    let has = |start: char, end: char| text.chars().any(|c| c >= start && c <= end);
    if has('\u{3040}', '\u{30FF}') {
        "ja-JP".to_owned()
    } else if has('\u{AC00}', '\u{D7AF}') {
        "ko-KR".to_owned()
    } else if has('\u{4E00}', '\u{9FFF}') {
        if ui_culture.to_ascii_lowercase().starts_with("zh-") {
            ui_culture.to_owned()
        } else {
            "zh-CN".to_owned()
        }
    } else if has('\u{0400}', '\u{04FF}') {
        "ru-RU".to_owned()
    } else if ui_culture.to_ascii_lowercase().starts_with("en-") {
        ui_culture.to_owned()
    } else {
        "en-US".to_owned()
    }
}

/// Pick a voice like the PowerShell helper: exact culture, same language
/// prefix, UI culture, then the first installed voice.
pub(super) fn pick_voice(entries: &[TokenEntry], wanted: &str, ui_culture: &str) -> Option<usize> {
    let cultures: Vec<&str> = entries.iter().map(|entry| entry.culture.as_str()).collect();
    pick_voice_index(&cultures, wanted, ui_culture)
}

/// Pure counterpart of [`pick_voice`].
pub(super) fn pick_voice_index(cultures: &[&str], wanted: &str, ui_culture: &str) -> Option<usize> {
    let equal = |culture: &str, target: &str| culture.eq_ignore_ascii_case(target);
    cultures
        .iter()
        .position(|culture| equal(culture, wanted))
        .or_else(|| {
            let prefix: String = wanted
                .chars()
                .take(2)
                .collect::<String>()
                .to_ascii_lowercase();
            cultures
                .iter()
                .position(|culture| culture.to_ascii_lowercase().starts_with(&prefix))
        })
        .or_else(|| {
            cultures
                .iter()
                .position(|culture| equal(culture, ui_culture))
        })
        .or_else(|| (!cultures.is_empty()).then_some(0))
}

/// Render `text` offline with the local SAPI voice to a PCM WAV file.
/// Mirrors the helper's `speak` mode: automatic voice by script, rate 0,
/// volume 100, plain (non-XML) text.
pub(super) fn synthesize_local_to_wav(text: &str, wav_path: &Path) -> Result<(), String> {
    let _com = ComGuard::init(true);
    let entries = enumerate_tokens(SPCAT_VOICES);
    if entries.is_empty() {
        return Err("Windows has no installed speech voice.".to_owned());
    }
    let ui = ui_culture();
    let wanted = wanted_voice_culture(text, &ui);
    let picked = pick_voice(&entries, &wanted, &ui)
        .map(|index| &entries[index])
        .ok_or_else(|| "Windows has no installed speech voice.".to_owned())?;

    unsafe {
        let voice: ISpVoice = CoCreateInstance(&SpVoice, None, CLSCTX_ALL)
            .map_err(|error| format!("SpVoice: {error}"))?;
        let _ = voice.SetVoice(&picked.token);
        let _ = voice.SetRate(0);
        let _ = voice.SetVolume(100);

        let stream: ISpStream = CoCreateInstance(&SpStream, None, CLSCTX_ALL)
            .map_err(|error| format!("SpStream: {error}"))?;
        let path_text = wav_path.to_string_lossy();
        let wide_path = wide(&path_text);
        let format = WAVEFORMATEX {
            wFormatTag: 1, // WAVE_FORMAT_PCM
            nChannels: 1,
            nSamplesPerSec: 22_050,
            nAvgBytesPerSec: 44_100,
            nBlockAlign: 2,
            wBitsPerSample: 16,
            cbSize: 0,
        };
        stream
            .BindToFile(
                PCWSTR(wide_path.as_ptr()),
                SPFM_CREATE_ALWAYS,
                Some(&SPDFID_WAVE_FORMAT_EX),
                Some(&format),
                0,
            )
            .map_err(|error| format!("BindToFile: {error}"))?;
        let stream_unknown: IUnknown = stream
            .cast()
            .map_err(|error| format!("ISpStream: {error}"))?;
        voice
            .SetOutput(&stream_unknown, true)
            .map_err(|error| format!("SetOutput: {error}"))?;

        let wide_text = wide(text);
        let outcome = voice
            .Speak(PCWSTR(wide_text.as_ptr()), SVSFIsNotXML.0 as u32, None)
            .map_err(|error| format!("Speak: {error}"));
        drop(voice);
        let _ = stream.Close();
        outcome
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::Media::Speech::SPFM_OPEN_READONLY;

    #[test]
    fn voice_culture_heuristic_matches_powershell_helper() {
        assert_eq!(wanted_voice_culture("你好，世界", "en-US"), "zh-CN");
        assert_eq!(wanted_voice_culture("你好，世界", "zh-TW"), "zh-TW");
        assert_eq!(wanted_voice_culture("Hello there", "en-US"), "en-US");
        assert_eq!(wanted_voice_culture("Hello there", "zh-CN"), "en-US");
        assert_eq!(wanted_voice_culture("こんにちは世界", "zh-CN"), "ja-JP");
        assert_eq!(wanted_voice_culture("안녕하세요", "en-US"), "ko-KR");
        assert_eq!(wanted_voice_culture("Привет мир", "en-US"), "ru-RU");
        // Priority is Japanese, Korean, Chinese, Russian, then English.
        // Kanji alone is in the CJK unified range, so it selects Chinese; only
        // kana triggers the Japanese branch (same as the PowerShell regexes).
        assert_eq!(wanted_voice_culture("日本語 中文", "en-US"), "zh-CN");
        assert_eq!(
            wanted_voice_culture("日本語のテスト 中文", "en-US"),
            "ja-JP"
        );
        assert_eq!(wanted_voice_culture("한국어 中文", "en-US"), "ko-KR");
        assert_eq!(wanted_voice_culture("中文 Привет", "en-US"), "zh-CN");
    }

    #[test]
    fn voice_selection_prefers_exact_then_prefix_then_ui_then_first() {
        let list = ["en-US", "zh-CN", "zh-TW", "ja-JP"];
        assert_eq!(pick_voice_index(&list, "zh-CN", "en-US"), Some(1));
        assert_eq!(
            pick_voice_index(&list, "zh-HK", "en-US"),
            Some(1),
            "same-language prefix picks the first zh voice"
        );
        assert_eq!(
            pick_voice_index(&list, "fr-FR", "en-US"),
            Some(0),
            "no prefix match falls back to the UI culture"
        );
        assert_eq!(pick_voice_index(&list, "fr-FR", "zh-TW"), Some(2));
        assert_eq!(pick_voice_index(&list, "ja-JP", "zh-CN"), Some(3));
        let two = ["zh-CN", "fr-FR"];
        assert_eq!(pick_voice_index(&two, "fr-FR", "en-US"), Some(1));
        assert_eq!(pick_voice_index(&[], "en-US", "en-US"), None);
        assert_eq!(pick_voice_index(&["zh-cn"], "zh-CN", "en-US"), Some(0));
        // Prefix hit (fr-FR) wins over UI-culture hit (en-US) when exact is absent.
        let mix = ["en-US", "fr-FR", "zh-CN"];
        assert_eq!(pick_voice_index(&mix, "fr-CA", "en-US"), Some(1));
        // Without a prefix hit, the UI culture wins over the first voice.
        let no_prefix = ["ja-JP", "en-US"];
        assert_eq!(pick_voice_index(&no_prefix, "fr-FR", "en-US"), Some(1));
    }

    #[test]
    fn language_attributes_are_hex_lcids_or_locale_names() {
        // Independent of installed voices: parsing only.
        assert_eq!(language_attribute_to_culture("409"), "en-US");
        assert_eq!(language_attribute_to_culture("804"), "zh-CN");
        assert_eq!(language_attribute_to_culture("0x404"), "zh-TW");
        assert_eq!(language_attribute_to_culture("411"), "ja-JP");
        assert_eq!(language_attribute_to_culture("412"), "ko-KR");
        assert_eq!(language_attribute_to_culture("419"), "ru-RU");
        assert_eq!(language_attribute_to_culture("409;409"), "en-US");
        assert_eq!(language_attribute_to_culture("zh-CN"), "zh-CN");
        assert_eq!(
            language_attribute_to_culture("not-a-language"),
            "not-a-language"
        );
    }

    #[test]
    fn preferred_recognizer_prefers_zh_cn_then_en_then_first() {
        let list = ["ja-JP", "en-GB", "zh-CN", "zh-TW"];
        assert_eq!(
            preferred_recognizer_index(&list, "en-US", None),
            Some(2),
            "zh-CN* wins before en-*"
        );
        assert_eq!(preferred_recognizer_index(&list, "zh-TW", None), Some(3));
        assert_eq!(preferred_recognizer_index(&list, "fr-FR", None), Some(2));
        assert_eq!(
            preferred_recognizer_index(&list, "fr-FR", Some("en-GB")),
            Some(1)
        );
        let no_zh_cn = ["ja-JP", "en-GB", "zh-TW"];
        assert_eq!(
            preferred_recognizer_index(&no_zh_cn, "fr-FR", None),
            Some(1)
        );
        assert_eq!(
            preferred_recognizer_index(&["ja-JP"], "en-US", None),
            Some(0)
        );
        assert_eq!(preferred_recognizer_index(&[], "en-US", None), None);
        let only_en = ["en-US", "ja-JP"];
        assert_eq!(preferred_recognizer_index(&only_en, "fr-FR", None), Some(0));
        let zh_tw_only = ["ja-JP", "zh-TW"];
        assert_eq!(
            preferred_recognizer_index(&zh_tw_only, "en-US", None),
            Some(0),
            "only zh-CN* and en-* are special-cased"
        );
    }

    #[test]
    fn event_interest_uses_sapi_bit_positions() {
        assert_eq!(spfei(SPEI_RECOGNITION), 1u64 << 38);
        assert_eq!(spfei(SPEI_SOUND_START), 1u64 << 35);
        assert_eq!(spfei(SPEI_END_SR_STREAM), 1u64 << 34);
        assert_eq!(spfei(SPEI_FALSE_RECOGNITION), 1u64 << 43);
        assert_eq!(spfei(SPEI_RESERVED1), 1u64 << 30);
        assert_eq!(spfei(SPEI_RESERVED2), 1u64 << 33);
        assert_eq!(SPEI_RECOGNITION.0, 38);
        assert_eq!(SPET_LPARAM_IS_OBJECT.0, 2);
    }

    #[test]
    #[ignore = "live Windows SAPI diagnostics (COM enumeration)"]
    fn live_summary_diagnostics() {
        let summary = speech_summary();
        println!(
            "SAPI UI culture: {:?}; recognizers: {:?}; voices: {:?}",
            summary.culture, summary.recognizer_cultures, summary.voice_cultures
        );
        assert_eq!(summary.recognizers, summary.recognizer_cultures.len());
        assert_eq!(summary.voices, summary.voice_cultures.len());
    }

    #[test]
    #[ignore = "live Windows SAPI synthesis writes a WAV to the temp directory"]
    fn live_local_synthesis_produces_a_wav() {
        let path = std::env::temp_dir().join(format!("clt-sapi-test-{}.wav", uuid::Uuid::new_v4()));
        let result = synthesize_local_to_wav("你好，这是本机离线语音测试。", &path);
        match result {
            Ok(()) => {
                let data = std::fs::read(&path).unwrap();
                println!("local SAPI WAV bytes: {}", data.len());
                assert!(data.len() > 44);
                assert_eq!(&data[..4], b"RIFF");
                assert_eq!(&data[8..12], b"WAVE");
                let _ = std::fs::remove_file(&path);
            }
            Err(error) => {
                let _ = std::fs::remove_file(&path);
                panic!("local SAPI synthesis failed: {error}");
            }
        }
    }

    #[test]
    #[ignore = "live Windows SAPI diagnostics: opens the default microphone and waits for silence (nothing is spoken)"]
    fn live_recognition_no_speech_is_honest() {
        let canceled = AtomicBool::new(false);
        let mut heard_culture = None;
        let outcome = recognize_once(&canceled, &mut |culture| {
            heard_culture = Some(culture.to_owned());
            true
        });
        println!("ready culture: {heard_culture:?}");
        match outcome {
            RecognizeOutcome::Transcript { text, confidence } => {
                // Background speech could legitimately be picked up, but this
                // diagnostic never claims a transcript from silence.
                println!("unexpected background transcript: {text:?} confidence={confidence:?}");
            }
            RecognizeOutcome::Error { reason, detail } => {
                println!("error reason={reason} detail={detail}");
                assert!(matches!(
                    reason,
                    "no-recognizer" | "no-microphone" | "audio-error" | "no-match"
                ));
                assert!(!detail.is_empty());
            }
            RecognizeOutcome::Canceled => panic!("diagnostic was not canceled"),
        }
    }

    #[test]
    #[ignore = "live Windows SAPI diagnostics: probes valid SetInterest masks"]
    fn live_interest_mask_probe() {
        let _com = ComGuard::init(true);
        unsafe {
            let recognizer: ISpRecognizer =
                CoCreateInstance(&SpInprocRecognizer, None, CLSCTX_ALL).unwrap();
            let context: ISpRecoContext = recognizer.CreateRecoContext().unwrap();
            let masks: [(&str, u64); 8] = [
                ("recognition", spfei(SPEI_RECOGNITION)),
                (
                    "recognition|end|false",
                    spfei(SPEI_RECOGNITION)
                        | spfei(SPEI_END_SR_STREAM)
                        | spfei(SPEI_FALSE_RECOGNITION),
                ),
                (
                    "recognition|sound_start",
                    spfei(SPEI_RECOGNITION) | spfei(SPEI_SOUND_START),
                ),
                (
                    "all four",
                    spfei(SPEI_RECOGNITION)
                        | spfei(SPEI_SOUND_START)
                        | spfei(SPEI_END_SR_STREAM)
                        | spfei(SPEI_FALSE_RECOGNITION),
                ),
                ("sound_start", spfei(SPEI_SOUND_START)),
                (
                    "reserved+recognition",
                    spfei(SPEI_RECOGNITION) | (1u64 << 30) | (1u64 << 33),
                ),
                ("zero", 0),
                ("all 34..=55", ((1u64 << 56) - 1) ^ ((1u64 << 34) - 1)),
            ];
            for (label, mask) in masks {
                let result = context.SetInterest(mask, mask);
                println!("{label}: mask=0x{mask:X} => {result:?}");
            }
        }
    }

    #[test]
    #[ignore = "live Windows SAPI diagnostics: feeds a synthesized WAV into the in-process dictation recognizer"]
    fn live_recognition_from_synthesized_wav() {
        let _com = ComGuard::init(true);
        let dir = std::env::temp_dir().join(format!("clt-sapi-recog-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let wav = dir.join("speech.wav");
        synthesize_local_to_wav("你好，世界。今天天气不错。", &wav).expect("local synthesis");
        let mut found: Option<(String, Option<f64>)> = None;
        unsafe {
            let entries = enumerate_tokens(SPCAT_RECOGNIZERS);
            let index = pick_preferred_recognizer(&entries, &ui_culture()).expect("recognizer");
            let recognizer: ISpRecognizer =
                CoCreateInstance(&SpInprocRecognizer, None, CLSCTX_ALL).unwrap();
            recognizer.SetRecognizer(&entries[index].token).unwrap();
            let stream: ISpStream = CoCreateInstance(&SpStream, None, CLSCTX_ALL).unwrap();
            let wide_path = wide(&wav.to_string_lossy());
            let format = WAVEFORMATEX {
                wFormatTag: 1,
                nChannels: 1,
                nSamplesPerSec: 22_050,
                nAvgBytesPerSec: 44_100,
                nBlockAlign: 2,
                wBitsPerSample: 16,
                cbSize: 0,
            };
            stream
                .BindToFile(
                    PCWSTR(wide_path.as_ptr()),
                    SPFM_OPEN_READONLY,
                    Some(&SPDFID_WAVE_FORMAT_EX),
                    Some(&format),
                    0,
                )
                .unwrap();
            let input: IUnknown = stream.cast().unwrap();
            recognizer.SetInput(&input, true).unwrap();
            let context: ISpRecoContext = recognizer.CreateRecoContext().unwrap();
            let grammar: ISpRecoGrammar = context.CreateGrammar(0).unwrap();
            grammar.LoadDictation(PCWSTR::null(), SPLO_STATIC).unwrap();
            let interest = spfei(SPEI_RECOGNITION)
                | spfei(SPEI_SOUND_START)
                | spfei(SPEI_END_SR_STREAM)
                | spfei(SPEI_FALSE_RECOGNITION)
                | spfei(SPEI_RESERVED1)
                | spfei(SPEI_RESERVED2);
            context.SetInterest(interest, interest).unwrap();
            context.SetNotifyWin32Event().unwrap();
            grammar.SetDictationState(SPRS_ACTIVE).unwrap();
            let _ = recognizer.SetRecoState(SPRST_ACTIVE);
            let started = Instant::now();
            while started.elapsed() < Duration::from_secs(15) && found.is_none() {
                let _ = context.WaitForNotifyEvent(100);
                loop {
                    let mut event = std::mem::zeroed::<SPEVENT>();
                    let mut fetched = 0u32;
                    if context.GetEvents(1, &mut event, &mut fetched).is_err() || fetched == 0 {
                        break;
                    }
                    let bits = event._bitfield as u32;
                    let id = (bits & 0xFFFF) as i32;
                    let param_type = (bits >> 16) as i32;
                    let lparam = event.lParam.0;
                    if param_type == SPET_LPARAM_IS_OBJECT.0 && lparam != 0 {
                        let unknown = IUnknown::from_raw(lparam as *mut core::ffi::c_void);
                        if id == SPEI_RECOGNITION.0 {
                            if let Ok(result) = unknown.cast::<ISpRecoResult>() {
                                found = extract_recognition(&result).ok();
                            }
                        }
                    } else if (param_type == SPET_LPARAM_IS_STRING.0
                        || param_type == SPET_LPARAM_IS_POINTER.0)
                        && lparam != 0
                    {
                        CoTaskMemFree(Some(lparam as *const core::ffi::c_void));
                    } else if id == SPEI_SOUND_START.0 {
                        println!("sound-start");
                    } else if id == SPEI_END_SR_STREAM.0 {
                        println!("end-sr-stream");
                    } else if id == SPEI_FALSE_RECOGNITION.0 {
                        println!("false-recognition");
                    }
                }
            }
            let _ = grammar.SetDictationState(SPRS_INACTIVE);
            let _ = recognizer.SetRecoState(SPRST_INACTIVE);
            let _ = stream.Close();
        }
        println!("wav recognition result: {found:?}");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
