//! Thin adapter between the native desktop voice runtime and the AI Bridge.
//!
//! The voice module owns the Win32/audio work and emits its own strongly typed
//! events; the bridge consumes the `VoiceRuntime` trait and its event enum. This
//! adapter keeps both modules independent and maps event payloads one-to-one.

use std::sync::Arc;

use tokio::sync::mpsc;

use crate::ai_bridge::{
    ListenOptions, SpeakEventInfo, SpeakOptions, VoiceEvent as BridgeVoiceEvent, VoiceReadyInfo,
    VoiceRuntime as BridgeVoiceRuntime,
};
use crate::voice::{
    ListenEngine, SpeechEnd, SpeechEngine, SpeechInfo, VoiceErrorInfo, VoiceErrorSource,
    VoiceEvent as NativeVoiceEvent, VoiceReady, VoiceRuntime as NativeVoiceRuntime,
};

struct NativeVoice {
    runtime: Arc<NativeVoiceRuntime>,
}

fn speech_engine(engine: SpeechEngine) -> String {
    match engine {
        SpeechEngine::Edge => "edge".to_owned(),
        SpeechEngine::Windows => "windows".to_owned(),
    }
}

fn error_source(source: VoiceErrorSource) -> String {
    match source {
        VoiceErrorSource::Hotkey => "hotkey".to_owned(),
        VoiceErrorSource::Listen => "listen".to_owned(),
        VoiceErrorSource::Speak => "speak".to_owned(),
    }
}

fn speak_start(info: SpeechInfo) -> SpeakEventInfo {
    SpeakEventInfo {
        voice: Some(info.voice),
        engine: Some(speech_engine(info.engine)),
        fallback: Some(info.fallback),
        fallback_reason: Some(info.fallback_reason),
        ok: None,
        reason: None,
    }
}

fn speak_end(end: SpeechEnd) -> SpeakEventInfo {
    let speech_engine = speech_engine(end.info.engine);
    SpeakEventInfo {
        voice: Some(end.info.voice),
        engine: Some(speech_engine),
        fallback: Some(end.info.fallback),
        fallback_reason: Some(end.info.fallback_reason),
        ok: Some(end.ok),
        reason: Some(end.reason),
    }
}

/// Map one native voice event to the AI Bridge event contract.
pub fn map_event(event: NativeVoiceEvent) -> Option<BridgeVoiceEvent> {
    match event {
        NativeVoiceEvent::Ready(VoiceReady {
            hotkey,
            hotkey_registered,
            culture,
            recognizers,
            voices,
        }) => Some(BridgeVoiceEvent::Ready(VoiceReadyInfo {
            hotkey,
            hotkey_registered,
            culture,
            recognizers: u32::try_from(recognizers).unwrap_or(u32::MAX),
            voices: u32::try_from(voices).unwrap_or(u32::MAX),
        })),
        NativeVoiceEvent::Hotkey { source: _ } => Some(BridgeVoiceEvent::Hotkey),
        NativeVoiceEvent::ListenReady { .. } => None,
        NativeVoiceEvent::Transcript(transcript) => Some(BridgeVoiceEvent::Transcript { text: transcript.text }),
        NativeVoiceEvent::Recorded(recording) => Some(BridgeVoiceEvent::Recorded {
            path: recording.path.to_string_lossy().into_owned(),
        }),
        NativeVoiceEvent::VoiceError(VoiceErrorInfo { source, reason, detail: _ }) => {
            Some(BridgeVoiceEvent::VoiceError {
                source: error_source(source),
                reason,
            })
        }
        NativeVoiceEvent::SpeakStart(info) => {
            Some(BridgeVoiceEvent::SpeakStart(speak_start(info)))
        }
        NativeVoiceEvent::SpeakEnd(end) => Some(BridgeVoiceEvent::SpeakEnd(speak_end(end))),
    }
}

impl BridgeVoiceRuntime for NativeVoice {
    fn start(&self) {
        let _ = self.runtime.start(None);
    }

    fn start_embedded(&self) {
        let _ = self.runtime.start_embedded();
    }

    fn start_listening(&self, options: ListenOptions) -> bool {
        let engine = if options.engine == "cloud" {
            ListenEngine::Cloud
        } else {
            ListenEngine::Local
        };
        self.runtime.listen(engine, options.output_file)
    }

    fn cancel_listening(&self) {
        self.runtime.cancel_listening();
    }

    fn speak(&self, text: &str, options: SpeakOptions) -> bool {
        self.runtime
            .speak(text, &options.voice, &options.persona, options.bypass_cooldown)
    }

    fn stop_speaking(&self) {
        self.runtime.stop_speaking();
    }

    fn dispose(&self) {
        self.runtime.shutdown();
    }

    fn edge_tts_available(&self) -> Option<bool> {
        Some(self.runtime.edge_tts_available())
    }
}

/// Create the bridge-facing runtime plus a mapped event stream.
pub fn create_native_voice() -> (
    Arc<dyn BridgeVoiceRuntime>,
    mpsc::UnboundedReceiver<BridgeVoiceEvent>,
) {
    let (runtime, mut native_events) = NativeVoiceRuntime::new();
    let (sender, receiver) = mpsc::unbounded_channel();
    tokio::spawn(async move {
        while let Some(event) = native_events.recv().await {
            if let NativeVoiceEvent::VoiceError(error) = &event {
                tracing::warn!(
                    source = ?error.source,
                    reason = %error.reason,
                    detail = %error.detail,
                    "desktop voice runtime reported an error"
                );
            }
            if let Some(mapped) = map_event(event) {
                if sender.send(mapped).is_err() {
                    break;
                }
            }
        }
    });
    (Arc::new(NativeVoice { runtime: Arc::new(runtime) }), receiver)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::voice::HotkeySource;
    use std::path::PathBuf;

    #[test]
    fn maps_ready_and_hotkey_sources() {
        let ready = map_event(NativeVoiceEvent::Ready(VoiceReady {
            hotkey: "Ctrl+Alt+Space".to_owned(),
            hotkey_registered: false,
            culture: "zh-CN".to_owned(),
            recognizers: 1,
            voices: 2,
        }))
        .unwrap();
        match ready {
            BridgeVoiceEvent::Ready(info) => {
                assert_eq!(info.hotkey, "Ctrl+Alt+Space");
                assert!(!info.hotkey_registered);
                assert_eq!(info.culture, "zh-CN");
                assert_eq!(info.recognizers, 1);
                assert_eq!(info.voices, 2);
            }
            other => panic!("wrong event: {other:?}"),
        }
        assert!(matches!(
            map_event(NativeVoiceEvent::Hotkey { source: HotkeySource::Tray }),
            Some(BridgeVoiceEvent::Hotkey)
        ));
    }

    #[test]
    fn maps_recorded_path_error_source_and_speech_end() {
        let recorded = map_event(NativeVoiceEvent::Recorded(crate::voice::RecordingMeta {
            path: PathBuf::from("C:/Temp/clt-assistant-test.wav"),
            duration_ms: 1000,
            rate: 16000,
            bytes: 32000,
        }))
        .unwrap();
        match recorded {
            BridgeVoiceEvent::Recorded { path } => assert!(path.ends_with("clt-assistant-test.wav")),
            other => panic!("wrong event: {other:?}"),
        }
        let error = map_event(NativeVoiceEvent::VoiceError(VoiceErrorInfo {
            source: VoiceErrorSource::Listen,
            reason: "no-match".to_owned(),
            detail: "ignored detail".to_owned(),
        }))
        .unwrap();
        match error {
            BridgeVoiceEvent::VoiceError { source, reason } => {
                assert_eq!(source, "listen");
                assert_eq!(reason, "no-match");
            }
            other => panic!("wrong event: {other:?}"),
        }
        let end = map_event(NativeVoiceEvent::SpeakEnd(SpeechEnd {
            ok: false,
            reason: "speech-failed".to_owned(),
            info: SpeechInfo {
                voice: "edge:zh-CN-XiaoxiaoNeural".to_owned(),
                engine: SpeechEngine::Edge,
                fallback: true,
                fallback_reason: "synthesis-failed".to_owned(),
            },
        }))
        .unwrap();
        match end {
            BridgeVoiceEvent::SpeakEnd(info) => {
                assert_eq!(info.ok, Some(false));
                assert_eq!(info.engine.as_deref(), Some("edge"));
                assert_eq!(info.fallback, Some(true));
                assert_eq!(info.fallback_reason.as_deref(), Some("synthesis-failed"));
                assert_eq!(info.reason.as_deref(), Some("speech-failed"));
            }
            other => panic!("wrong event: {other:?}"),
        }
    }
}
