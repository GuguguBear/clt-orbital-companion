//! Microsoft Edge read-aloud (neural TTS) client.
//!
//! The wire protocol and the `Sec-MS-GEC` v2 DRM token are a small port of the
//! `msedge-tts` 0.4.1 crate (MIT OR Apache-2.0). Talking to the service
//! directly keeps the crate's TLS stack on `native-tls` (already used by
//! `reqwest` here) instead of pulling a second TLS provider / C toolchain into
//! the build, and lets us enforce the Node helper's 15 s connect and 45 s
//! synthesis timeouts on the actual socket.

use std::io::ErrorKind;
use std::net::{SocketAddr, TcpStream, ToSocketAddrs};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use native_tls::TlsConnector;
use tungstenite::client::{IntoClientRequest, client_with_config};
use tungstenite::http::HeaderValue;
use tungstenite::http::header;
use tungstenite::{Message, WebSocket};

use crate::assistant::AssistantProsody;

pub(super) const EDGE_AUDIO_FORMAT: &str = "audio-24khz-96kbitrate-mono-mp3";
pub(super) const EDGE_CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
pub(super) const EDGE_SYNTHESIS_TIMEOUT: Duration = Duration::from_secs(45);

const EDGE_HOST: &str = "speech.platform.bing.com";
const EDGE_PORT: u16 = 443;
const EDGE_USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36 Edg/155.0.0.0";
const EDGE_WSS_URL: &str = "wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken=6A5AA1D4EAFF4E9FB37E23D68491D6F4&ConnectionId=";
const EDGE_SEC_MS_GEC_VERSION: &str = "2-155.0.4283.45";
const EDGE_ORIGIN: &str = "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold";
const TRUSTED_CLIENT_TOKEN: &str = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const WINDOWS_EPOCH_SECONDS: u64 = 11_644_473_600;

#[derive(Debug)]
pub(super) enum EdgeSynthError {
    Canceled,
    Timeout,
    Failed(String),
}

impl EdgeSynthError {
    pub(super) fn describe(&self) -> String {
        match self {
            Self::Canceled => "canceled".to_owned(),
            Self::Timeout => "timed out".to_owned(),
            Self::Failed(message) => message.clone(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct EdgeSpeechConfig {
    pub voice_name: String,
    pub audio_format: &'static str,
    pub pitch: i32,
    pub rate: i32,
    pub volume: i32,
}

pub(super) fn edge_speech_config(voice_name: &str, prosody: &AssistantProsody) -> EdgeSpeechConfig {
    EdgeSpeechConfig {
        voice_name: voice_name.to_owned(),
        audio_format: EDGE_AUDIO_FORMAT,
        pitch: prosody.pitch_hz(),
        rate: prosody.rate_percent(),
        volume: prosody.volume_percent(),
    }
}

/// Node's `escapeXml(text)`; the service embeds this inside `<prosody>`.
pub(super) fn escape_xml(text: &str) -> String {
    let mut escaped = String::with_capacity(text.len() + 8);
    for character in text.chars() {
        match character {
            '&' => escaped.push_str("&amp;"),
            '<' => escaped.push_str("&lt;"),
            '>' => escaped.push_str("&gt;"),
            '"' => escaped.push_str("&quot;"),
            '\'' => escaped.push_str("&apos;"),
            other => escaped.push(other),
        }
    }
    escaped
}

fn config_message(config: &EdgeSpeechConfig) -> String {
    // Same bytes as msedge-tts `build_config_message`.
    format!(
        "X-Timestamp:{}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n{{\"context\":{{\"synthesis\":{{\"audio\":{{\"metadataoptions\":{{\"sentenceBoundaryEnabled\":\"false\",\"wordBoundaryEnabled\":\"true\"}},\"outputFormat\":\"{}\"}}}}}}}}",
        chrono::Local::now().to_rfc2822(),
        config.audio_format
    )
}

fn ssml_message(escaped_text: &str, config: &EdgeSpeechConfig) -> String {
    // Same shape as msedge-tts `build_ssml_message`; callers must escape XML
    // first (Node calls `escapeXml` before handing text to msedge-tts).
    let ssml = format!(
        "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'><voice name='{}'><prosody pitch='{:+}Hz' rate='{:+}%' volume='{:+}%'>{}</prosody></voice></speak>",
        config.voice_name, config.pitch, config.rate, config.volume, escaped_text
    );
    format!(
        "X-RequestId:{}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:{}\r\nPath:ssml\r\n\r\n{}",
        uuid::Uuid::new_v4().simple(),
        chrono::Local::now().to_rfc2822(),
        ssml
    )
}

// ---------------------------------------------------------------------------
// Sec-MS-GEC v2 token (ported from msedge-tts 0.4.1 src/tts/drm.rs).
//
// The service's v2 token uses a salted/obfuscated SHA-256 variant plus the
// CS64 digest below, so this intentionally mirrors the reference routine
// instead of using a generic SHA-256 implementation.
// ---------------------------------------------------------------------------

const SHA256_INITIAL: [u32; 8] = [
    0x6A09E667, 0xBB67AE85, 0x3C6EF372, 0xA54FF53A, 0x510E527F, 0x9B05688C, 0x1F83D9AB, 0x5BE0CD19,
];

const SHA256_STATE: [u32; 8] = [
    0xFD9FBEA2, 0x91243CE7, 0xBE499094, 0xCD2E1E0A, 0x6C006F49, 0x04BD35AB, 0xFEB0A7E4, 0x03EFFBD2,
];

const SHA256_SCHEDULE: [u32; 14] = [
    0xEB24BF9E, 0x1558691F, 0xA0C09EE2, 0x0CFA32BA, 0xA622EE8C, 0xD1DD9491, 0xC0DD25A0, 0xF9E70AB6,
    0xF0C31573, 0x7058CE4E, 0x7188E606, 0x00E5AB33, 0xD258B060, 0x72766564,
];

const SHA256_ROUND_CONSTANTS: [u32; 64] = [
    0x428A2F98, 0x71374491, 0xB5C0FBCF, 0xE9B5DBA5, 0x3956C25B, 0x59F111F1, 0x923F82A4, 0xAB1C5ED5,
    0xD807AA98, 0x12835B01, 0x243185BE, 0x550C7DC3, 0x72BE5D74, 0x80DEB1FE, 0x9BDC06A7, 0xC19BF174,
    0xE49B69C1, 0xEFBE4786, 0x0FC19DC6, 0x240CA1CC, 0x2DE92C6F, 0x4A7484AA, 0x5CB0A9DC, 0x76F988DA,
    0x983E5152, 0xA831C66D, 0xB00327C8, 0xBF597FC7, 0xC6E00BF3, 0xD5A79147, 0x06CA6351, 0x14292967,
    0x27B70A85, 0x2E1B2138, 0x4D2C6DFC, 0x53380D13, 0x650A7354, 0x766A0ABB, 0x81C2C92E, 0x92722C85,
    0xA2BFE8A1, 0xA81A664B, 0xC24B8B70, 0xC76C51A3, 0xD192E819, 0xD6990624, 0xF40E3585, 0x106AA070,
    0x19A4C116, 0x1E376C08, 0x2748774C, 0x34B0BCB5, 0x391C0CB3, 0x4ED8AA4A, 0x5B9CCA4F, 0x682E6FF3,
    0x748F82EE, 0x78A5636F, 0x84C87814, 0x8CC70208, 0x90BEFFFA, 0xA4506CEB, 0xBEF9A3F7, 0xC67178F2,
];

const SHA256_ADJUSTMENT: u32 = 0xC9DC06A7;
const SHA256_SIGMA0_ADJUSTMENT: u32 = 0x059C0B80;
const SHA256_SIGMA1_ADJUSTMENT: u32 = 0x000B92C0;

/// `_SHA256_ROUND_CONSTANTS[..14] + (SHA256_ADJUSTMENT,) + [15..]`.
const SHA256_BLOCK_CONSTANTS: [u32; 64] = [
    0x428A2F98, 0x71374491, 0xB5C0FBCF, 0xE9B5DBA5, 0x3956C25B, 0x59F111F1, 0x923F82A4, 0xAB1C5ED5,
    0xD807AA98, 0x12835B01, 0x243185BE, 0x550C7DC3, 0x72BE5D74, 0x80DEB1FE, 0xC9DC06A7, 0xC19BF174,
    0xE49B69C1, 0xEFBE4786, 0x0FC19DC6, 0x240CA1CC, 0x2DE92C6F, 0x4A7484AA, 0x5CB0A9DC, 0x76F988DA,
    0x983E5152, 0xA831C66D, 0xB00327C8, 0xBF597FC7, 0xC6E00BF3, 0xD5A79147, 0x06CA6351, 0x14292967,
    0x27B70A85, 0x2E1B2138, 0x4D2C6DFC, 0x53380D13, 0x650A7354, 0x766A0ABB, 0x81C2C92E, 0x92722C85,
    0xA2BFE8A1, 0xA81A664B, 0xC24B8B70, 0xC76C51A3, 0xD192E819, 0xD6990624, 0xF40E3585, 0x106AA070,
    0x19A4C116, 0x1E376C08, 0x2748774C, 0x34B0BCB5, 0x391C0CB3, 0x4ED8AA4A, 0x5B9CCA4F, 0x682E6FF3,
    0x748F82EE, 0x78A5636F, 0x84C87814, 0x8CC70208, 0x90BEFFFA, 0xA4506CEB, 0xBEF9A3F7, 0xC67178F2,
];

const CS64_COEFFICIENTS: [(u32, u32); 14] = [
    (0xE82E91B1, 0xB32700D0),
    (0x44DE24C6, 0x88DFF51D),
    (0x3BEB65BC, 0x29514038),
    (0xC89C5933, 0xB328CBDF),
    (0x8D1EC211, 0xD405B4D5),
    (0x314EF5D5, 0x26E55F3C),
    (0xE92491B1, 0x607801C6),
    (0xF0A5B9D5, 0x82B2C1FB),
    (0x06064CF3, 0xFA51A3DA),
    (0xDA79FA60, 0x207CC464),
    (0xBED20560, 0x3C3C74F3),
    (0x89F9C9F8, 0xD2D14B61),
    (0x35FA38C6, 0xBB04A2C1),
    (0xCB49E3C6, 0xC5626167),
];
const CS64_FACTOR: u32 = 0x82893933;
const CS64_ADJUSTMENT0: u32 = 0xF2F90B1A;
const CS64_ADJUSTMENT1: u32 = 0x0B1A0000;

fn rol16(value: u32) -> u32 {
    value.rotate_left(16)
}

/// SHA-256 small sigma zero, truncating the combined rotations once.
fn sigma0(value: u32) -> u32 {
    (value >> 7) ^ (value << 25) ^ (value >> 18) ^ (value << 14) ^ (value >> 3)
}

/// SHA-256 small sigma one, truncating the combined rotations once.
fn sigma1(value: u32) -> u32 {
    (value >> 17) ^ (value << 15) ^ (value >> 19) ^ (value << 13) ^ (value >> 10)
}

#[inline]
fn ch(x: u32, y: u32, z: u32) -> u32 {
    z ^ (x & (y ^ z))
}

#[inline]
fn maj(x: u32, y: u32, z: u32) -> u32 {
    (x & y) | (z & (x | y))
}

#[inline]
fn big_sigma_e(x: u32) -> u32 {
    x.rotate_right(6) ^ x.rotate_right(11) ^ x.rotate_right(25)
}

#[inline]
fn big_sigma_a(x: u32) -> u32 {
    x.rotate_right(2) ^ x.rotate_right(13) ^ x.rotate_right(22)
}

fn words_le4_even(data: &[u8]) -> Vec<u32> {
    let mut padded = data.to_vec();
    padded.resize(padded.len().div_ceil(4) * 4, 0);
    let mut words: Vec<u32> = padded
        .as_chunks::<4>()
        .0
        .iter()
        .map(|chunk| u32::from_le_bytes(*chunk))
        .collect();
    if !words.len().is_multiple_of(2) {
        words.push(0);
    }
    words
}

fn sha256_rounds(state: [u32; 8], words: &[u32], first_round: usize) -> [u32; 8] {
    let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = state;
    let constants: &[u32; 64] = if first_round == 14 {
        &SHA256_BLOCK_CONSTANTS
    } else {
        &SHA256_ROUND_CONSTANTS
    };
    let aligned = std::cmp::min(64, first_round.div_ceil(8) * 8);

    let mut index = first_round;
    while index < aligned {
        let t1 = h
            .wrapping_add(big_sigma_e(e))
            .wrapping_add(ch(e, f, g))
            .wrapping_add(constants[index])
            .wrapping_add(words[index]);
        let t2 = big_sigma_a(a).wrapping_add(maj(a, b, c));
        (a, b, c, d, e, f, g, h) = (t1.wrapping_add(t2), a, b, c, d.wrapping_add(t1), e, f, g);
        index += 1;
    }

    // Eight rounds return the working-register names to their original order.
    while index < 64 {
        let mut t1 = h
            .wrapping_add(big_sigma_e(e))
            .wrapping_add(ch(e, f, g))
            .wrapping_add(constants[index])
            .wrapping_add(words[index]);
        d = d.wrapping_add(t1);
        h = t1.wrapping_add(big_sigma_a(a)).wrapping_add(maj(a, b, c));

        t1 = g
            .wrapping_add(big_sigma_e(d))
            .wrapping_add(ch(d, e, f))
            .wrapping_add(constants[index + 1])
            .wrapping_add(words[index + 1]);
        c = c.wrapping_add(t1);
        g = t1.wrapping_add(big_sigma_a(h)).wrapping_add(maj(h, a, b));

        t1 = f
            .wrapping_add(big_sigma_e(c))
            .wrapping_add(ch(c, d, e))
            .wrapping_add(constants[index + 2])
            .wrapping_add(words[index + 2]);
        b = b.wrapping_add(t1);
        f = t1.wrapping_add(big_sigma_a(g)).wrapping_add(maj(g, h, a));

        t1 = e
            .wrapping_add(big_sigma_e(b))
            .wrapping_add(ch(b, c, d))
            .wrapping_add(constants[index + 3])
            .wrapping_add(words[index + 3]);
        a = a.wrapping_add(t1);
        e = t1.wrapping_add(big_sigma_a(f)).wrapping_add(maj(f, g, h));

        t1 = d
            .wrapping_add(big_sigma_e(a))
            .wrapping_add(ch(a, b, c))
            .wrapping_add(constants[index + 4])
            .wrapping_add(words[index + 4]);
        h = h.wrapping_add(t1);
        d = t1.wrapping_add(big_sigma_a(e)).wrapping_add(maj(e, f, g));

        t1 = c
            .wrapping_add(big_sigma_e(h))
            .wrapping_add(ch(h, a, b))
            .wrapping_add(constants[index + 5])
            .wrapping_add(words[index + 5]);
        g = g.wrapping_add(t1);
        c = t1.wrapping_add(big_sigma_a(d)).wrapping_add(maj(d, e, f));

        t1 = b
            .wrapping_add(big_sigma_e(g))
            .wrapping_add(ch(g, h, a))
            .wrapping_add(constants[index + 6])
            .wrapping_add(words[index + 6]);
        f = f.wrapping_add(t1);
        b = t1.wrapping_add(big_sigma_a(c)).wrapping_add(maj(c, d, e));

        t1 = a
            .wrapping_add(big_sigma_e(f))
            .wrapping_add(ch(f, g, h))
            .wrapping_add(constants[index + 7])
            .wrapping_add(words[index + 7]);
        e = e.wrapping_add(t1);
        a = t1.wrapping_add(big_sigma_a(b)).wrapping_add(maj(b, c, d));

        index += 8;
    }

    [a, b, c, d, e, f, g, h]
}

fn expand_sha256_schedule(words: &mut Vec<u32>, first_word: usize) {
    for index in first_word..64 {
        let x = words[index - 2];
        let y = words[index - 15];
        let s1 = sigma1(x);
        let s0 = sigma0(y);
        words.push(
            s1.wrapping_add(words[index - 7])
                .wrapping_add(s0)
                .wrapping_add(words[index - 16]),
        );
    }
}

/// Initial SHA-256 state for token data (the first seven bytes act as salt).
fn sha256_init(data: &[u8]) -> [u32; 8] {
    let mut words = vec![0u32; 16];
    words[14] = (u32::from(data[0]) << 16) | (u32::from(data[1]) << 8) | u32::from(data[2]);
    words[15] = u32::from_be_bytes([data[3], data[4], data[5], data[6]]);

    for index in 16..30 {
        let mut value = SHA256_SCHEDULE[index - 16];
        if index - 2 >= 14 {
            let s = sigma1(words[index - 2]);
            value = value.wrapping_add(if index == 16 {
                s ^ SHA256_SIGMA1_ADJUSTMENT
            } else {
                s
            });
        }
        if index - 7 >= 14 {
            value = value.wrapping_add(words[index - 7]);
        }
        if index - 15 >= 14 {
            let s = sigma0(words[index - 15]);
            value = value.wrapping_add(if index == 29 {
                s ^ SHA256_SIGMA0_ADJUSTMENT
            } else {
                s
            });
        }
        words.push(value);
    }

    words.push(
        sigma1(words[28])
            .wrapping_add(words[23])
            .wrapping_add(sigma0(words[15]))
            .wrapping_add(words[14])
            .wrapping_add(SHA256_ADJUSTMENT)
            .wrapping_sub(SHA256_ROUND_CONSTANTS[14]),
    );

    expand_sha256_schedule(&mut words, 31);
    let working = sha256_rounds(SHA256_STATE, &words, 14);

    let mut state = [0u32; 8];
    for (index, item) in state.iter_mut().enumerate() {
        *item = SHA256_INITIAL[index].wrapping_add(working[index]);
    }
    state
}

/// Salted SHA-256 digest used by the v2 token (not plain SHA-256 of `data`).
fn sha256_digest(data: &[u8]) -> [u8; 32] {
    let length = 57 + data.len();
    let mut padded = data[7..].to_vec();
    padded.push(0x80);
    let zeros = (((55isize - length as isize) % 64 + 64) % 64) as usize;
    padded.extend(std::iter::repeat_n(0u8, zeros));
    padded.extend_from_slice(&((length as u64) * 8).to_be_bytes());

    let mut state = sha256_init(&data[..7]);
    for chunk in padded.as_chunks::<64>().0 {
        let mut words: Vec<u32> = chunk
            .as_chunks::<4>()
            .0
            .iter()
            .map(|chunk| u32::from_be_bytes(*chunk))
            .collect();
        expand_sha256_schedule(&mut words, 16);
        let working = sha256_rounds(state, &words, 0);
        for (index, item) in state.iter_mut().enumerate() {
            *item = item.wrapping_add(working[index]);
        }
    }

    let mut digest = [0u8; 32];
    for (index, word) in state.iter().enumerate() {
        digest[index * 4..index * 4 + 4].copy_from_slice(&word.to_be_bytes());
    }
    digest
}

fn cs64_digest(data: &[u8], digest: &[u8; 32]) -> [u32; 2] {
    let key_a = u32::from_le_bytes([digest[0], digest[1], digest[2], digest[3]]) | 1;
    let key_b = u32::from_le_bytes([digest[4], digest[5], digest[6], digest[7]]) | 1;
    let factors = [
        key_a.wrapping_mul(CS64_FACTOR),
        key_b.wrapping_mul(CS64_FACTOR),
    ];

    let mut terms: Vec<u32> = CS64_COEFFICIENTS
        .iter()
        .enumerate()
        .map(|(index, (coefficient, _))| coefficient.wrapping_mul(factors[index % 2]))
        .collect();
    let mut offsets: Vec<u32> = CS64_COEFFICIENTS
        .iter()
        .map(|(_, offset)| *offset)
        .collect();

    let mut input = Vec::with_capacity(data.len() + 1);
    input.push(0);
    input.extend_from_slice(data);
    for (index, word) in words_le4_even(&input).into_iter().enumerate() {
        let mut term = word.wrapping_mul(if index % 2 == 0 { key_a } else { key_b });
        let mut offset = rol16(word).wrapping_mul(if index % 2 == 0 {
            0xEF0569FB
        } else {
            0xC31713DB
        });
        if index == 0 {
            term = term.wrapping_add(CS64_ADJUSTMENT0.wrapping_mul(factors[0]));
            offset = offset.wrapping_add(CS64_ADJUSTMENT1);
        }
        terms.push(term);
        offsets.push(offset);
    }

    let mut swap_acc = 0u32;
    let mut swap_last = 0u32;
    let mut state = 0u32;
    let mut acc = 0u32;
    let mut index = 0usize;
    while index < terms.len() {
        let x = terms[index];
        let y = terms[index + 1];

        let mut t = rol16(offsets[index].wrapping_add(x));
        let mut q = t.wrapping_mul(0x76F50F34);
        swap_acc = swap_acc.wrapping_add(rol16(q).wrapping_mul(0xC3EFEA97).wrapping_add(q));
        t = rol16(offsets[index + 1].wrapping_add(y));
        q = t.wrapping_mul(0x1881CE3C);
        swap_last = rol16(q).wrapping_mul(0x35BD1EC9).wrapping_add(q);
        swap_acc = swap_acc.wrapping_add(swap_last);

        state = state.wrapping_mul(key_a).wrapping_add(x);
        state = rol16(state).wrapping_mul(0xCF98B111);
        state = rol16(state).wrapping_mul(0x87085B9F);
        state = rol16(state).wrapping_mul(0x12CEB96D);
        state = rol16(state).wrapping_mul(0x257E1D83);
        acc = acc.wrapping_add(state);

        t = state.wrapping_mul(key_b).wrapping_add(y);
        t = rol16(t).wrapping_mul(0xA27416F5);
        t = rol16(t).wrapping_mul(0xD38396FF);
        state = rol16(rol16(t).wrapping_mul(0x7C932B89)).wrapping_mul(0xBFA49F69);
        acc = acc.wrapping_add(state);

        index += 2;
    }
    [swap_last ^ state, swap_acc ^ acc]
}

fn hex_upper(bytes: &[u8]) -> String {
    let mut output = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        output.push_str(&format!("{byte:02X}"));
    }
    output
}

/// `Sec-MS-GEC` v2 for Windows file-time ticks already rounded down to a five
/// minute window: `<16 hex CS64>-<64 hex SHA-256>`.
pub(super) fn sec_ms_gec_v2_for_ticks(ticks: u128) -> String {
    let value = format!("{ticks}{TRUSTED_CLIENT_TOKEN}");
    let data = value.as_bytes();
    let digest = sha256_digest(data);
    let cs64 = cs64_digest(data, &digest);
    let mut cs64_bytes = [0u8; 8];
    cs64_bytes[..4].copy_from_slice(&cs64[0].to_le_bytes());
    cs64_bytes[4..].copy_from_slice(&cs64[1].to_le_bytes());
    format!("{}-{}", hex_upper(&cs64_bytes), hex_upper(&digest))
}

fn current_ticks() -> u128 {
    let duration = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        + Duration::from_secs(WINDOWS_EPOCH_SECONDS);
    let ticks = duration.as_nanos() / 100;
    ticks - ticks % 3_000_000_000
}

fn build_edge_request(
    connection_id: &str,
    token: &str,
) -> Result<tungstenite::http::Request<()>, EdgeSynthError> {
    let url = format!(
        "{EDGE_WSS_URL}{connection_id}&Sec-MS-GEC={token}&Sec-MS-GEC-Version={EDGE_SEC_MS_GEC_VERSION}"
    );
    let mut request = url
        .as_str()
        .into_client_request()
        .map_err(|error| EdgeSynthError::Failed(format!("Edge TTS request: {error}")))?;
    let headers = request.headers_mut();
    headers.insert(header::PRAGMA, HeaderValue::from_static("no-cache"));
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    headers.insert(
        header::USER_AGENT,
        HeaderValue::from_static(EDGE_USER_AGENT),
    );
    headers.insert(header::ORIGIN, HeaderValue::from_static(EDGE_ORIGIN));
    Ok(request)
}

fn connect_tcp(host: &str, port: u16, timeout: Duration) -> Result<TcpStream, EdgeSynthError> {
    let addresses: Vec<SocketAddr> = (host, port)
        .to_socket_addrs()
        .map_err(|error| EdgeSynthError::Failed(format!("Edge TTS DNS: {error}")))?
        .collect();
    if addresses.is_empty() {
        return Err(EdgeSynthError::Failed(
            "Edge TTS DNS returned no address".to_owned(),
        ));
    }
    let deadline = Instant::now() + timeout;
    let mut last_error = None;
    for address in addresses {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            break;
        }
        match TcpStream::connect_timeout(&address, remaining) {
            Ok(stream) => return Ok(stream),
            Err(error) => last_error = Some(error),
        }
    }
    match last_error {
        Some(error) if matches!(error.kind(), ErrorKind::TimedOut | ErrorKind::WouldBlock) => {
            Err(EdgeSynthError::Timeout)
        }
        Some(error) => Err(EdgeSynthError::Failed(format!("Edge TTS connect: {error}"))),
        None => Err(EdgeSynthError::Timeout),
    }
}

/// Synthesize `text` with an Edge neural voice and return the MP3 bytes.
///
/// Mirrors the Node helper's settings: plain text is XML-escaped, the persona
/// prosody is applied as integer rate (%) / pitch (Hz) / volume (%), connect +
/// TLS + WebSocket handshake must finish within 15 s, and a synthesis turn
/// within 45 s. `canceled` is polled between network messages.
pub(super) fn synthesize_edge(
    voice_name: &str,
    text: &str,
    prosody: &AssistantProsody,
    canceled: &dyn Fn() -> bool,
) -> Result<Vec<u8>, EdgeSynthError> {
    if canceled() {
        return Err(EdgeSynthError::Canceled);
    }
    let config = edge_speech_config(voice_name, prosody);
    let escaped = escape_xml(text);
    let connection_id = uuid::Uuid::new_v4().simple().to_string();
    let token = sec_ms_gec_v2_for_ticks(current_ticks());
    let request = build_edge_request(&connection_id, &token)?;

    let stream = connect_tcp(EDGE_HOST, EDGE_PORT, EDGE_CONNECT_TIMEOUT)?;
    let _ = stream.set_nodelay(true);
    stream
        .set_read_timeout(Some(EDGE_CONNECT_TIMEOUT))
        .map_err(|error| EdgeSynthError::Failed(format!("Edge TTS socket: {error}")))?;
    stream
        .set_write_timeout(Some(EDGE_CONNECT_TIMEOUT))
        .map_err(|error| EdgeSynthError::Failed(format!("Edge TTS socket: {error}")))?;
    if canceled() {
        return Err(EdgeSynthError::Canceled);
    }

    let connector = TlsConnector::new()
        .map_err(|error| EdgeSynthError::Failed(format!("Edge TTS TLS: {error}")))?;
    let tls = connector
        .connect(EDGE_HOST, stream)
        .map_err(|error| EdgeSynthError::Failed(format!("Edge TTS TLS: {error}")))?;
    let mut socket: WebSocket<_> = match client_with_config(request, tls, None) {
        Ok((socket, _response)) => socket,
        Err(tungstenite::handshake::HandshakeError::Failure(error)) => {
            return Err(EdgeSynthError::Failed(format!(
                "Edge TTS handshake: {error}"
            )));
        }
        Err(tungstenite::handshake::HandshakeError::Interrupted(_)) => {
            return Err(EdgeSynthError::Failed(
                "Edge TTS handshake interrupted".to_owned(),
            ));
        }
    };
    {
        let tcp = socket.get_ref().get_ref();
        tcp.set_read_timeout(Some(EDGE_SYNTHESIS_TIMEOUT))
            .map_err(|error| EdgeSynthError::Failed(format!("Edge TTS socket: {error}")))?;
        tcp.set_write_timeout(Some(EDGE_SYNTHESIS_TIMEOUT))
            .map_err(|error| EdgeSynthError::Failed(format!("Edge TTS socket: {error}")))?;
    }
    if canceled() {
        return Err(EdgeSynthError::Canceled);
    }

    socket
        .send(Message::Text(config_message(&config).into()))
        .map_err(|error| EdgeSynthError::Failed(format!("Edge TTS send: {error}")))?;
    socket
        .send(Message::Text(ssml_message(&escaped, &config).into()))
        .map_err(|error| EdgeSynthError::Failed(format!("Edge TTS send: {error}")))?;

    let deadline = Instant::now() + EDGE_SYNTHESIS_TIMEOUT;
    let mut audio: Vec<u8> = Vec::new();
    let mut turn_start = false;
    let mut response = false;
    let mut turn_end = false;
    while !turn_end {
        if canceled() {
            return Err(EdgeSynthError::Canceled);
        }
        if Instant::now() >= deadline {
            return Err(EdgeSynthError::Timeout);
        }
        let message = match socket.read() {
            Ok(message) => message,
            Err(tungstenite::Error::Io(error))
                if matches!(error.kind(), ErrorKind::TimedOut | ErrorKind::WouldBlock) =>
            {
                return Err(EdgeSynthError::Timeout);
            }
            Err(error) => return Err(EdgeSynthError::Failed(format!("Edge TTS read: {error}"))),
        };
        match message {
            Message::Text(text) => {
                if text.contains("audio.metadata") {
                    // Word-boundary metadata, not audio.
                } else if text.contains("turn.start") {
                    turn_start = true;
                } else if text.contains("response") {
                    response = true;
                } else if text.contains("turn.end") {
                    turn_end = true;
                } else {
                    let preview: String = text.chars().take(160).collect();
                    return Err(EdgeSynthError::Failed(format!(
                        "Edge TTS unexpected message: {preview}"
                    )));
                }
            }
            Message::Binary(bytes) => {
                if turn_start || response {
                    if bytes.len() < 2 {
                        return Err(EdgeSynthError::Failed(
                            "Edge TTS short audio frame".to_owned(),
                        ));
                    }
                    let header_len = u16::from_be_bytes([bytes[0], bytes[1]]) as usize;
                    let start = header_len + 2;
                    if start > bytes.len() {
                        return Err(EdgeSynthError::Failed(
                            "Edge TTS invalid audio header".to_owned(),
                        ));
                    }
                    audio.extend_from_slice(&bytes[start..]);
                }
            }
            Message::Close(_) => {
                turn_end = true;
            }
            Message::Ping(_) | Message::Pong(_) | Message::Frame(_) => {
                let _ = socket.flush();
            }
        }
    }
    if canceled() {
        return Err(EdgeSynthError::Canceled);
    }
    if audio.is_empty() {
        return Err(EdgeSynthError::Failed(
            "Edge TTS returned no audio".to_owned(),
        ));
    }
    Ok(audio)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::assistant::assistant_prosody;

    #[test]
    fn xml_escaping_matches_node_order() {
        assert_eq!(
            escape_xml("a & b < c > d \" e ' f"),
            "a &amp; b &lt; c &gt; d &quot; e &apos; f"
        );
        assert_eq!(escape_xml("&lt;"), "&amp;lt;");
        assert_eq!(escape_xml("你好 <tag>"), "你好 &lt;tag&gt;");
        assert_eq!(escape_xml(""), "");
    }

    #[test]
    fn edge_config_maps_persona_prosody_like_node() {
        let warm = edge_speech_config("zh-CN-XiaoxiaoNeural", &assistant_prosody("warm"));
        assert_eq!(
            warm,
            EdgeSpeechConfig {
                voice_name: "zh-CN-XiaoxiaoNeural".into(),
                audio_format: "audio-24khz-96kbitrate-mono-mp3",
                pitch: -1,
                rate: -3,
                volume: 0,
            }
        );
        let cheerful = edge_speech_config("zh-CN-YunxiNeural", &assistant_prosody("cheerful"));
        assert_eq!((cheerful.rate, cheerful.pitch, cheerful.volume), (5, 4, 0));
        let calm = edge_speech_config("zh-CN-XiaoyiNeural", &assistant_prosody("calm"));
        assert_eq!((calm.rate, calm.pitch, calm.volume), (-7, -2, 0));
        // Node calls assistantProsody with the persona id; unknown ids use warm.
        let unknown = edge_speech_config("windows", &assistant_prosody("bogus"));
        assert_eq!((unknown.rate, unknown.pitch), (-3, -1));
    }

    #[test]
    fn messages_carry_escaped_text_prosody_and_audio_format() {
        let config = edge_speech_config("zh-CN-YunxiNeural", &assistant_prosody("cheerful"));
        let escaped = escape_xml("A < B & \"C\"");
        let ssml = ssml_message(&escaped, &config);
        assert!(ssml.starts_with("X-RequestId:"));
        assert!(ssml.contains("Content-Type:application/ssml+xml\r\n"));
        assert!(ssml.contains("Path:ssml\r\n\r\n"));
        assert!(ssml.contains("xml:lang='en-US'"));
        assert!(ssml.contains("<voice name='zh-CN-YunxiNeural'>"));
        assert!(ssml.contains(
            "<prosody pitch='+4Hz' rate='+5%' volume='+0%'>A &lt; B &amp; &quot;C&quot;</prosody>"
        ));
        assert!(ssml.ends_with("</prosody></voice></speak>"));
        let config_message = config_message(&config);
        assert!(config_message.contains("Path:speech.config\r\n\r\n"));
        assert!(config_message.contains("\"sentenceBoundaryEnabled\":\"false\""));
        assert!(config_message.contains("\"wordBoundaryEnabled\":\"true\""));
        assert!(config_message.contains("\"outputFormat\":\"audio-24khz-96kbitrate-mono-mp3\""));
        assert!(config_message.ends_with("\"}}}}"));
    }

    #[test]
    fn sec_ms_gec_v2_matches_reference_tokens() {
        // Reference values were produced by the original msedge-tts 0.4.1
        // `generate_sec_ms_gec_v2` function for the same tick values.
        assert_eq!(
            sec_ms_gec_v2_for_ticks(0),
            "B3ABEBFC988E6FBE-7A5C7541792FA6FEE795F800033E0D221D8133E3398AA20B5E23DACC14E5D401"
        );
        assert_eq!(
            sec_ms_gec_v2_for_ticks(3_000_000_000),
            "A5299CA136082A7B-8A80A0FED0515E5CCC2439248237A8D2C87BA03A10541E9D5CDA3D78AE64DEC2"
        );
        assert_eq!(
            sec_ms_gec_v2_for_ticks(133_000_000_000_000_000),
            "5BD0947A8162F1B3-DB68788A027F164C2A83875D4847D557278FA576018396943F1D28019433D6E7"
        );
        let token = sec_ms_gec_v2_for_ticks(current_ticks());
        let (cs64, digest) = token.split_once('-').expect("token has two parts");
        assert_eq!(cs64.len(), 16);
        assert_eq!(digest.len(), 64);
        assert!(token.chars().all(|c| c.is_ascii_hexdigit() || c == '-'));
        let ticks = current_ticks();
        assert_eq!(
            ticks % 3_000_000_000,
            0,
            "ticks are rounded to five minutes"
        );
    }

    #[test]
    fn edge_request_carries_protocol_headers_and_token() {
        let request = build_edge_request("abc123", "TOKEN").unwrap();
        let uri = request.uri().to_string();
        assert!(uri.starts_with("wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken="));
        assert!(
            uri.contains("ConnectionId=abc123&Sec-MS-GEC=TOKEN&Sec-MS-GEC-Version=2-155.0.4283.45")
        );
        assert_eq!(request.headers().get(header::PRAGMA).unwrap(), "no-cache");
        assert_eq!(
            request.headers().get(header::CACHE_CONTROL).unwrap(),
            "no-cache"
        );
        assert_eq!(request.headers().get(header::ORIGIN).unwrap(), EDGE_ORIGIN);
        assert_eq!(
            request.headers().get(header::USER_AGENT).unwrap(),
            EDGE_USER_AGENT
        );
        assert!(request.headers().contains_key(header::HOST));
    }

    #[test]
    #[ignore = "live network diagnostics: calls the Microsoft Edge read-aloud service"]
    fn live_edge_synthesis_returns_mp3() {
        let result = synthesize_edge(
            "zh-CN-XiaoxiaoNeural",
            "你好，这是 CLT 云端语音测试。",
            &assistant_prosody("warm"),
            &|| false,
        );
        match result {
            Ok(bytes) => {
                println!("edge mp3 bytes: {}", bytes.len());
                assert!(
                    bytes.len() > 1_000,
                    "expected real MP3 audio, got {} bytes",
                    bytes.len()
                );
                assert!(!bytes.starts_with(b"RIFF"), "Edge returns MP3, not WAV");
                let path = std::env::temp_dir()
                    .join(format!("clt-edge-test-{}.mp3", uuid::Uuid::new_v4()));
                std::fs::write(&path, &bytes).unwrap();
                let decoded = rodio::Decoder::new(std::io::Cursor::new(bytes));
                assert!(
                    decoded.is_ok(),
                    "Edge MP3 must decode through rodio/symphonia"
                );
                let _ = std::fs::remove_file(&path);
            }
            Err(error) => panic!("live Edge synthesis failed: {}", error.describe()),
        }
    }
}
