//! Optional AMD Ryzen Master SDK CPU temperature bridge.
//!
//! Mirrors `companion/amd-temp.ps1` without PowerShell: only the CLI installed
//! by AMD/motherboard software at its documented Program Files location is
//! used, its Authenticode signature and AMD signer must validate, the process
//! must be elevated, and each read is bounded to five seconds. A background
//! thread refreshes the value so telemetry is never blocked by the SDK.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use regex::Regex;

#[derive(Clone)]
pub struct AmdTempCache {
    value: Arc<Mutex<Option<f64>>>,
}

impl AmdTempCache {
    pub fn current(&self) -> Option<f64> {
        self.value.lock().ok().and_then(|guard| *guard)
    }
}

/// Start the background sampler when elevated and an AMD-signed CLI exists.
pub fn spawn_sampler() -> Option<AmdTempCache> {
    #[cfg(windows)]
    {
        if !is_elevated() {
            return None;
        }
        let cli = find_cli()?;
        let cache = AmdTempCache {
            value: Arc::new(Mutex::new(None)),
        };
        let shared = Arc::clone(&cache.value);
        std::thread::Builder::new()
            .name("clt-amd-temp".to_owned())
            .spawn(move || loop {
                if let Some(value) = read_temperature(&cli) {
                    if let Ok(mut guard) = shared.lock() {
                        *guard = Some(value);
                    }
                }
                std::thread::sleep(Duration::from_secs(8));
            })
            .ok()?;
        Some(cache)
    }
    #[cfg(not(windows))]
    {
        None
    }
}

pub fn parse_temperature(text: &str) -> Option<f64> {
    static PATTERN: std::sync::LazyLock<Regex> = std::sync::LazyLock::new(|| {
        Regex::new(r"(?i)GetCurrentTemperature[\s.]+(-?\d+(?:\.\d+)?)\s+Celsius").expect("static regex")
    });
    let captures = PATTERN.captures(text)?;
    let value: f64 = captures.get(1)?.as_str().parse().ok()?;
    if !value.is_finite() || !(-20.0..=150.0).contains(&value) {
        return None;
    }
    Some((value * 10.0).round() / 10.0)
}

fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

#[cfg(windows)]
fn is_elevated() -> bool {
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::Security::{GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY};
    use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
    unsafe {
        let mut token = HANDLE::default();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token).is_err() {
            return false;
        }
        let mut elevation = TOKEN_ELEVATION::default();
        let mut returned = 0u32;
        let result = GetTokenInformation(
            token,
            TokenElevation,
            Some(&mut elevation as *mut _ as *mut core::ffi::c_void),
            std::mem::size_of::<TOKEN_ELEVATION>() as u32,
            &mut returned,
        );
        let _ = CloseHandle(token);
        result.is_ok() && elevation.TokenIsElevated != 0
    }
}

#[cfg(windows)]
fn verify_amd_signature(path: &Path) -> bool {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::Security::Cryptography::{
        CertGetNameStringW, CERT_NAME_SIMPLE_DISPLAY_TYPE,
    };
    use windows::Win32::Security::WinTrust::{
        WTHelperGetProvCertFromChain, WTHelperGetProvSignerFromChain, WTHelperProvDataFromStateData,
        WinVerifyTrustEx, WINTRUST_ACTION_GENERIC_VERIFY_V2, WINTRUST_DATA, WINTRUST_FILE_INFO,
        WTD_CACHE_ONLY_URL_RETRIEVAL, WTD_CHOICE_FILE, WTD_REVOCATION_CHECK_NONE, WTD_REVOKE_NONE,
        WTD_STATEACTION_CLOSE, WTD_STATEACTION_VERIFY, WTD_UI_NONE,
    };
    let Some(path_text) = path.to_str() else {
        return false;
    };
    let path_wide = wide(path_text);
    let mut file_info = WINTRUST_FILE_INFO {
        cbStruct: std::mem::size_of::<WINTRUST_FILE_INFO>() as u32,
        pcwszFilePath: PCWSTR(path_wide.as_ptr()),
        ..Default::default()
    };
    let mut data = WINTRUST_DATA {
        cbStruct: std::mem::size_of::<WINTRUST_DATA>() as u32,
        dwUIChoice: WTD_UI_NONE,
        fdwRevocationChecks: WTD_REVOKE_NONE,
        dwUnionChoice: WTD_CHOICE_FILE,
        dwStateAction: WTD_STATEACTION_VERIFY,
        dwProvFlags: WTD_CACHE_ONLY_URL_RETRIEVAL | WTD_REVOCATION_CHECK_NONE,
        ..Default::default()
    };
    data.Anonymous.pFile = &mut file_info;
    let mut action = WINTRUST_ACTION_GENERIC_VERIFY_V2;
    let mut signer_ok = false;
    unsafe {
        let status = WinVerifyTrustEx(HWND::default(), &mut action, &mut data);
        if status == 0 {
            let provider = WTHelperProvDataFromStateData(data.hWVTStateData);
            if !provider.is_null() {
                let signer = WTHelperGetProvSignerFromChain(provider, 0, false, 0);
                if !signer.is_null() {
                    let certificate = WTHelperGetProvCertFromChain(signer, 0);
                    if !certificate.is_null() && !(*certificate).pCert.is_null() {
                        let mut buffer = [0u16; 256];
                        let length = CertGetNameStringW(
                            (*certificate).pCert,
                            CERT_NAME_SIMPLE_DISPLAY_TYPE,
                            0,
                            None,
                            Some(&mut buffer),
                        );
                        if length > 1 {
                            let subject = String::from_utf16_lossy(&buffer[..(length as usize - 1)]);
                            signer_ok = subject.to_ascii_lowercase().contains("advanced micro devices");
                        }
                    }
                }
            }
        }
        data.dwStateAction = WTD_STATEACTION_CLOSE;
        let _ = WinVerifyTrustEx(HWND::default(), &mut action, &mut data);
    }
    signer_ok
}

#[cfg(windows)]
fn find_cli() -> Option<PathBuf> {
    let mut candidates = Vec::new();
    for variable in ["ProgramFiles", "ProgramFiles(x86)"] {
        if let Some(base) = std::env::var_os(variable) {
            if !base.is_empty() {
                candidates.push(
                    PathBuf::from(base)
                        .join("AMD")
                        .join("RyzenMasterSDK")
                        .join("AMDRyzenMasterCLI")
                        .join("bin-prebuilt")
                        .join("AMDRyzenMasterCLI.exe"),
                );
            }
        }
    }
    candidates
        .into_iter()
        .find(|path| path.is_file() && verify_amd_signature(path))
}

#[cfg(windows)]
fn read_temperature(cli: &Path) -> Option<f64> {
    use std::fs::{self, File};
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};
    use std::time::Instant;

    let folder = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join("CLT-ORBITAL")
        .join("amd-temp");
    let _ = fs::create_dir_all(&folder);
    let stem = format!("{}-{}", std::process::id(), uuid::Uuid::new_v4());
    let out_path = folder.join(format!("{stem}.out"));
    let err_path = folder.join(format!("{stem}.err"));
    let result = (|| -> Option<f64> {
        let stdout = File::create(&out_path).ok()?;
        let stderr = File::create(&err_path).ok()?;
        let mut child = Command::new(cli)
            .args(["--api", "GetPMTableData"])
            .stdin(Stdio::null())
            .stdout(Stdio::from(stdout))
            .stderr(Stdio::from(stderr))
            .creation_flags(0x0800_0000)
            .spawn()
            .ok()?;
        let started = Instant::now();
        loop {
            match child.try_wait() {
                Ok(Some(_)) => break,
                Ok(None) if started.elapsed() >= Duration::from_secs(5) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    break;
                }
                Ok(None) => std::thread::sleep(Duration::from_millis(25)),
                Err(_) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return None;
                }
            }
        }
        let text = fs::read_to_string(&out_path).unwrap_or_default();
        let text = if text.trim().is_empty() {
            fs::read_to_string(&err_path).unwrap_or_default()
        } else {
            text
        };
        parse_temperature(&text)
    })();
    let _ = fs::remove_file(&out_path);
    let _ = fs::remove_file(&err_path);
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_amd_cli_output_like_the_previous_helper() {
        assert_eq!(parse_temperature("GetCurrentTemperature 67.5 Celsius"), Some(67.5));
        assert_eq!(parse_temperature("getcurrenttemperature .... -12.34 celsius"), Some(-12.3));
        assert_eq!(parse_temperature("GetCurrentTemperature = 55 Celsius"), None);
        assert_eq!(parse_temperature("no temperature here"), None);
        assert_eq!(parse_temperature("GetCurrentTemperature: 151 Celsius"), None);
        assert_eq!(parse_temperature("GetCurrentTemperature: -21 Celsius"), None);
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "live Windows diagnostic: verifies the optional AMD CLI Authenticode signature"]
    fn probe_amd_cli_signature() {
        match find_cli() {
            Some(path) => println!("AMD CLI signature valid: {}", path.display()),
            None => println!("AMD CLI not installed or not signed by Advanced Micro Devices"),
        }
    }
}
