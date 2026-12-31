use serde::Serialize;

use crate::protocol::clean_text;

const PROTECTED_NAMES: [&str; 17] = [
    "system",
    "idle",
    "registry",
    "memory compression",
    "secure system",
    "smss",
    "csrss",
    "wininit",
    "winlogon",
    "services",
    "lsass",
    "lsaiso",
    "lsm",
    "msmpeng",
    "fontdrvhost",
    "clt-backend",
    "clt-companion",
];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KillResult {
    pub request_id: String,
    pub action: &'static str,
    pub ok: bool,
    pub pid: u32,
    pub name: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub reason: String,
}

pub fn normalize_name(name: &str) -> String {
    let lower = name.trim().trim_end_matches('\0').to_ascii_lowercase();
    lower.strip_suffix(".exe").unwrap_or(&lower).to_owned()
}

pub fn valid_request_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && value.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | ':' | '-'))
}

pub fn validate_basic(pid: u32, name: &str, own_pid: u32) -> Result<String, &'static str> {
    if !(4..=2_147_483_647).contains(&pid) {
        return Err("invalid-pid");
    }
    let cleaned = clean_text(name, 80);
    if cleaned.is_empty() {
        return Err("invalid-name");
    }
    let normalized = normalize_name(&cleaned);
    if pid == own_pid || PROTECTED_NAMES.contains(&normalized.as_str()) {
        return Err("protected");
    }
    Ok(cleaned)
}

pub fn dry_run_result(request_id: &str, pid: u32, cleaned_name: &str) -> KillResult {
    KillResult {
        request_id: request_id.to_owned(),
        action: "kill-process",
        ok: true,
        pid,
        name: cleaned_name.to_owned(),
        reason: String::new(),
    }
}

pub fn rejected(request_id: &str, pid: u32, name: &str, reason: &str) -> KillResult {
    KillResult {
        request_id: request_id.to_owned(),
        action: "kill-process",
        ok: false,
        pid,
        name: clean_text(name, 80),
        reason: reason.to_owned(),
    }
}

#[cfg(windows)]
fn process_image_name(pid: u32) -> Result<String, &'static str> {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_FORMAT, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).map_err(|_| {
            if windows::Win32::Foundation::GetLastError().0 == 87 { "not-found" } else { "access-denied" }
        })?;
        let mut buffer = vec![0u16; 32768];
        let mut size = buffer.len() as u32;
        let result = QueryFullProcessImageNameW(handle, PROCESS_NAME_FORMAT(0), windows::core::PWSTR(buffer.as_mut_ptr()), &mut size);
        let _ = CloseHandle(handle);
        result.map_err(|_| "access-denied")?;
        let path = String::from_utf16_lossy(&buffer[..size as usize]);
        Ok(path.rsplit('\\').next().unwrap_or(&path).to_owned())
    }
}

/// Validate and (unless dry-run) terminate a process. This is synchronous and
/// should be called from spawn_blocking by the WebSocket handler.
pub fn kill_process(pid: u32, name: &str, request_id: &str, dry_run: bool, own_pid: u32) -> KillResult {
    let cleaned = match validate_basic(pid, name, own_pid) {
        Ok(value) => value,
        Err(reason) => return rejected(request_id, pid, name, reason),
    };
    #[cfg(windows)]
    unsafe {
        use windows::Win32::Foundation::{CloseHandle, GetLastError};
        use windows::Win32::System::Threading::{OpenProcess, TerminateProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_TERMINATE};
        let image = match process_image_name(pid) {
            Ok(value) => value,
            Err(reason) => return rejected(request_id, pid, &cleaned, reason),
        };
        if normalize_name(&image) != normalize_name(&cleaned) {
            return rejected(request_id, pid, &cleaned, "name-mismatch");
        }
        if dry_run {
            return dry_run_result(request_id, pid, &cleaned);
        }
        let access = PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_TERMINATE;
        let handle = match OpenProcess(access, false, pid) {
            Ok(handle) => handle,
            Err(_) => {
                let code = GetLastError().0;
                return rejected(request_id, pid, &cleaned, if code == 87 { "not-found" } else { "access-denied" });
            }
        };
        let killed = TerminateProcess(handle, 1).is_ok();
        let _ = CloseHandle(handle);
        if killed {
            KillResult { request_id: request_id.to_owned(), action: "kill-process", ok: true, pid, name: cleaned, reason: String::new() }
        } else {
            rejected(request_id, pid, &cleaned, "kill-failed")
        }
    }
    #[cfg(not(windows))]
    {
        let _ = dry_run;
        rejected(request_id, pid, &cleaned, "kill-failed")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn basic_validation_matches_safety_policy() {
        assert_eq!(validate_basic(4, "notepad", 123).unwrap(), "notepad");
        assert_eq!(validate_basic(3, "notepad", 123).unwrap_err(), "invalid-pid");
        assert_eq!(validate_basic(123, "notepad", 123).unwrap_err(), "protected");
        assert_eq!(validate_basic(50, "System", 123).unwrap_err(), "protected");
        assert_eq!(validate_basic(50, "  ", 123).unwrap_err(), "invalid-name");
        assert_eq!(validate_basic(50, "system.exe", 123).unwrap_err(), "protected");
        assert!(valid_request_id("proc-abc_1.2:3"));
        assert!(!valid_request_id("bad id"));
    }
}

