//! Optional logon auto-start through Windows Task Scheduler.
//!
//! The task is created for the current user at the highest run level so the
//! full-feature companion can start at logon without a UAC prompt. It is only
//! created after an explicit confirmation from the tray menu and can be removed
//! with the same menu item.

use std::path::Path;
use std::process::{Command, Stdio};

pub const TASK_NAME: &str = "CLT ORBITAL Companion";

pub fn task_command_line(exe: &Path) -> String {
    format!("\"{}\" --tray", exe.display())
}

#[cfg(windows)]
fn schtasks(arguments: &[&str]) -> Result<std::process::Output, String> {
    use std::os::windows::process::CommandExt;
    let mut command = Command::new("schtasks.exe");
    command
        .args(arguments)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    command.output().map_err(|error| format!("could not run schtasks.exe: {error}"))
}

pub fn is_enabled() -> bool {
    #[cfg(windows)]
    {
        schtasks(&["/Query", "/TN", TASK_NAME])
            .map(|output| output.status.success())
            .unwrap_or(false)
    }
    #[cfg(not(windows))]
    {
        false
    }
}

pub fn enable(exe: &Path) -> Result<String, String> {
    #[cfg(windows)]
    {
        if !exe.is_file() {
            return Err(format!("installed executable not found: {}", exe.display()));
        }
        if exe.to_string_lossy().contains('"') {
            return Err("the executable path contains an unsupported quote character".to_owned());
        }
        let task = task_command_line(exe);
        let output = schtasks(&[
            "/Create",
            "/F",
            "/TN",
            TASK_NAME,
            "/SC",
            "ONLOGON",
            "/RL",
            "HIGHEST",
            "/TR",
            &task,
        ])?;
        if output.status.success() {
            Ok(format!(
                "Auto-start enabled: Windows Task Scheduler starts {} at logon with administrator privileges.",
                exe.display()
            ))
        } else {
            let error = String::from_utf8_lossy(&output.stderr).trim().to_owned();
            Err(if error.is_empty() {
                "schtasks.exe could not create the logon task.".to_owned()
            } else {
                error
            })
        }
    }
    #[cfg(not(windows))]
    {
        let _ = exe;
        Err("auto-start is only available on Windows".to_owned())
    }
}

pub fn disable() -> Result<String, String> {
    #[cfg(windows)]
    {
        let output = schtasks(&["/Delete", "/TN", TASK_NAME, "/F"])?;
        if output.status.success() {
            Ok("Auto-start disabled and the CLT ORBITAL logon task was removed.".to_owned())
        } else {
            let error = String::from_utf8_lossy(&output.stderr).trim().to_owned();
            Err(if error.is_empty() {
                "schtasks.exe could not remove the logon task.".to_owned()
            } else {
                error
            })
        }
    }
    #[cfg(not(windows))]
    {
        Err("auto-start is only available on Windows".to_owned())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn task_command_quotes_the_installed_path_and_uses_tray_mode() {
        let line = task_command_line(Path::new("C:\\Users\\test user\\CLT-ORBITAL\\bin\\clt-backend.exe"));
        assert_eq!(
            line,
            "\"C:\\Users\\test user\\CLT-ORBITAL\\bin\\clt-backend.exe\" --tray"
        );
    }
}
