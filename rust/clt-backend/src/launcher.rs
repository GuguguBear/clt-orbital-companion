//! Native full-feature launcher for CLT // ORBITAL.
//!
//! The tray mode is the Rust replacement for `companion/start-elevated.ps1 -Tray`:
//! it requests elevation through the normal Windows UAC prompt, enforces one
//! tray instance, checks the companion/AI ports, keeps the shared token out of
//! child command arguments, rotates logs, starts the native backend as a child,
//! and exposes a notification-area icon with the same essential actions.

use std::fs::OpenOptions;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::{Duration, Instant};

use anyhow::{Context, Result, bail};
use sysinfo::{Pid, ProcessesToUpdate, System};
use windows::Win32::Foundation::{
    CloseHandle, GetLastError, ERROR_ALREADY_EXISTS, HANDLE, HINSTANCE, HWND, LPARAM, LRESULT, POINT, WPARAM,
};
use windows::Win32::Graphics::Gdi::{GetStockObject, HBRUSH, WHITE_BRUSH};
use windows::Win32::Security::{GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY};
use windows::Win32::System::DataExchange::{CloseClipboard, EmptyClipboard, OpenClipboard, SetClipboardData};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE};
use windows::Win32::System::Ole::CF_UNICODETEXT;
use windows::Win32::System::Threading::{
    CreateMutexW, GetCurrentProcess, OpenMutexW, OpenProcess, OpenProcessToken, TerminateProcess, PROCESS_TERMINATE,
    SYNCHRONIZATION_ACCESS_RIGHTS,
};
use windows::Win32::UI::Shell::{
    ShellExecuteW, Shell_NotifyIconW, NIF_ICON, NIF_INFO, NIF_MESSAGE, NIF_TIP, NIIF_ERROR, NIIF_INFO, NIM_ADD,
    NIM_DELETE, NIM_MODIFY, NOTIFYICONDATAW, NIF_SHOWTIP,
};
use windows::Win32::UI::WindowsAndMessaging::{
    AppendMenuW, CreatePopupMenu, CreateWindowExW, DefWindowProcW, DestroyMenu, DestroyWindow, DispatchMessageW,
    GetCursorPos, GetMessageW, GetWindowLongPtrW, LoadCursorW, LoadIconW, MessageBoxW, PostMessageW, PostQuitMessage,
    RegisterClassExW, RegisterWindowMessageW, SetForegroundWindow, SetTimer, SetWindowLongPtrW, TrackPopupMenu,
    TranslateMessage, GWLP_USERDATA, HICON, IDC_ARROW, IDI_INFORMATION, IDYES, MB_DEFBUTTON2, MB_ICONERROR,
    MB_ICONQUESTION, MB_OK, MB_YESNO, MF_GRAYED, MF_SEPARATOR, MF_STRING, MSG, SW_HIDE,
    SW_SHOWNORMAL, TPM_BOTTOMALIGN, TPM_LEFTALIGN, TPM_NONOTIFY, TPM_RETURNCMD, TPM_RIGHTBUTTON, WM_APP, WM_CLOSE,
    WM_CONTEXTMENU, WM_DESTROY, WM_LBUTTONDBLCLK, WM_NULL, WM_RBUTTONUP, WM_TIMER, WNDCLASSEXW, WS_EX_TOOLWINDOW,
    WS_OVERLAPPED,
};
use windows::core::PCWSTR;

use crate::token;
use crate::win_net;

const MUTEX_NAME: &str = "Local\\CLT-ORBITAL-CompanionTray";
const WINDOW_CLASS: &str = "CltCompanionTrayHost";
const WINDOW_TITLE: &str = "CLT Companion";
const TRAY_UID: u32 = 1;
const TRAY_MESSAGE: u32 = WM_APP + 1;
const TIMER_ID: usize = 1;
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const LOG_RETENTION: usize = 5;

const MENU_OPEN_CONSOLE: u32 = 101;
const MENU_COPY_TOKEN: u32 = 102;
const MENU_OPEN_LOGS: u32 = 103;
const MENU_RESTART: u32 = 104;
const MENU_QUIT: u32 = 105;

static TASKBAR_CREATED: AtomicU32 = AtomicU32::new(0);

fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

fn write_wide(buffer: &mut [u16], value: &str) {
    buffer.fill(0);
    for (slot, unit) in buffer.iter_mut().zip(value.encode_utf16()) {
        *slot = unit;
    }
    if let Some(last) = buffer.last_mut() {
        *last = 0;
    }
}

fn message_box(text: &str, title: &str, style: windows::Win32::UI::WindowsAndMessaging::MESSAGEBOX_STYLE) -> bool {
    let text = wide(text);
    let title = wide(title);
    unsafe {
        MessageBoxW(
            None,
            PCWSTR(text.as_ptr()),
            PCWSTR(title.as_ptr()),
            style,
        )
        .0
            == IDYES.0
    }
}

fn show_error(text: &str) {
    let _ = message_box(text, WINDOW_TITLE, MB_OK | MB_ICONERROR | windows::Win32::UI::WindowsAndMessaging::MB_SETFOREGROUND);
}

fn is_elevated() -> bool {
    unsafe {
        let mut process_token = HANDLE::default();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut process_token).is_err() {
            return false;
        }
        let mut elevation = TOKEN_ELEVATION::default();
        let mut returned = 0u32;
        let result = GetTokenInformation(
            process_token,
            TokenElevation,
            Some(&mut elevation as *mut _ as *mut core::ffi::c_void),
            std::mem::size_of::<TOKEN_ELEVATION>() as u32,
            &mut returned,
        );
        let _ = CloseHandle(process_token);
        result.is_ok() && elevation.TokenIsElevated != 0
    }
}

fn tray_already_running() -> bool {
    let name = wide(&mutex_name());
    unsafe {
        match OpenMutexW(SYNCHRONIZATION_ACCESS_RIGHTS(0x0010_0000), false, PCWSTR(name.as_ptr())) {
            Ok(handle) => {
                let _ = CloseHandle(handle);
                true
            }
            Err(_) => false,
        }
    }
}

fn shell_open(target: &str, parameters: Option<&str>, directory: Option<&Path>, elevate: bool) -> bool {
    let verb = wide(if elevate { "runas" } else { "open" });
    let file = wide(target);
    let parameters = parameters.map(wide);
    let directory = directory.map(|path| wide(&path.to_string_lossy()));
    let result = unsafe {
        ShellExecuteW(
            None,
            PCWSTR(verb.as_ptr()),
            PCWSTR(file.as_ptr()),
            parameters.as_deref().map(|value| PCWSTR(value.as_ptr())).unwrap_or(PCWSTR::null()),
            directory.as_deref().map(|value| PCWSTR(value.as_ptr())).unwrap_or(PCWSTR::null()),
            if elevate { SW_HIDE } else { SW_SHOWNORMAL },
        )
    };
    result.0 as isize > 32
}

fn companion_port() -> u16 {
    std::env::var("CLT_COMPANION_PORT")
        .ok()
        .and_then(|value| value.trim().parse::<u16>().ok())
        .filter(|value| (1024..=65535).contains(value))
        .unwrap_or(17890)
}

fn ai_port_for(port: u16) -> u16 {
    std::env::var("CLT_AI_PORT")
        .ok()
        .and_then(|value| value.trim().parse::<u16>().ok())
        .filter(|value| (1024..=65535).contains(value))
        .unwrap_or_else(|| if port < 65535 { port + 1 } else { 17891 })
}

fn port_bindable(port: u16) -> bool {
    std::net::TcpListener::bind(("127.0.0.1", port)).is_ok()
}

fn cli_has_flag(command_line: &str, flag: &str) -> bool {
    command_line
        .split(|character: char| character.is_whitespace() || character == '"' || character == '\'')
        .any(|part| part.eq_ignore_ascii_case(flag))
}

fn is_clt_process(role: &str, image: &str, command_line: &str) -> bool {
    let name = image.rsplit(['\\', '/']).next().unwrap_or(image).to_ascii_lowercase();
    let command = command_line.to_ascii_lowercase();
    let server = command.contains("companion\\server.mjs") || command.contains("companion/server.mjs");
    let standalone = command.contains("ai\\standalone.mjs") || command.contains("ai/standalone.mjs");
    if name == "node.exe" || name == "node" {
        return if role == "ai" {
            standalone || (server && cli_has_flag(&command, "--ai-bridge"))
        } else {
            server
        };
    }
    if name == "clt-backend.exe" {
        return cli_has_flag(&command, "--ai-bridge") || (role != "ai" && cli_has_flag(&command, "--port"));
    }
    false
}

fn process_identity(pid: u32) -> Option<(String, String)> {
    let mut system = System::new().ok()?;
    system.refresh_processes(ProcessesToUpdate::All, true);
    let process = system.process(Pid::from_u32(pid))?;
    let image = process
        .exe()
        .and_then(|path| path.file_name())
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| process.name().to_string_lossy().into_owned());
    let command = process
        .cmd()
        .iter()
        .map(|part| part.to_string_lossy().into_owned())
        .collect::<Vec<_>>()
        .join(" ");
    Some((image, command))
}

fn terminate_verified(pid: u32) -> std::result::Result<(), String> {
    unsafe {
        let handle = OpenProcess(PROCESS_TERMINATE, false, pid)
            .map_err(|error| format!("OpenProcess({pid}) failed: {error}"))?;
        let result = TerminateProcess(handle, 1);
        let _ = CloseHandle(handle);
        result.map_err(|error| format!("TerminateProcess({pid}) failed: {error}"))
    }
}

/// Inspect the owner of a TCP loopback port. Only verified CLT processes may
/// ever be offered for termination. Returns Ok(()) when the port is free or the
/// user confirmed stopping a verified old CLT process.
fn clear_clt_port(port: u16, role: &str) -> Result<()> {
    let pids = win_net::listening_pids(port);
    if pids.is_empty() {
        if !port_bindable(port) {
            bail!(
                "{} port {port} is already in use by another program. Close it or choose another loopback port and try again.",
                if role == "ai" { "AI" } else { "Companion" }
            );
        }
        return Ok(());
    }
    for pid in pids {
        let Some((image, command)) = process_identity(pid) else {
            bail!(
                "Port {port} is already in use by PID {pid}, which could not be inspected. Close that program or choose another loopback port and try again."
            );
        };
        if !is_clt_process(role, &image, &command) {
            bail!(
                "{} port {port} is already in use by PID {pid} ({image}). Close that program or choose another loopback port and try again.",
                if role == "ai" { "AI" } else { "Companion" }
            );
        }
        let prompt = if role == "ai" {
            format!("An older CLT AI Bridge is already running (PID {pid}) on port {port}. Stop it and continue with the new version?")
        } else {
            format!("An older CLT companion is already running (PID {pid}) on port {port}. Stop it and start the full-feature companion?")
        };
        if !message_box(&prompt, WINDOW_TITLE, MB_YESNO | MB_ICONQUESTION | MB_DEFBUTTON2) {
            bail!("Cancelled. The previous CLT process was left running.");
        }
        terminate_verified(pid).map_err(anyhow::Error::msg)?;
        std::thread::sleep(Duration::from_millis(900));
    }
    if !port_bindable(port) {
        bail!("Port {port} is still in use after stopping the old CLT process. Try again after it exits.");
    }
    Ok(())
}

fn find_project_root() -> Result<PathBuf> {
    let mut candidates = Vec::new();
    if let Ok(current) = std::env::current_dir() {
        candidates.push(current);
    }
    if let Ok(executable) = std::env::current_exe() {
        if let Some(parent) = executable.parent() {
            let mut cursor = Some(parent);
            for _ in 0..5 {
                let Some(directory) = cursor else { break };
                candidates.push(directory.to_path_buf());
                cursor = directory.parent();
            }
        }
    }
    for candidate in candidates {
        if candidate.join("ai").join("admin.html").is_file() && candidate.join("ai").join("admin.js").is_file() {
            return Ok(candidate);
        }
    }
    bail!("Could not locate ai/admin.html. Keep clt-backend.exe inside the CLT // ORBITAL project folder.")
}

fn rotate_logs(stdout: &Path, stderr: &Path) -> Result<()> {
    for base in [stdout, stderr] {
        for index in (1..LOG_RETENTION).rev() {
            let source = PathBuf::from(format!("{}.{index}", base.display()));
            let target = PathBuf::from(format!("{}.{}", base.display(), index + 1));
            if source.exists() {
                let _ = std::fs::remove_file(&target);
                let _ = std::fs::rename(&source, &target);
            }
        }
        if base.is_file() {
            let keep = std::fs::metadata(base).map(|meta| meta.len() > 0).unwrap_or(false);
            if keep {
                let target = PathBuf::from(format!("{}.1", base.display()));
                let _ = std::fs::remove_file(&target);
                let _ = std::fs::rename(base, &target);
            }
        }
    }
    Ok(())
}

fn log_directory() -> PathBuf {
    if let Some(override_dir) = std::env::var_os("CLT_LOG_DIR") {
        if !override_dir.is_empty() {
            return PathBuf::from(override_dir);
        }
    }
    let local = std::env::var_os("LOCALAPPDATA").map(PathBuf::from).unwrap_or_else(std::env::temp_dir);
    local.join("CLT-ORBITAL").join("logs")
}

struct LauncherState {
    window: HWND,
    icon: HICON,
    instance_mutex: HANDLE,
    executable: PathBuf,
    root: PathBuf,
    token_path: PathBuf,
    token: String,
    port: u16,
    ai_port: u16,
    log_dir: PathBuf,
    stdout_log: PathBuf,
    stderr_log: PathBuf,
    child: Option<Child>,
    was_alive: bool,
    menu_open: bool,
    quitting: bool,
}

impl LauncherState {
    fn new(window: HWND, icon: HICON, instance_mutex: HANDLE) -> Result<Self> {
        let executable = std::env::current_exe().context("determine current executable")?;
        let root = find_project_root()?;
        let token_path = root.join(".clt-process-token");
        let token = token::read_or_create(&token_path)
            .with_context(|| format!("create or read the shared token at {}", token_path.display()))?;
        if token.len() < 32 {
            bail!("The shared token file does not contain a valid token.");
        }
        let port = companion_port();
        let ai_port = ai_port_for(port);
        let log_dir = log_directory();
        std::fs::create_dir_all(&log_dir)
            .with_context(|| format!("create companion log directory {}", log_dir.display()))?;
        Ok(Self {
            window,
            icon,
            instance_mutex,
            executable,
            root,
            token_path,
            token,
            port,
            ai_port,
            stdout_log: log_dir.join("companion.log"),
            stderr_log: log_dir.join("companion.err.log"),
            log_dir,
            child: None,
            was_alive: false,
            menu_open: false,
            quitting: false,
        })
    }

    fn child_alive(&mut self) -> bool {
        let Some(child) = self.child.as_mut() else {
            return false;
        };
        matches!(child.try_wait(), Ok(None))
    }

    fn stop_child(&mut self) {
        let Some(mut child) = self.child.take() else {
            return;
        };
        if matches!(child.try_wait(), Ok(None)) {
            let _ = child.kill();
            let deadline = Instant::now() + Duration::from_secs(5);
            while Instant::now() < deadline {
                if !matches!(child.try_wait(), Ok(None)) {
                    break;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
        }
    }

    fn spawn_child(&mut self) -> Result<()> {
        self.stop_child();
        rotate_logs(&self.stdout_log, &self.stderr_log)?;
        let stdout = OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&self.stdout_log)
            .with_context(|| format!("open {}", self.stdout_log.display()))?;
        let stderr = OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&self.stderr_log)
            .with_context(|| format!("open {}", self.stderr_log.display()))?;
        let mut command = Command::new(&self.executable);
        command
            .current_dir(&self.root)
            .arg("--port")
            .arg(self.port.to_string())
            .arg("--ai-port")
            .arg(self.ai_port.to_string())
            .arg("--token-file")
            .arg(&self.token_path)
            .arg("--ensure-token")
            .arg("--notifications")
            .arg("--local-events")
            .arg("--allow-process-control")
            .arg("--ai-bridge")
            .arg("--assistant")
            .arg("--parent-pid")
            .arg(std::process::id().to_string())
            .stdin(Stdio::null())
            .stdout(Stdio::from(stdout))
            .stderr(Stdio::from(stderr))
            .creation_flags(CREATE_NO_WINDOW);
        if std::env::var("CLT_COMPANION_VERBOSE").ok().as_deref() == Some("1") {
            command.arg("--verbose");
        }
        let child = command.spawn().context("start the native companion child")?;
        self.child = Some(child);
        Ok(())
    }

    fn status_text(&mut self) -> String {
        if self.child_alive() {
            let pid = self.child.as_ref().map(Child::id).unwrap_or_default();
            format!("Companion: running (PID {pid})")
        } else {
            "Companion: stopped".to_owned()
        }
    }

    fn icon_data(&self, flags: windows::Win32::UI::Shell::NOTIFY_ICON_DATA_FLAGS) -> NOTIFYICONDATAW {
        let mut data = NOTIFYICONDATAW {
            cbSize: std::mem::size_of::<NOTIFYICONDATAW>() as u32,
            hWnd: self.window,
            uID: TRAY_UID,
            uFlags: flags,
            uCallbackMessage: TRAY_MESSAGE,
            hIcon: self.icon,
            ..Default::default()
        };
        data.Anonymous.uVersion = 0;
        data
    }

    fn add_icon(&self) -> Result<()> {
        let data = self.icon_data(NIF_MESSAGE | NIF_ICON | NIF_TIP | NIF_SHOWTIP);
        let mut data = data;
        write_wide(&mut data.szTip, "CLT Companion - starting");
        let ok = unsafe { Shell_NotifyIconW(NIM_ADD, &data) }.as_bool();
        if !ok {
            bail!("Windows rejected the notification-area icon.");
        }
        Ok(())
    }

    fn remove_icon(&self) {
        let data = self.icon_data(NIF_TIP);
        unsafe {
            let _ = Shell_NotifyIconW(NIM_DELETE, &data);
        }
    }

    fn set_tip(&self, text: &str) {
        let mut data = self.icon_data(NIF_TIP | NIF_SHOWTIP);
        write_wide(&mut data.szTip, text);
        unsafe {
            let _ = Shell_NotifyIconW(NIM_MODIFY, &data);
        }
    }

    fn balloon(&self, message: &str, error: bool) {
        let mut data = self.icon_data(NIF_INFO);
        write_wide(&mut data.szInfo, message);
        write_wide(&mut data.szInfoTitle, WINDOW_TITLE);
        data.dwInfoFlags = if error {
            NIIF_ERROR
        } else {
            NIIF_INFO
        };
        data.Anonymous.uTimeout = 4500;
        unsafe {
            let _ = Shell_NotifyIconW(NIM_MODIFY, &data);
        }
    }

    fn update_status(&mut self) {
        let alive = self.child_alive();
        if alive {
            if let Some(pid) = self.child.as_ref().map(Child::id) {
                self.set_tip(&format!("CLT Companion - running (PID {pid})"));
            }
            self.was_alive = true;
        } else {
            self.set_tip("CLT Companion - stopped");
            if self.was_alive && !self.quitting {
                self.balloon("Companion stopped. Use Restart Companion from the tray menu.", true);
            }
            self.was_alive = false;
        }
    }

    fn open_console(&self) {
        let url = format!("http://127.0.0.1:{}/", self.ai_port);
        if !shell_open(&url, None, None, false) {
            self.balloon("Could not open the default browser.", true);
        }
    }

    fn copy_token(&self) {
        let result = unsafe {
            OpenClipboard(Some(self.window)).and_then(|_| {
                EmptyClipboard()?;
                let units: Vec<u16> = self.token.encode_utf16().chain(std::iter::once(0)).collect();
                let handle = GlobalAlloc(GMEM_MOVEABLE, units.len() * 2)?;
                let pointer = GlobalLock(handle) as *mut u16;
                if pointer.is_null() {
                    return Err(windows::core::Error::from_thread());
                }
                std::ptr::copy_nonoverlapping(units.as_ptr(), pointer, units.len());
                let _ = GlobalUnlock(handle);
                SetClipboardData(CF_UNICODETEXT.0 as u32, Some(HANDLE(handle.0)))?;
                CloseClipboard()
            })
        };
        if result.is_ok() {
            self.balloon("Shared token copied to the clipboard.", false);
        } else {
            self.balloon(
                "Could not copy the token. Read it from .clt-process-token in the project folder.",
                true,
            );
        }
    }

    fn open_logs(&self) {
        if !shell_open(&self.log_dir.to_string_lossy(), None, None, false) {
            self.balloon(&format!("Could not open logs: {}", self.log_dir.display()), true);
        }
    }

    fn restart(&mut self) {
        self.stop_child();
        std::thread::sleep(Duration::from_millis(600));
        match self.spawn_child() {
            Ok(()) => {
                self.was_alive = true;
                self.update_status();
            }
            Err(error) => {
                self.was_alive = false;
                self.update_status();
                self.balloon(
                    &format!("Could not restart the companion. Check Open Logs Folder for details. ({error})"),
                    true,
                );
            }
        }
    }

    fn quit(&mut self) {
        self.quitting = true;
        self.remove_icon();
        unsafe {
            let _ = DestroyWindow(self.window);
        }
    }

    fn show_menu(&mut self) {
        let status = self.status_text();
        let alive = self.child_alive();
        let menu = match unsafe { CreatePopupMenu() } {
            Ok(menu) => menu,
            Err(_) => return,
        };
        let status_w = wide(&status);
        unsafe {
            let _ = AppendMenuW(menu, MF_GRAYED, 0, PCWSTR(status_w.as_ptr()));
            let _ = AppendMenuW(menu, MF_SEPARATOR, 0, PCWSTR::null());
        }
        for (id, label, enabled) in [
            (MENU_OPEN_CONSOLE, "Open AI Console", alive),
            (MENU_COPY_TOKEN, "Copy Shared Token", true),
            (MENU_OPEN_LOGS, "Open Logs Folder", true),
        ] {
            let label = wide(label);
            let flags = if enabled { MF_STRING } else { MF_STRING | MF_GRAYED };
            unsafe {
                let _ = AppendMenuW(menu, flags, id as usize, PCWSTR(label.as_ptr()));
            }
        }
        unsafe {
            let _ = AppendMenuW(menu, MF_SEPARATOR, 0, PCWSTR::null());
        }
        for (id, label) in [
            (MENU_RESTART, "Restart Companion"),
            (MENU_QUIT, "Quit CLT Companion"),
        ] {
            let label = wide(label);
            unsafe {
                let _ = AppendMenuW(menu, MF_STRING, id as usize, PCWSTR(label.as_ptr()));
            }
        }
        let mut point = POINT::default();
        let _ = unsafe { GetCursorPos(&mut point) };
        self.menu_open = true;
        unsafe {
            let _ = windows::Win32::UI::WindowsAndMessaging::KillTimer(Some(self.window), TIMER_ID);
        }
        unsafe {
            let _ = SetForegroundWindow(self.window);
            let selected = TrackPopupMenu(
                menu,
                TPM_RIGHTBUTTON | TPM_RETURNCMD | TPM_NONOTIFY | TPM_LEFTALIGN | TPM_BOTTOMALIGN,
                point.x,
                point.y,
                Some(0),
                self.window,
                None,
            )
            .0 as u32;
            let _ = DestroyMenu(menu);
            let _ = SetTimer(Some(self.window), TIMER_ID, 2000, None);
            self.menu_open = false;
            let _ = PostMessageW(Some(self.window), WM_NULL, WPARAM(0), LPARAM(0));
            match selected {
                MENU_OPEN_CONSOLE => self.open_console(),
                MENU_COPY_TOKEN => self.copy_token(),
                MENU_OPEN_LOGS => self.open_logs(),
                MENU_RESTART => self.restart(),
                MENU_QUIT => self.quit(),
                _ => {}
            }
        }
    }
}

extern "system" fn tray_window_proc(window: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    unsafe {
        match message {
            WM_TIMER if wparam.0 == TIMER_ID => {
                if let Some(state) = state_from_window(window) {
                    if !state.menu_open {
                        state.update_status();
                    }
                }
                LRESULT(0)
            }
            WM_CLOSE => {
                if let Some(state) = state_from_window(window) {
                    state.quitting = true;
                    state.remove_icon();
                }
                let _ = DestroyWindow(window);
                LRESULT(0)
            }
            WM_DESTROY => {
                if let Some(state) = state_from_window(window) {
                    state.quitting = true;
                }
                PostQuitMessage(0);
                LRESULT(0)
            }
            TRAY_MESSAGE => {
                let event = (lparam.0 as u32) & 0xFFFF;
                if let Some(state) = state_from_window(window) {
                    if state.menu_open {
                        return LRESULT(0);
                    }
                    if event == WM_RBUTTONUP || event == WM_CONTEXTMENU {
                        state.show_menu();
                    } else if event == WM_LBUTTONDBLCLK {
                        state.open_console();
                    }
                }
                LRESULT(0)
            }
            _ if message == TASKBAR_CREATED.load(Ordering::Relaxed) && message != 0 => {
                if let Some(state) = state_from_window(window) {
                    let _ = state.add_icon();
                    state.update_status();
                }
                LRESULT(0)
            }
            _ => DefWindowProcW(window, message, wparam, lparam),
        }
    }
}

unsafe fn state_from_window(window: HWND) -> Option<&'static mut LauncherState> {
    let pointer = unsafe { GetWindowLongPtrW(window, GWLP_USERDATA) } as *mut LauncherState;
    unsafe { pointer.as_mut() }
}

fn create_host_window() -> Result<(HWND, HICON)> {
    let instance: HINSTANCE = unsafe { GetModuleHandleW(None) }.context("GetModuleHandleW failed")?.into();
    let class_name = wide(WINDOW_CLASS);
    let title = wide(WINDOW_TITLE);
    let icon = unsafe { LoadIconW(None, IDI_INFORMATION) }.context("LoadIconW failed")?;
    let cursor = unsafe { LoadCursorW(None, IDC_ARROW) }.context("LoadCursorW failed")?;
    let class = WNDCLASSEXW {
        cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
        style: windows::Win32::UI::WindowsAndMessaging::WNDCLASS_STYLES(0),
        lpfnWndProc: Some(tray_window_proc),
        hInstance: instance,
        hIcon: icon,
        hCursor: cursor,
        hbrBackground: HBRUSH(unsafe { GetStockObject(WHITE_BRUSH) }.0),
        lpszClassName: PCWSTR(class_name.as_ptr()),
        ..Default::default()
    };
    unsafe {
        let atom = RegisterClassExW(&class);
        if atom == 0 {
            let error = GetLastError();
            if error.0 != 1410 {
                bail!("RegisterClassExW failed with error {}", error.0);
            }
        }
    }
    let window = unsafe {
        CreateWindowExW(
            WS_EX_TOOLWINDOW,
            PCWSTR(class_name.as_ptr()),
            PCWSTR(title.as_ptr()),
            WS_OVERLAPPED,
            0,
            0,
            0,
            0,
            None,
            None,
            Some(instance),
            None,
        )
    }
    .context("CreateWindowExW for the tray host failed")?;
    Ok((window, icon))
}

fn create_tray_mutex() -> Result<Option<HANDLE>> {
    let name = wide(&mutex_name());
    let handle = unsafe { CreateMutexW(None, true, PCWSTR(name.as_ptr())) }
        .context("Could not create the tray single-instance mutex")?;
    let error = unsafe { GetLastError() };
    if error == ERROR_ALREADY_EXISTS {
        unsafe {
            let _ = CloseHandle(handle);
        }
        return Ok(None);
    }
    Ok(Some(handle))
}

fn mutex_name() -> String {
    // Debug-only isolation for automated launcher tests running alongside the
    // user's existing companion tray. Release builds always use the production
    // single-instance name.
    if cfg!(debug_assertions) {
        if let Some(test_name) = std::env::var_os("CLT_LAUNCHER_TEST_MUTEX") {
            let text = test_name.to_string_lossy();
            if text.starts_with("Local\\") && text.len() <= 120 {
                return text.into_owned();
            }
        }
    }
    MUTEX_NAME.to_owned()
}

/// Entry point for the `--tray` launcher. It returns after either handing off
/// to the elevated copy or after the tray loop exits.
pub fn run_tray() -> Result<()> {
    if tray_already_running() {
        return Ok(());
    }
    // Debug-build-only test hook for exercising the tray/child lifecycle in
    // automation without an interactive UAC prompt. Release builds always
    // require elevation for the full-feature launcher.
    let skip_elevation = cfg!(debug_assertions) && std::env::var_os("CLT_LAUNCHER_SKIP_ELEVATION").is_some();
    if !skip_elevation && !is_elevated() {
        let executable = std::env::current_exe().context("determine current executable")?;
        let root = find_project_root()?;
        if !shell_open(&executable.to_string_lossy(), Some("--tray"), Some(&root), true) {
            show_error("Administrator approval was cancelled or could not be requested. CLT Companion was not started.");
            bail!("UAC elevation was cancelled");
        }
        return Ok(());
    }
    let Some(instance_mutex) = create_tray_mutex()? else {
        return Ok(());
    };
    let port = companion_port();
    let ai_port = ai_port_for(port);
    if let Err(error) = (|| -> Result<()> {
        clear_clt_port(port, "companion")?;
        if ai_port != port {
            clear_clt_port(ai_port, "ai")?;
        } else {
            bail!("CLT_AI_PORT must differ from CLT_COMPANION_PORT ({port}).");
        }
        Ok(())
    })() {
        show_error(&error.to_string());
        unsafe {
            let _ = CloseHandle(instance_mutex);
        }
        return Err(error);
    }
    if ai_port == port {
        bail!("CLT_AI_PORT must differ from CLT_COMPANION_PORT ({port}).");
    }
    TASKBAR_CREATED.store(
        unsafe { RegisterWindowMessageW(PCWSTR(wide("TaskbarCreated").as_ptr())) },
        Ordering::Relaxed,
    );
    let (window, icon) = match create_host_window() {
        Ok(value) => value,
        Err(error) => {
            show_error(&format!("Could not create the tray host window: {error}"));
            unsafe {
                let _ = CloseHandle(instance_mutex);
            }
            return Err(error);
        }
    };
    let state = match LauncherState::new(window, icon, instance_mutex) {
        Ok(state) => state,
        Err(error) => {
            show_error(&format!("Could not initialize the full-feature companion: {error}"));
            unsafe {
                let _ = DestroyWindow(window);
                let _ = CloseHandle(instance_mutex);
            }
            return Err(error);
        }
    };
    let pointer = Box::into_raw(Box::new(state));
    unsafe {
        SetWindowLongPtrW(window, GWLP_USERDATA, pointer as isize);
    }
    let state = unsafe { &mut *pointer };
    if let Err(error) = (|| -> Result<()> {
        state.add_icon()?;
        state.spawn_child()?;
        Ok(())
    })() {
        show_error(&format!("Could not start the full-feature companion: {error}"));
        unsafe {
            state.remove_icon();
            state.quitting = true;
            let _ = DestroyWindow(window);
            let instance = state.instance_mutex;
            drop(Box::from_raw(pointer));
            let _ = CloseHandle(instance);
        }
        return Err(error);
    }
    unsafe {
        SetTimer(Some(window), TIMER_ID, 2000, None);
    }
    state.update_status();
    std::thread::sleep(Duration::from_millis(450));
    state.update_status();
    if state.child_alive() {
        state.balloon(
            "Running in the background. Right-click for the shared token, AI console, logs, restart, or quit.",
            false,
        );
    }
    let mut message = MSG::default();
    unsafe {
        while GetMessageW(&mut message, None, 0, 0).0 > 0 {
            let _ = TranslateMessage(&message);
            DispatchMessageW(&message);
        }
        state.quitting = true;
        state.remove_icon();
        state.stop_child();
        let instance = state.instance_mutex;
        drop(Box::from_raw(pointer));
        let _ = CloseHandle(instance);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_only_verified_clt_processes() {
        assert!(is_clt_process(
            "companion",
            "node.exe",
            "node companion\\server.mjs --notifications --port 17890"
        ));
        assert!(is_clt_process(
            "ai",
            "node.exe",
            "node companion/server.mjs --ai-bridge --token omitted"
        ));
        assert!(is_clt_process(
            "ai",
            "node.exe",
            "node C:/app/ai/standalone.mjs"
        ));
        assert!(is_clt_process(
            "companion",
            "clt-backend.exe",
            "clt-backend.exe --port 17890 --ai-bridge --assistant"
        ));
        assert!(!is_clt_process("companion", "node.exe", "node unrelated-server.mjs"));
        assert!(!is_clt_process("companion", "python.exe", "python server.mjs"));
        assert!(!is_clt_process("ai", "node.exe", "node companion/server.mjs --notifications"));
    }

    #[test]
    fn flag_matching_handles_quotes_and_whitespace() {
        assert!(cli_has_flag("--port 17890 --ai-bridge --assistant", "--ai-bridge"));
        assert!(cli_has_flag("\"--assistant\"", "--assistant"));
        assert!(!cli_has_flag("--notifications", "--ai-bridge"));
    }

    #[test]
    fn wide_strings_are_truncated_and_terminated() {
        let text = wide("abc");
        assert_eq!(text, vec![97, 98, 99, 0]);
        let mut buffer = [1u16; 5];
        write_wide(&mut buffer, "abcdefgh");
        assert_eq!(&buffer[..4], &[97, 98, 99, 100]);
        assert_eq!(buffer[4], 0);
    }

    #[test]
    fn log_rotation_keeps_bounded_history() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(format!("clt-launcher-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let out = root.join("companion.log");
        let err = root.join("companion.err.log");
        for index in 1..=5 {
            std::fs::write(format!("{}.{}", out.display(), index), format!("out-{index}")).unwrap();
        }
        std::fs::write(&out, "out-new").unwrap();
        std::fs::write(&err, "err-new").unwrap();
        rotate_logs(&out, &err).unwrap();
        assert_eq!(std::fs::read_to_string(format!("{}.1", out.display())).unwrap(), "out-new");
        assert_eq!(std::fs::read_to_string(format!("{}.2", out.display())).unwrap(), "out-1");
        assert_eq!(std::fs::read_to_string(format!("{}.5", out.display())).unwrap(), "out-4");
        assert!(!PathBuf::from(format!("{}.6", out.display())).exists());
        assert_eq!(std::fs::read_to_string(format!("{}.1", err.display())).unwrap(), "err-new");
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn port_selection_honors_environment() {
        assert_eq!(ai_port_for(17890), {
            std::env::var("CLT_AI_PORT").ok().and_then(|v| v.parse().ok()).filter(|v| (1024..=65535).contains(v))
                .unwrap_or(17891)
        });
    }
}
