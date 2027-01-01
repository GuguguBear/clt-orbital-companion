//! Native full-feature launcher for CLT // ORBITAL.
//!
//! The tray mode is the Rust replacement for `companion/start-elevated.ps1 -Tray`:
//! it requests elevation through the normal Windows UAC prompt, enforces one
//! tray instance, checks the companion/AI ports, rotates logs, starts the native
//! backend **in this process** on a service thread, exposes one branded
//! notification-area icon, hides an owned console window, and opens the native
//! Companion Center (service state, single-process explanation, local/privacy
//! boundaries, AI console, token copy, logs, restart and quit).

use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use anyhow::{Context, Result, bail};
use sysinfo::{Pid, ProcessesToUpdate, System};
use tracing_subscriber::EnvFilter;
use windows::Win32::Foundation::{
    CloseHandle, GetLastError, COLORREF, ERROR_ALREADY_EXISTS, HANDLE, HINSTANCE, HWND, LPARAM, LRESULT, POINT, RECT,
    WPARAM,
};
use windows::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_USE_IMMERSIVE_DARK_MODE};
use windows::Win32::Graphics::Gdi::{
    BeginPaint, CreateFontW, CreateSolidBrush, DeleteObject, DrawTextW, EndPaint, FillRect, FrameRect,
    GetMonitorInfoW, GetStockObject, InvalidateRect, MonitorFromWindow, SelectObject, SetBkMode, SetTextColor,
    CLEARTYPE_QUALITY, CLIP_DEFAULT_PRECIS, DEFAULT_CHARSET, DRAW_TEXT_FORMAT, DT_CENTER, DT_END_ELLIPSIS, DT_LEFT,
    DT_NOPREFIX, DT_RIGHT, DT_SINGLELINE, DT_VCENTER, FF_DONTCARE, FW_SEMIBOLD, HBRUSH, HDC, HFONT, HGDIOBJ,
    MONITORINFO, MONITOR_DEFAULTTONEAREST, NULL_BRUSH, OUT_DEFAULT_PRECIS, PAINTSTRUCT, TRANSPARENT, WHITE_BRUSH,
};
use windows::Win32::Security::{GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY};
use windows::Win32::System::DataExchange::{CloseClipboard, EmptyClipboard, OpenClipboard, SetClipboardData};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE};
use windows::Win32::System::Ole::CF_UNICODETEXT;
use windows::Win32::System::Console::{GetConsoleProcessList, GetConsoleWindow};
use windows::Win32::System::Threading::{
    CreateMutexW, GetCurrentProcess, OpenMutexW, OpenProcess, OpenProcessToken, TerminateProcess, PROCESS_TERMINATE,
    SYNCHRONIZATION_ACCESS_RIGHTS,
};
use windows::Win32::UI::Shell::{
    ShellExecuteW, Shell_NotifyIconW, NIF_ICON, NIF_INFO, NIF_MESSAGE, NIF_TIP, NIIF_ERROR, NIIF_INFO, NIM_ADD,
    NIM_DELETE, NIM_MODIFY, NOTIFYICONDATAW,
};
use windows::Win32::UI::Controls::{DRAWITEMSTRUCT, ODS_DISABLED, ODS_SELECTED, ODT_BUTTON};
use windows::Win32::UI::HiDpi::{
    GetDpiForSystem, SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_SYSTEM_AWARE,
};
use windows::Win32::UI::Input::KeyboardAndMouse::EnableWindow;
use windows::Win32::UI::WindowsAndMessaging::{
    AdjustWindowRectEx, AppendMenuW, BN_CLICKED, BS_OWNERDRAW, CreatePopupMenu, CreateWindowExW, DefWindowProcW,
    DestroyIcon, DestroyMenu, DestroyWindow, DispatchMessageW, DrawIconEx, GetClassNameW, GetCursorPos,
    GetForegroundWindow, GetMessageW, GetSystemMetrics, GetWindowLongPtrW, GetWindowRect, GetWindowTextW, HMENU,
    HWND_NOTOPMOST, HWND_TOPMOST, IsWindowVisible, LoadCursorW, LoadImageW, MessageBoxW, PostMessageW, PostQuitMessage,
    RegisterClassExW, RegisterWindowMessageW, SetForegroundWindow, SetTimer, SetWindowLongPtrW, SetWindowPos,
    ShowWindow, SystemParametersInfoW, TrackPopupMenu, TranslateMessage, GWLP_USERDATA, GWL_EXSTYLE, HICON, IDC_ARROW,
    DI_NORMAL, IDYES, IMAGE_ICON, LR_DEFAULTCOLOR, MB_DEFBUTTON2, MB_ICONERROR, MB_ICONQUESTION, MB_OK, MB_YESNO,
    MF_GRAYED, MF_SEPARATOR, MF_STRING, MSG, SPI_GETWORKAREA, SW_HIDE, SW_SHOWNOACTIVATE, SW_SHOWNORMAL, SM_CXSCREEN,
    SM_CXSMICON, SM_CYSCREEN, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, TPM_BOTTOMALIGN,
    TPM_LEFTALIGN, TPM_NONOTIFY, TPM_RETURNCMD, TPM_RIGHTBUTTON, WM_APP, WM_CLOSE, WM_COMMAND, WM_CONTEXTMENU,
    WM_DESTROY, WM_DRAWITEM, WM_ERASEBKGND, WM_EXITSIZEMOVE, WM_LBUTTONDBLCLK, WM_LBUTTONUP, WM_NCHITTEST, WM_NULL,
    WM_PAINT, WM_RBUTTONUP, WM_TIMER, WNDCLASSEXW, WINDOW_EX_STYLE, WINDOW_STYLE, WS_CAPTION, WS_CHILD, WS_EX_APPWINDOW,
    WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_EX_TRANSPARENT, WS_MINIMIZEBOX, WS_OVERLAPPED,
    WS_POPUP, WS_SYSMENU, WS_TABSTOP, WS_VISIBLE, SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS,
};
use windows::core::PCWSTR;

use crate::cli::Cli;
use crate::service::ServiceHandle;
use crate::token;
use crate::ui_prefs::{self, UiPrefs};
use crate::win_net;

const MUTEX_NAME: &str = "Local\\CLT-ORBITAL-CompanionTray";
const WINDOW_CLASS: &str = "CltCompanionTrayHost";
const WINDOW_TITLE: &str = "CLT Companion";
const TRAY_UID: u32 = 1;
const TRAY_MESSAGE: u32 = WM_APP + 1;
const TIMER_ID: usize = 1;
const MINI_TIMER_ID: usize = 2;
const LOG_RETENTION: usize = 5;

const MENU_OPEN_CONSOLE: u32 = 101;
const MENU_COPY_TOKEN: u32 = 102;
const MENU_OPEN_LOGS: u32 = 103;
const MENU_RESTART: u32 = 104;
const MENU_QUIT: u32 = 105;
const MENU_OPEN_CENTER: u32 = 100;
const MENU_MINI_HUD_TOGGLE: u32 = 106;
const MENU_MINI_HUD_CLICK: u32 = 107;
const MENU_MINI_HUD_TOPMOST: u32 = 108;
const MENU_MINI_HUD_FULLSCREEN: u32 = 109;
const MENU_OPEN_ACTIONS: u32 = 110;
const MENU_AUTOSTART: u32 = 111;
const MENU_OPEN_RELEASES: u32 = 112;

const CENTER_WINDOW_CLASS: &str = "CltCompanionCenter";
const CENTER_WINDOW_TITLE: &str = "CLT // ORBITAL — 本地伴侣控制中心";
const CENTER_CLIENT_WIDTH: i32 = 720;
const CENTER_CLIENT_HEIGHT: i32 = 536;
const MINI_WINDOW_CLASS: &str = "CltMiniHud";
const MINI_CLIENT_WIDTH: i32 = 380;
const MINI_CLIENT_HEIGHT: i32 = 92;

const BTN_OPEN_CONSOLE: u32 = 201;
const BTN_COPY_TOKEN: u32 = 202;
const BTN_OPEN_LOGS: u32 = 203;
const BTN_RESTART: u32 = 204;
const BTN_QUIT: u32 = 205;
const BTN_OPEN_ACTIONS: u32 = 206;
const BTN_MINI_HUD: u32 = 207;

// SHIPBOARD palette shared with the web surfaces (see src/shared/shipboard.ts).
const C_BG: u32 = 0x05090f;
const C_PANEL: u32 = 0x08141d;
const C_PANEL_HI: u32 = 0x0d1d28;
const C_BORDER: u32 = 0x1c3943;
const C_BORDER_HI: u32 = 0x2a4a56;
const C_INK: u32 = 0xe8eff4;
const C_MUTED: u32 = 0x9caeb9;
const C_DIM: u32 = 0x667a85;
const C_CYAN: u32 = 0x77d3e1;
const C_IDENTITY_HI: u32 = 0xd65a63;
const C_WARN: u32 = 0xf0bf57;
const C_WARN_DARK: u32 = 0xd9a945;
const C_OK: u32 = 0x6adfa9;
const C_CRITICAL: u32 = 0xff6259;
const C_QUIT_BG: u32 = 0x2a1216;
const C_QUIT_BG_PRESSED: u32 = 0x3a171c;
const C_QUIT_INK: u32 = 0xff9a93;

const TEXT_LEFT: u32 = DT_LEFT.0 | DT_VCENTER.0;
const TEXT_RIGHT: u32 = DT_RIGHT.0 | DT_VCENTER.0;
const TEXT_CENTER: u32 = DT_CENTER.0 | DT_VCENTER.0;

static TASKBAR_CREATED: AtomicU32 = AtomicU32::new(0);

fn load_brand_icon(instance: HINSTANCE, size: i32) -> Result<HICON> {
    unsafe {
        let size = size.max(16);
        let handle = LoadImageW(
            Some(instance),
            PCWSTR(1 as *const u16),
            IMAGE_ICON,
            size,
            size,
            LR_DEFAULTCOLOR,
        )
        .context("load the embedded CLT // ORBITAL icon")?;
        Ok(HICON(handle.0))
    }
}

fn scale_px(value: f32, scale: f32) -> i32 {
    (value * scale).round() as i32
}

fn colorref(hex: u32) -> COLORREF {
    COLORREF(((hex >> 16) & 0xff) | (((hex >> 8) & 0xff) << 8) | ((hex & 0xff) << 16))
}

struct CenterFonts {
    title: HFONT,
    heading: HFONT,
    body: HFONT,
    small: HFONT,
    small_bold: HFONT,
    mono: HFONT,
    mono_bold: HFONT,
    button: HFONT,
}

impl CenterFonts {
    fn create(scale: f32) -> Result<Self> {
        let specs: [(f32, i32, &str); 8] = [
            (30.0, FW_SEMIBOLD.0 as i32, "Bahnschrift"),
            (18.0, FW_SEMIBOLD.0 as i32, "Microsoft YaHei UI"),
            (15.0, 400, "Microsoft YaHei UI"),
            (13.0, 400, "Microsoft YaHei UI"),
            (13.0, FW_SEMIBOLD.0 as i32, "Microsoft YaHei UI"),
            (14.0, 400, "Consolas"),
            (13.0, FW_SEMIBOLD.0 as i32, "Consolas"),
            (15.0, FW_SEMIBOLD.0 as i32, "Microsoft YaHei UI"),
        ];
        let mut created: Vec<HFONT> = Vec::with_capacity(specs.len());
        for (size, weight, face) in specs {
            let name = wide(face);
            let height = -scale_px(size, scale).max(8);
            let font = unsafe {
                CreateFontW(
                    height,
                    0,
                    0,
                    0,
                    weight,
                    0,
                    0,
                    0,
                    DEFAULT_CHARSET,
                    OUT_DEFAULT_PRECIS,
                    CLIP_DEFAULT_PRECIS,
                    CLEARTYPE_QUALITY,
                    FF_DONTCARE.0 as u32,
                    PCWSTR(name.as_ptr()),
                )
            };
            if font.0.is_null() {
                unsafe {
                    for created_font in &created {
                        let _ = DeleteObject(HGDIOBJ(created_font.0));
                    }
                }
                bail!("CreateFontW failed for {face}");
            }
            created.push(font);
        }
        Ok(Self {
            title: created[0],
            heading: created[1],
            body: created[2],
            small: created[3],
            small_bold: created[4],
            mono: created[5],
            mono_bold: created[6],
            button: created[7],
        })
    }

    fn cleanup(&self) {
        for font in [
            self.title,
            self.heading,
            self.body,
            self.small,
            self.small_bold,
            self.mono,
            self.mono_bold,
            self.button,
        ] {
            if !font.0.is_null() {
                unsafe {
                    let _ = DeleteObject(HGDIOBJ(font.0));
                }
            }
        }
    }
}

#[derive(Default)]
struct CenterButtons {
    console: HWND,
    actions: HWND,
    mini_hud: HWND,
}

struct Canvas {
    hdc: HDC,
    scale: f32,
}

impl Canvas {
    fn x(&self, value: f32) -> i32 {
        scale_px(value, self.scale)
    }

    fn rect(&self, x: f32, y: f32, width: f32, height: f32) -> RECT {
        RECT {
            left: self.x(x),
            top: self.x(y),
            right: self.x(x + width),
            bottom: self.x(y + height),
        }
    }

    fn fill(&self, x: f32, y: f32, width: f32, height: f32, color: u32) {
        let rect = self.rect(x, y, width, height);
        unsafe {
            let brush = CreateSolidBrush(colorref(color));
            let _ = FillRect(self.hdc, &rect, brush);
            let _ = DeleteObject(HGDIOBJ(brush.0));
        }
    }

    fn frame(&self, x: f32, y: f32, width: f32, height: f32, color: u32) {
        let rect = self.rect(x, y, width, height);
        unsafe {
            let brush = CreateSolidBrush(colorref(color));
            let _ = FrameRect(self.hdc, &rect, brush);
            let _ = DeleteObject(HGDIOBJ(brush.0));
        }
    }

    fn text(&self, x: f32, y: f32, width: f32, height: f32, value: &str, font: HFONT, color: u32, align: u32) {
        let mut units: Vec<u16> = value.encode_utf16().collect();
        if units.is_empty() {
            return;
        }
        let mut rect = self.rect(x, y, width, height);
        unsafe {
            let previous = SelectObject(self.hdc, HGDIOBJ(font.0));
            SetBkMode(self.hdc, TRANSPARENT);
            SetTextColor(self.hdc, colorref(color));
            let _ = DrawTextW(
                self.hdc,
                &mut units,
                &mut rect,
                DRAW_TEXT_FORMAT(align | DT_NOPREFIX.0 | DT_SINGLELINE.0 | DT_END_ELLIPSIS.0),
            );
            SelectObject(self.hdc, previous);
        }
    }
}

/// Hide the console only when this process owns it. When started from an
/// existing terminal (for example `clt-backend --tray` in cmd.exe), the console
/// is shared with the shell and must stay visible.
fn hide_own_console() {
    unsafe {
        let console = GetConsoleWindow();
        if console.0.is_null() {
            return;
        }
        let mut pids = [0u32; 2];
        let count = GetConsoleProcessList(&mut pids);
        if count <= 1 {
            let _ = ShowWindow(console, SW_HIDE);
        }
    }
}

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

fn is_project_root(candidate: &Path) -> bool {
    candidate.join("ai").join("admin.html").is_file() && candidate.join("ai").join("admin.js").is_file()
}

fn read_project_hint(path: &Path) -> Option<PathBuf> {
    let text = std::fs::read_to_string(path).ok()?;
    let trimmed = text.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(PathBuf::from(trimmed))
    }
}

fn find_project_root() -> Result<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(override_root) = std::env::var_os("CLT_PROJECT_ROOT") {
        if !override_root.is_empty() {
            candidates.push(PathBuf::from(override_root));
        }
    }
    if let Ok(current) = std::env::current_dir() {
        candidates.push(current);
    }
    if let Ok(executable) = std::env::current_exe() {
        if let Some(parent) = executable.parent() {
            candidates.push(parent.to_path_buf());
            if let Some(from_hint) = read_project_hint(&parent.join("project-root.txt")) {
                candidates.push(from_hint);
            }
            let mut cursor = parent.parent();
            for _ in 0..5 {
                let Some(directory) = cursor else { break };
                candidates.push(directory.to_path_buf());
                cursor = directory.parent();
            }
        }
    }
    // The installer stores a global hint for the user-local executable so it
    // can be launched from Explorer/Start Menu without a shell wrapper. It is
    // validated below just like every other candidate.
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        let hint = PathBuf::from(local).join("CLT-ORBITAL").join("project-root.txt");
        if let Some(from_hint) = read_project_hint(&hint) {
            candidates.push(from_hint);
        }
    }
    for candidate in candidates {
        if is_project_root(&candidate) {
            return Ok(candidate);
        }
    }
    bail!(
        "Could not locate ai/admin.html. Start CLT // ORBITAL from its project folder, or run `npm run rust:install` again to refresh project-root.txt."
    )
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

/// In single-process tray mode the service no longer has redirected child
/// stdout/stderr, so tracing writes directly to the rotated companion log.
/// Uncaught panic diagnostics go to the companion error log; the previous
/// panic hook is still invoked afterwards.
fn init_tray_logging(verbose: bool, log_file: &Path, error_file: &Path) -> Result<()> {
    let file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(log_file)
        .with_context(|| format!("open {}", log_file.display()))?;
    let _error_file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(error_file)
        .with_context(|| format!("open {}", error_file.display()))?;
    let filter = if verbose {
        EnvFilter::new("debug")
    } else {
        EnvFilter::new("info")
    };
    tracing_subscriber::fmt()
        .with_env_filter(filter)
        .with_target(false)
        .with_ansi(false)
        .with_writer(Mutex::new(file))
        .init();

    let error_path = error_file.to_path_buf();
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        if let Ok(mut output) = OpenOptions::new().create(true).append(true).open(&error_path) {
            let _ = writeln!(output, "[panic] {info}");
            let _ = output.flush();
        }
        previous(info);
    }));
    Ok(())
}

struct LauncherState {
    window: HWND,
    icon: HICON,
    icon_large: HICON,
    instance: HINSTANCE,
    scale: f32,
    self_ptr: isize,
    panel: HWND,
    buttons: CenterButtons,
    fonts: CenterFonts,
    notice: Option<(String, bool, Instant)>,
    alive: bool,
    service_pid: Option<u32>,
    instance_mutex: HANDLE,
    token: String,
    port: u16,
    ai_port: u16,
    log_dir: PathBuf,
    stdout_log: PathBuf,
    stderr_log: PathBuf,
    service_cli: Cli,
    service: Option<ServiceHandle>,
    was_alive: bool,
    menu_open: bool,
    quitting: bool,
    prefs: UiPrefs,
    prefs_path: PathBuf,
    mini_hud: HWND,
}

impl LauncherState {
    fn new(
        window: HWND,
        icon: HICON,
        icon_large: HICON,
        instance: HINSTANCE,
        scale: f32,
        instance_mutex: HANDLE,
        base_cli: Cli,
    ) -> Result<Self> {
        let root = find_project_root()?;
        let token_path = root.join(".clt-process-token");
        let token = token::read_or_create(&token_path)
            .with_context(|| format!("create or read the shared token at {}", token_path.display()))?;
        if token.len() < 32 {
            bail!("The shared token file does not contain a valid token.");
        }
        let port = companion_port();
        let ai_port = ai_port_for(port);
        let mut service_cli = base_cli;
        service_cli.tray = false;
        service_cli.once = false;
        service_cli.token = token.clone();
        service_cli.token_file = None;
        service_cli.ensure_token = false;
        service_cli.port = port;
        service_cli.ai_port = Some(ai_port);
        service_cli.no_controls = false;
        service_cli.dry_run_controls = false;
        service_cli.allow_process_control = true;
        service_cli.allow_actions = true;
        service_cli.notifications = true;
        service_cli.notifications_test = false;
        service_cli.local_events = true;
        service_cli.local_events_test = false;
        service_cli.ai_bridge = true;
        service_cli.assistant = true;
        service_cli.parent_pid = None;
        service_cli.verbose =
            service_cli.verbose || std::env::var("CLT_COMPANION_VERBOSE").ok().as_deref() == Some("1");
        let log_dir = log_directory();
        std::fs::create_dir_all(&log_dir)
            .with_context(|| format!("create companion log directory {}", log_dir.display()))?;
        let fonts = CenterFonts::create(scale)?;
        let prefs_path = ui_prefs::default_path();
        let prefs = ui_prefs::load(&prefs_path);
        Ok(Self {
            window,
            icon,
            icon_large,
            instance,
            scale,
            self_ptr: 0,
            panel: HWND::default(),
            buttons: CenterButtons::default(),
            fonts,
            notice: None,
            alive: false,
            service_pid: None,
            instance_mutex,
            token,
            port,
            ai_port,
            stdout_log: log_dir.join("companion.log"),
            stderr_log: log_dir.join("companion.err.log"),
            log_dir,
            service_cli,
            service: None,
            was_alive: false,
            menu_open: false,
            quitting: false,
            prefs,
            prefs_path,
            mini_hud: HWND::default(),
        })
    }

    fn service_alive(&self) -> bool {
        self.service
            .as_ref()
            .is_some_and(ServiceHandle::is_alive)
    }

    fn initialize_mini_hud(&mut self) {
        match build_mini_window(self.instance, self.scale, &self.prefs) {
            Ok(window) => {
                unsafe {
                    SetWindowLongPtrW(window, GWLP_USERDATA, self.self_ptr);
                }
                self.mini_hud = window;
                self.apply_mini_hud_style();
                self.update_mini_hud();
            }
            Err(error) => {
                tracing::warn!(%error, "mini HUD window could not be created");
            }
        }
    }

    fn apply_mini_hud_style(&self) {
        if self.mini_hud.0.is_null() {
            return;
        }
        let mut ex = WS_EX_TOOLWINDOW.0 | WS_EX_NOACTIVATE.0;
        if self.prefs.mini_hud_click_through {
            ex |= WS_EX_LAYERED.0 | WS_EX_TRANSPARENT.0;
        }
        if self.prefs.mini_hud_always_on_top {
            ex |= WS_EX_TOPMOST.0;
        }
        unsafe {
            SetWindowLongPtrW(self.mini_hud, GWL_EXSTYLE, ex as isize);
            let after = if self.prefs.mini_hud_always_on_top {
                Some(HWND_TOPMOST)
            } else {
                Some(HWND_NOTOPMOST)
            };
            let _ = SetWindowPos(
                self.mini_hud,
                after,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_FRAMECHANGED,
            );
            let _ = InvalidateRect(Some(self.mini_hud), None, true);
        }
    }

    fn mini_should_hide(&self) -> bool {
        if !self.prefs.mini_hud_hide_fullscreen || self.mini_hud.0.is_null() {
            return false;
        }
        unsafe {
            let foreground = GetForegroundWindow();
            if foreground.0.is_null()
                || foreground == self.mini_hud
                || foreground == self.window
                || foreground == self.panel
            {
                return false;
            }
            let mut class_buffer = [0u16; 128];
            let class_len = GetClassNameW(foreground, &mut class_buffer);
            if class_len > 0 {
                let class = String::from_utf16_lossy(&class_buffer[..class_len as usize]);
                if matches!(
                    class.as_str(),
                    "Progman" | "WorkerW" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd"
                ) {
                    return false;
                }
            }
            let mut rect = RECT::default();
            if GetWindowRect(foreground, &mut rect).is_err() {
                return false;
            }
            let monitor = MonitorFromWindow(foreground, MONITOR_DEFAULTTONEAREST);
            let mut info = MONITORINFO {
                cbSize: std::mem::size_of::<MONITORINFO>() as u32,
                ..Default::default()
            };
            if !GetMonitorInfoW(monitor, &mut info).as_bool() {
                return false;
            }
            rect.left <= info.rcMonitor.left + 2
                && rect.top <= info.rcMonitor.top + 2
                && rect.right >= info.rcMonitor.right - 2
                && rect.bottom >= info.rcMonitor.bottom - 2
        }
    }

    fn update_mini_hud(&self) {
        if self.mini_hud.0.is_null() {
            return;
        }
        let visible = unsafe { IsWindowVisible(self.mini_hud).as_bool() };
        if !self.prefs.mini_hud {
            if visible {
                unsafe {
                    let _ = ShowWindow(self.mini_hud, SW_HIDE);
                }
            }
            return;
        }
        let hide = self.mini_should_hide();
        unsafe {
            if hide && visible {
                let _ = ShowWindow(self.mini_hud, SW_HIDE);
            } else if !hide && !visible {
                let _ = ShowWindow(self.mini_hud, SW_SHOWNOACTIVATE);
            }
        }
        if !hide {
            unsafe {
                let _ = InvalidateRect(Some(self.mini_hud), None, false);
            }
        }
    }

    fn persist_mini_prefs(&mut self, message: &str) {
        match ui_prefs::save(&self.prefs_path, &self.prefs) {
            Ok(()) => self.set_notice(message, false),
            Err(error) => self.set_notice(&format!("Mini HUD 已更新，但无法保存界面设置：{error}"), true),
        }
    }

    fn toggle_mini_hud(&mut self) {
        self.prefs.mini_hud = !self.prefs.mini_hud;
        self.apply_mini_hud_style();
        self.update_mini_hud();
        let message = if self.prefs.mini_hud {
            "Mini HUD 已显示（托盘菜单可调整穿透/置顶/全屏隐藏）"
        } else {
            "Mini HUD 已隐藏"
        };
        self.persist_mini_prefs(message);
    }

    fn toggle_mini_click_through(&mut self) {
        self.prefs.mini_hud_click_through = !self.prefs.mini_hud_click_through;
        self.apply_mini_hud_style();
        let message = if self.prefs.mini_hud_click_through {
            "Mini HUD 鼠标穿透：开"
        } else {
            "Mini HUD 鼠标穿透：关（可按住拖动）"
        };
        self.persist_mini_prefs(message);
    }

    fn toggle_mini_always_on_top(&mut self) {
        self.prefs.mini_hud_always_on_top = !self.prefs.mini_hud_always_on_top;
        self.apply_mini_hud_style();
        let message = if self.prefs.mini_hud_always_on_top {
            "Mini HUD 始终置顶：开"
        } else {
            "Mini HUD 始终置顶：关"
        };
        self.persist_mini_prefs(message);
    }

    fn toggle_mini_hide_fullscreen(&mut self) {
        self.prefs.mini_hud_hide_fullscreen = !self.prefs.mini_hud_hide_fullscreen;
        self.update_mini_hud();
        let message = if self.prefs.mini_hud_hide_fullscreen {
            "Mini HUD 全屏时隐藏：开"
        } else {
            "Mini HUD 全屏时隐藏：关"
        };
        self.persist_mini_prefs(message);
    }

    fn toggle_autostart(&mut self) {
        if cfg!(debug_assertions) {
            self.set_notice("Auto-start is only supported by the installed release build.", true);
            return;
        }
        let enabled = crate::autostart::is_enabled();
        if enabled {
            let prompt = "Disable auto-start?\n\nThis removes the Windows Task Scheduler logon task \"CLT ORBITAL Companion\" for your account. The companion keeps running until you quit it.";
            if !message_box(prompt, WINDOW_TITLE, MB_YESNO | MB_ICONQUESTION | MB_DEFBUTTON2) {
                return;
            }
            match crate::autostart::disable() {
                Ok(message) => {
                    self.set_notice("Auto-start disabled", false);
                    self.balloon(&message, false);
                }
                Err(error) => {
                    self.set_notice("Could not disable auto-start", true);
                    self.balloon(&format!("Could not disable auto-start: {error}"), true);
                }
            }
        } else {
            let exe = match std::env::current_exe() {
                Ok(exe) => exe,
                Err(error) => {
                    self.set_notice("Could not resolve the executable for auto-start", true);
                    self.balloon(&format!("Could not resolve the executable for auto-start: {error}"), true);
                    return;
                }
            };
            let prompt = format!(
                "Enable auto-start at Windows logon?\n\nThis creates a Task Scheduler task named \"CLT ORBITAL Companion\" for your Windows account. It starts:\n{}\n\nwith the highest available privileges, so the full companion can start at logon without a UAC prompt. You can turn it off from this tray menu at any time.",
                exe.display()
            );
            if !message_box(&prompt, WINDOW_TITLE, MB_YESNO | MB_ICONQUESTION | MB_DEFBUTTON2) {
                return;
            }
            match crate::autostart::enable(&exe) {
                Ok(message) => {
                    self.set_notice("Auto-start enabled", false);
                    self.balloon(&message, false);
                }
                Err(error) => {
                    self.set_notice("Could not enable auto-start", true);
                    self.balloon(&format!("Could not enable auto-start: {error}"), true);
                }
            }
        }
    }

    fn open_releases_page(&self) {
        if !shell_open(crate::update::RELEASES_URL, None, None, false) {
            self.balloon("Could not open the releases page.", true);
        }
    }

    fn stop_service(&mut self) -> bool {
        let Some(service) = self.service.as_mut() else {
            return true;
        };
        if !service.stop(Duration::from_secs(5)) {
            return false;
        }
        self.service = None;
        true
    }

    fn start_service(&mut self) -> Result<()> {
        let service = ServiceHandle::start(self.service_cli.clone())?;
        self.service = Some(service);
        Ok(())
    }

    fn status_text(&self) -> String {
        if self.service_alive() {
            format!("Companion: running (PID {}) · single process", std::process::id())
        } else {
            "Companion: stopped".to_owned()
        }
    }

    fn icon_data(&self, flags: windows::Win32::UI::Shell::NOTIFY_ICON_DATA_FLAGS) -> NOTIFYICONDATAW {
        let data = NOTIFYICONDATAW {
            cbSize: std::mem::size_of::<NOTIFYICONDATAW>() as u32,
            hWnd: self.window,
            uID: TRAY_UID,
            uFlags: flags,
            uCallbackMessage: TRAY_MESSAGE,
            hIcon: self.icon,
            ..Default::default()
        };
        data
    }

    fn add_icon(&self) -> Result<()> {
        let mut data = self.icon_data(NIF_MESSAGE | NIF_ICON | NIF_TIP);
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
        let mut data = self.icon_data(NIF_TIP);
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
        let alive = self.service_alive();
        let pid = if alive { Some(std::process::id()) } else { None };
        self.alive = alive;
        self.service_pid = pid;
        if alive {
            if let Some(pid) = pid {
                self.set_tip(&format!(
                    "CLT // ORBITAL Companion - running · single process (PID {pid}) - click to open"
                ));
            }
            self.was_alive = true;
        } else {
            self.set_tip("CLT // ORBITAL Companion - stopped - click to open");
            if self.was_alive && !self.quitting {
                let detail = self.service.as_ref().and_then(ServiceHandle::last_error);
                let message = match detail {
                    Some(detail) => format!("Companion stopped: {detail}"),
                    None => {
                        "Companion stopped. Restart it from the Companion Center or the tray menu.".to_owned()
                    }
                };
                self.balloon(&message, true);
            }
            self.was_alive = false;
        }
        if matches!(&self.notice, Some((_, _, at)) if at.elapsed() >= Duration::from_secs(6)) {
            self.notice = None;
        }
        self.sync_center(alive);
        self.invalidate_center();
    }

    fn sync_center(&self, alive: bool) {
        if !self.panel.0.is_null() && !self.buttons.console.0.is_null() {
            unsafe {
                let _ = EnableWindow(self.buttons.console, alive);
                if !self.buttons.actions.0.is_null() {
                    let _ = EnableWindow(self.buttons.actions, alive);
                }
                if !self.buttons.mini_hud.0.is_null() {
                    let _ = EnableWindow(self.buttons.mini_hud, true);
                }
            }
        }
    }

    fn invalidate_center(&self) {
        if !self.panel.0.is_null() && unsafe { IsWindowVisible(self.panel).as_bool() } {
            unsafe {
                let _ = InvalidateRect(Some(self.panel), None, false);
            }
        }
    }

    fn set_notice(&mut self, message: &str, error: bool) {
        self.notice = Some((message.to_owned(), error, Instant::now()));
        self.invalidate_center();
    }

    fn create_center_buttons(&mut self, panel: HWND) -> Result<()> {
        let console = create_center_button(
            self.instance,
            panel,
            self.scale,
            BTN_OPEN_CONSOLE,
            "打开 AI 控制台",
            32.0,
            392.0,
            216.0,
            42.0,
        )?;
        let _ = create_center_button(
            self.instance,
            panel,
            self.scale,
            BTN_COPY_TOKEN,
            "复制共享令牌",
            260.0,
            392.0,
            168.0,
            42.0,
        )?;
        let _ = create_center_button(
            self.instance,
            panel,
            self.scale,
            BTN_OPEN_LOGS,
            "打开日志",
            440.0,
            392.0,
            152.0,
            42.0,
        )?;
        let _ = create_center_button(
            self.instance,
            panel,
            self.scale,
            BTN_RESTART,
            "重启服务",
            32.0,
            444.0,
            168.0,
            38.0,
        )?;
        let _ = create_center_button(
            self.instance,
            panel,
            self.scale,
            BTN_QUIT,
            "退出伴侣",
            212.0,
            444.0,
            152.0,
            38.0,
        )?;
        let actions = create_center_button(
            self.instance,
            panel,
            self.scale,
            BTN_OPEN_ACTIONS,
            "动作中心",
            376.0,
            444.0,
            152.0,
            38.0,
        )?;
        let mini_hud = create_center_button(
            self.instance,
            panel,
            self.scale,
            BTN_MINI_HUD,
            "迷你 HUD",
            540.0,
            444.0,
            152.0,
            38.0,
        )?;
        self.buttons = CenterButtons {
            console,
            actions,
            mini_hud,
        };
        Ok(())
    }

    fn create_center_window(&mut self) -> Result<HWND> {
        let panel = build_center_window(self.instance, self.icon_large, self.icon, self.scale)?;
        unsafe {
            SetWindowLongPtrW(panel, GWLP_USERDATA, self.self_ptr);
        }
        if let Err(error) = self.create_center_buttons(panel) {
            unsafe {
                let _ = DestroyWindow(panel);
            }
            return Err(error);
        }
        Ok(panel)
    }

    fn show_center(&mut self) {
        if self.panel.0.is_null() {
            match self.create_center_window() {
                Ok(panel) => self.panel = panel,
                Err(error) => {
                    self.balloon(&format!("Could not open the Companion Center: {error}"), true);
                    return;
                }
            }
        }
        self.update_status();
        unsafe {
            let _ = ShowWindow(self.panel, SW_SHOWNORMAL);
            let _ = SetForegroundWindow(self.panel);
        }
        self.invalidate_center();
    }

    fn open_console(&self) {
        let url = format!("http://127.0.0.1:{}/", self.ai_port);
        if !shell_open(&url, None, None, false) {
            self.balloon("Could not open the default browser.", true);
        }
    }

    fn open_actions(&self) {
        let url = format!("http://127.0.0.1:{}/#actions", self.ai_port);
        if !shell_open(&url, None, None, false) {
            self.balloon("Could not open the default browser for the Actions Center.", true);
        }
    }

    fn copy_token(&mut self) {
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
            if self.panel.0.is_null() {
                self.balloon("Shared token copied to the clipboard.", false);
            }
            self.set_notice("共享令牌已复制到剪贴板", false);
        } else {
            if self.panel.0.is_null() {
                self.balloon(
                    "Could not copy the token. Read it from .clt-process-token in the project folder.",
                    true,
                );
            }
            self.set_notice("无法复制共享令牌，请查看日志", true);
        }
    }

    fn open_logs(&self) {
        if !shell_open(&self.log_dir.to_string_lossy(), None, None, false) {
            self.balloon(&format!("Could not open logs: {}", self.log_dir.display()), true);
        }
    }

    fn restart(&mut self) {
        if !self.stop_service() {
            let message = "The local service is still stopping. Try again in a moment.";
            if self.panel.0.is_null() {
                self.balloon(message, true);
            } else {
                self.set_notice("本地服务仍在停止，请稍后重试", true);
            }
            return;
        }
        std::thread::sleep(Duration::from_millis(150));
        match self.start_service() {
            Ok(()) => {
                self.was_alive = true;
                self.update_status();
                self.set_notice("本地服务已重启", false);
            }
            Err(error) => {
                self.was_alive = false;
                self.update_status();
                let message =
                    format!("Could not restart the local service. Check Open Logs Folder for details. ({error})");
                if self.panel.0.is_null() {
                    self.balloon(&message, true);
                } else {
                    self.set_notice("重启失败，请打开日志查看详情", true);
                }
            }
        }
    }

    fn quit(&mut self) {
        self.quitting = true;
        self.remove_icon();
        if !self.mini_hud.0.is_null() {
            unsafe {
                let _ = ShowWindow(self.mini_hud, SW_HIDE);
            }
        }
        if let Some(service) = &self.service {
            service.cancel();
        }
        if !self.panel.0.is_null() {
            unsafe {
                let _ = ShowWindow(self.panel, SW_HIDE);
            }
        }
        unsafe {
            let _ = DestroyWindow(self.window);
        }
    }

    fn show_menu(&mut self) {
        let status = self.status_text();
        let alive = self.service_alive();
        let menu = match unsafe { CreatePopupMenu() } {
            Ok(menu) => menu,
            Err(_) => return,
        };
        let status_w = wide(&status);
        unsafe {
            let _ = AppendMenuW(menu, MF_GRAYED, 0, PCWSTR(status_w.as_ptr()));
            let _ = AppendMenuW(menu, MF_SEPARATOR, 0, PCWSTR::null());
        }
        let center_label = wide("Open Companion Center");
        let actions_label = wide("Open Actions Center");
        unsafe {
            let _ = AppendMenuW(menu, MF_STRING, MENU_OPEN_CENTER as usize, PCWSTR(center_label.as_ptr()));
            let _ = AppendMenuW(menu, MF_STRING, MENU_OPEN_ACTIONS as usize, PCWSTR(actions_label.as_ptr()));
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
        let mini_items = [
            (
                MENU_MINI_HUD_TOGGLE,
                if self.prefs.mini_hud {
                    "Mini HUD: Hide".to_owned()
                } else {
                    "Mini HUD: Show".to_owned()
                },
            ),
            (
                MENU_MINI_HUD_CLICK,
                format!(
                    "Mini HUD click-through: {}",
                    if self.prefs.mini_hud_click_through { "ON" } else { "OFF" }
                ),
            ),
            (
                MENU_MINI_HUD_TOPMOST,
                format!(
                    "Mini HUD always on top: {}",
                    if self.prefs.mini_hud_always_on_top { "ON" } else { "OFF" }
                ),
            ),
            (
                MENU_MINI_HUD_FULLSCREEN,
                format!(
                    "Mini HUD hide on fullscreen: {}",
                    if self.prefs.mini_hud_hide_fullscreen { "ON" } else { "OFF" }
                ),
            ),
        ];
        for (id, label) in mini_items {
            let label = wide(&label);
            unsafe {
                let _ = AppendMenuW(menu, MF_STRING, id as usize, PCWSTR(label.as_ptr()));
            }
        }
        let automation_items = [
            (
                MENU_AUTOSTART,
                format!(
                    "Auto-start at logon: {}",
                    if crate::autostart::is_enabled() { "ON" } else { "OFF" }
                ),
            ),
            (MENU_OPEN_RELEASES, "Open Releases Page".to_owned()),
        ];
        for (id, label) in automation_items {
            let label = wide(&label);
            unsafe {
                let _ = AppendMenuW(menu, MF_STRING, id as usize, PCWSTR(label.as_ptr()));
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
                MENU_OPEN_CENTER => self.show_center(),
                MENU_OPEN_ACTIONS => self.open_actions(),
                MENU_OPEN_CONSOLE => self.open_console(),
                MENU_COPY_TOKEN => self.copy_token(),
                MENU_OPEN_LOGS => self.open_logs(),
                MENU_MINI_HUD_TOGGLE => self.toggle_mini_hud(),
                MENU_MINI_HUD_CLICK => self.toggle_mini_click_through(),
                MENU_MINI_HUD_TOPMOST => self.toggle_mini_always_on_top(),
                MENU_MINI_HUD_FULLSCREEN => self.toggle_mini_hide_fullscreen(),
                MENU_AUTOSTART => self.toggle_autostart(),
                MENU_OPEN_RELEASES => self.open_releases_page(),
                MENU_RESTART => self.restart(),
                MENU_QUIT => self.quit(),
                _ => {}
            }
        }
    }
}

impl Drop for LauncherState {
    fn drop(&mut self) {
        unsafe {
            if !self.mini_hud.0.is_null() {
                let _ = DestroyWindow(self.mini_hud);
                self.mini_hud = HWND::default();
            }
            if !self.panel.0.is_null() {
                let _ = DestroyWindow(self.panel);
                self.panel = HWND::default();
            }
            self.fonts.cleanup();
            if !self.icon_large.0.is_null() {
                let _ = DestroyIcon(self.icon_large);
                self.icon_large = HICON::default();
            }
            if !self.icon.0.is_null() {
                let _ = DestroyIcon(self.icon);
                self.icon = HICON::default();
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
            WM_TIMER if wparam.0 == MINI_TIMER_ID => {
                if let Some(state) = state_from_window(window) {
                    if !state.menu_open {
                        state.update_mini_hud();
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
                    } else if event == WM_LBUTTONUP || event == WM_LBUTTONDBLCLK {
                        state.show_center();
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

fn create_host_window(instance: HINSTANCE, icon: HICON, icon_large: HICON) -> Result<HWND> {
    let class_name = wide(WINDOW_CLASS);
    let title = wide(WINDOW_TITLE);
    let cursor = unsafe { LoadCursorW(None, IDC_ARROW) }.context("LoadCursorW failed")?;
    let class = WNDCLASSEXW {
        cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
        style: windows::Win32::UI::WindowsAndMessaging::WNDCLASS_STYLES(0),
        lpfnWndProc: Some(tray_window_proc),
        hInstance: instance,
        hIcon: icon_large,
        hIconSm: icon,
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
    Ok(window)
}

fn create_center_button(
    instance: HINSTANCE,
    parent: HWND,
    scale: f32,
    id: u32,
    label: &str,
    x: f32,
    y: f32,
    width: f32,
    height: f32,
) -> Result<HWND> {
    let class_name = wide("BUTTON");
    let text = wide(label);
    let style = WINDOW_STYLE(WS_CHILD.0 | WS_VISIBLE.0 | WS_TABSTOP.0 | BS_OWNERDRAW as u32);
    let window = unsafe {
        CreateWindowExW(
            WINDOW_EX_STYLE(0),
            PCWSTR(class_name.as_ptr()),
            PCWSTR(text.as_ptr()),
            style,
            scale_px(x, scale),
            scale_px(y, scale),
            scale_px(width, scale),
            scale_px(height, scale),
            Some(parent),
            Some(HMENU(id as usize as *mut core::ffi::c_void)),
            Some(instance),
            None,
        )
    }
    .with_context(|| format!("create the Companion Center button {label}"))?;
    Ok(window)
}

fn build_center_window(instance: HINSTANCE, icon_large: HICON, icon_small: HICON, scale: f32) -> Result<HWND> {
    let class_name = wide(CENTER_WINDOW_CLASS);
    let title = wide(CENTER_WINDOW_TITLE);
    let cursor = unsafe { LoadCursorW(None, IDC_ARROW) }.context("LoadCursorW failed")?;
    let class = WNDCLASSEXW {
        cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
        style: windows::Win32::UI::WindowsAndMessaging::WNDCLASS_STYLES(0),
        lpfnWndProc: Some(center_window_proc),
        hInstance: instance,
        hIcon: icon_large,
        hIconSm: icon_small,
        hCursor: cursor,
        hbrBackground: HBRUSH(unsafe { GetStockObject(NULL_BRUSH) }.0),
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
    let style = WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX;
    let ex_style = WS_EX_APPWINDOW;
    let mut rect = RECT {
        left: 0,
        top: 0,
        right: scale_px(CENTER_CLIENT_WIDTH as f32, scale),
        bottom: scale_px(CENTER_CLIENT_HEIGHT as f32, scale),
    };
    unsafe { AdjustWindowRectEx(&mut rect, style, false, ex_style) }
        .context("measure the Companion Center window")?;
    let width = rect.right - rect.left;
    let height = rect.bottom - rect.top;
    let window = unsafe {
        CreateWindowExW(
            ex_style,
            PCWSTR(class_name.as_ptr()),
            PCWSTR(title.as_ptr()),
            style,
            0,
            0,
            width,
            height,
            None,
            None,
            Some(instance),
            None,
        )
    }
    .context("CreateWindowExW for the Companion Center failed")?;
    unsafe {
        let screen_width = GetSystemMetrics(SM_CXSCREEN);
        let screen_height = GetSystemMetrics(SM_CYSCREEN);
        let x = (screen_width - width) / 2;
        let y = (screen_height - height) / 2;
        let _ = SetWindowPos(window, None, x, y, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
        let dark: i32 = 1;
        let _ = DwmSetWindowAttribute(
            window,
            DWMWA_USE_IMMERSIVE_DARK_MODE,
            &dark as *const i32 as *const core::ffi::c_void,
            std::mem::size_of::<i32>() as u32,
        );
    }
    Ok(window)
}

fn build_mini_window(instance: HINSTANCE, scale: f32, prefs: &UiPrefs) -> Result<HWND> {
    let class_name = wide(MINI_WINDOW_CLASS);
    let title = wide("CLT // ORBITAL — Mini HUD");
    let cursor = unsafe { LoadCursorW(None, IDC_ARROW) }.context("LoadCursorW failed")?;
    let class = WNDCLASSEXW {
        cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
        style: windows::Win32::UI::WindowsAndMessaging::WNDCLASS_STYLES(0),
        lpfnWndProc: Some(mini_window_proc),
        hInstance: instance,
        hCursor: cursor,
        hbrBackground: HBRUSH(unsafe { GetStockObject(NULL_BRUSH) }.0),
        lpszClassName: PCWSTR(class_name.as_ptr()),
        ..Default::default()
    };
    unsafe {
        let atom = RegisterClassExW(&class);
        if atom == 0 {
            let error = GetLastError();
            if error.0 != 1410 {
                bail!("RegisterClassExW failed for the Mini HUD with error {}", error.0);
            }
        }
    }
    let width = scale_px(MINI_CLIENT_WIDTH as f32, scale);
    let height = scale_px(MINI_CLIENT_HEIGHT as f32, scale);
    let mut work = RECT::default();
    unsafe {
        let _ = SystemParametersInfoW(
            SPI_GETWORKAREA,
            0,
            Some(&mut work as *mut RECT as *mut core::ffi::c_void),
            SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
        );
    }
    if work.right <= work.left || work.bottom <= work.top {
        let screen_width = unsafe { GetSystemMetrics(SM_CXSCREEN) };
        let screen_height = unsafe { GetSystemMetrics(SM_CYSCREEN) };
        work = RECT {
            left: 0,
            top: 0,
            right: screen_width,
            bottom: screen_height,
        };
    }
    let min_x = work.left + 4;
    let min_y = work.top + 4;
    let max_x = (work.right - width - 4).max(min_x);
    let max_y = (work.bottom - height - 4).max(min_y);
    let default_x = (work.right - width - 18).max(min_x);
    let default_y = (work.top + 18).max(min_y);
    let x = prefs.mini_hud_x.unwrap_or(default_x).clamp(min_x, max_x);
    let y = prefs.mini_hud_y.unwrap_or(default_y).clamp(min_y, max_y);
    let mut ex = WS_EX_TOOLWINDOW.0 | WS_EX_NOACTIVATE.0;
    if prefs.mini_hud_click_through {
        ex |= WS_EX_LAYERED.0 | WS_EX_TRANSPARENT.0;
    }
    if prefs.mini_hud_always_on_top {
        ex |= WS_EX_TOPMOST.0;
    }
    let window = unsafe {
        CreateWindowExW(
            WINDOW_EX_STYLE(ex),
            PCWSTR(class_name.as_ptr()),
            PCWSTR(title.as_ptr()),
            WS_POPUP,
            x,
            y,
            width,
            height,
            None,
            None,
            Some(instance),
            None,
        )
    }
    .context("CreateWindowExW for the Mini HUD failed")?;
    Ok(window)
}

extern "system" fn mini_window_proc(window: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    unsafe {
        match message {
            WM_ERASEBKGND => LRESULT(1),
            WM_PAINT => {
                if let Some(state) = state_from_window(window) {
                    paint_mini_hud(state, window);
                    LRESULT(0)
                } else {
                    DefWindowProcW(window, message, wparam, lparam)
                }
            }
            WM_NCHITTEST => LRESULT(2), // HTCAPTION: drag when click-through is off
            WM_EXITSIZEMOVE => {
                if let Some(state) = state_from_window(window) {
                    let mut rect = RECT::default();
                    if GetWindowRect(window, &mut rect).is_ok() {
                        state.prefs.mini_hud_x = Some(rect.left);
                        state.prefs.mini_hud_y = Some(rect.top);
                        if let Err(error) = ui_prefs::save(&state.prefs_path, &state.prefs) {
                            tracing::warn!(%error, "could not persist Mini HUD position");
                        }
                    }
                }
                LRESULT(0)
            }
            _ => DefWindowProcW(window, message, wparam, lparam),
        }
    }
}

fn mini_rate(bytes_per_second: f64) -> String {
    if !bytes_per_second.is_finite() || bytes_per_second < 0.0 {
        return "--".to_owned();
    }
    if bytes_per_second >= 1_000_000.0 {
        format!("{:.1}M/s", bytes_per_second / 1_000_000.0)
    } else if bytes_per_second >= 1_000.0 {
        format!("{:.0}K/s", bytes_per_second / 1_000.0)
    } else {
        format!("{bytes_per_second:.0}B/s")
    }
}

fn paint_mini_hud(state: &LauncherState, window: HWND) {
    unsafe {
        let mut paint = PAINTSTRUCT::default();
        let hdc = BeginPaint(window, &mut paint);
        let canvas = Canvas {
            hdc,
            scale: state.scale,
        };
        let alive = state.service_alive();
        let snapshot = if alive {
            state.service.as_ref().and_then(ServiceHandle::snapshot)
        } else {
            None
        };
        let data = snapshot
            .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
            .map(|value| value.get("data").cloned().unwrap_or(value));
        let metric = |key: &str| -> Option<f64> {
            data.as_ref()
                .and_then(|value| value.get("metrics"))
                .and_then(|metrics| metrics.get(key))
                .and_then(|value| value.as_f64())
                .filter(|value| value.is_finite())
        };
        let cpu = metric("cpuLoad")
            .map(|value| format!("{value:.0}%"))
            .unwrap_or_else(|| "--".to_owned());
        let memory = metric("memUsedPct")
            .map(|value| format!("{value:.0}%"))
            .unwrap_or_else(|| "--".to_owned());
        let gpu = metric("gpuLoad")
            .map(|value| format!("{value:.0}%"))
            .unwrap_or_else(|| "--".to_owned());
        let network = metric("netDownBps").map(mini_rate).unwrap_or_else(|| "--".to_owned());
        let status = if alive && data.is_some() {
            "LIVE"
        } else if alive {
            "WAIT"
        } else {
            "OFFLINE"
        };
        let clock = chrono::Local::now().format("%H:%M:%S").to_string();
        let width = MINI_CLIENT_WIDTH as f32;
        let height = MINI_CLIENT_HEIGHT as f32;
        canvas.fill(0.0, 0.0, width, height, C_BG);
        canvas.fill(0.0, 0.0, width, 2.0, C_CYAN);
        canvas.frame(0.0, 0.0, width, height, C_BORDER_HI);
        canvas.text(
            12.0,
            6.0,
            220.0,
            18.0,
            "CLT // ORBITAL · MINI HUD",
            state.fonts.mono_bold,
            C_CYAN,
            TEXT_LEFT,
        );
        canvas.text(
            232.0,
            6.0,
            136.0,
            18.0,
            &format!("{status} · {clock}"),
            state.fonts.small,
            if alive { C_OK } else { C_WARN },
            TEXT_RIGHT,
        );
        canvas.fill(12.0, 26.0, 356.0, 1.0, C_BORDER);
        let columns = [
            ("CPU", cpu.as_str(), C_INK),
            ("MEM", memory.as_str(), C_INK),
            ("GPU", gpu.as_str(), C_INK),
            ("NET ↓", network.as_str(), C_CYAN),
        ];
        for (index, (label, value, color)) in columns.iter().enumerate() {
            let x = 14.0 + index as f32 * 90.0;
            canvas.text(x, 29.0, 84.0, 15.0, label, state.fonts.small, C_DIM, TEXT_LEFT);
            canvas.text(x, 42.0, 84.0, 26.0, value, state.fonts.heading, *color, TEXT_LEFT);
        }
        canvas.fill(12.0, 72.0, 356.0, 1.0, C_BORDER);
        canvas.text(
            12.0,
            74.0,
            250.0,
            16.0,
            "LOCAL TELEMETRY · 托盘可调整显示",
            state.fonts.small,
            C_DIM,
            TEXT_LEFT,
        );
        canvas.text(262.0, 74.0, 106.0, 16.0, "LOCAL ONLY", state.fonts.mono_bold, C_DIM, TEXT_RIGHT);
        let _ = EndPaint(window, &paint);
    }
}

fn paint_center(state: &LauncherState, window: HWND) {
    unsafe {
        let mut paint = PAINTSTRUCT::default();
        let hdc = BeginPaint(window, &mut paint);
        let canvas = Canvas {
            hdc,
            scale: state.scale,
        };

        canvas.fill(0.0, 0.0, CENTER_CLIENT_WIDTH as f32, CENTER_CLIENT_HEIGHT as f32, C_BG);

        let icon_px = canvas.x(64.0);
        let _ = DrawIconEx(
            hdc,
            canvas.x(32.0),
            canvas.x(24.0),
            state.icon_large,
            icon_px,
            icon_px,
            0,
            None,
            DI_NORMAL,
        );
        canvas.text(112.0, 18.0, 420.0, 40.0, "CLT // ORBITAL", state.fonts.title, C_INK, TEXT_LEFT);
        canvas.text(
            113.0,
            58.0,
            430.0,
            20.0,
            "本地伴侣 · 控制中心   //   LOCAL COMPANION",
            state.fonts.small,
            C_CYAN,
            TEXT_LEFT,
        );
        canvas.text(
            536.0,
            24.0,
            152.0,
            18.0,
            &format!("v{}", env!("CLT_APP_VERSION")),
            state.fonts.mono_bold,
            C_CYAN,
            TEXT_RIGHT,
        );
        canvas.frame(568.0, 50.0, 120.0, 24.0, C_BORDER_HI);
        canvas.fill(580.0, 60.0, 6.0, 6.0, C_OK);
        canvas.text(592.0, 51.0, 88.0, 22.0, "LOCAL ONLY", state.fonts.mono_bold, C_OK, TEXT_LEFT);

        canvas.fill(32.0, 98.0, 656.0, 1.0, C_BORDER);
        canvas.fill(32.0, 98.0, 80.0, 2.0, C_IDENTITY_HI);

        let alive = state.alive;
        canvas.fill(32.0, 112.0, 656.0, 178.0, C_PANEL);
        canvas.frame(32.0, 112.0, 656.0, 178.0, C_BORDER);
        canvas.fill(32.0, 112.0, 3.0, 178.0, if alive { C_CYAN } else { C_WARN });
        canvas.text(
            50.0,
            122.0,
            260.0,
            20.0,
            "SERVICE LINK",
            state.fonts.mono_bold,
            C_CYAN,
            TEXT_LEFT,
        );
        canvas.text(
            486.0,
            122.0,
            174.0,
            18.0,
            if alive { "ONLINE" } else { "OFFLINE" },
            state.fonts.mono_bold,
            if alive { C_OK } else { C_WARN },
            TEXT_RIGHT,
        );
        canvas.fill(666.0, 128.0, 8.0, 8.0, if alive { C_OK } else { C_WARN });

        let (service, service_color) = if let Some(pid) = state.service_pid {
            (format!("运行中 · PID {pid}（同进程）"), C_INK)
        } else {
            ("已停止 · 请点击「重启服务」".to_owned(), C_WARN)
        };
        let rows = [
            ("后台服务", service, service_color, false),
            (
                "本地监听",
                format!(
                    "ws://127.0.0.1:{}   ·   http://127.0.0.1:{}",
                    state.port, state.ai_port
                ),
                C_CYAN,
                true,
            ),
            (
                "共享令牌",
                "••••••••••••   ·   仅保存在本机".to_owned(),
                C_INK,
                false,
            ),
            (
                "权限边界",
                "仅本机回环 · 不向云端上传遥测 · 共享令牌鉴权".to_owned(),
                C_MUTED,
                false,
            ),
        ];
        for (row, (label, value, color, mono)) in rows.into_iter().enumerate() {
            let y = 148.0 + row as f32 * 33.0;
            canvas.text(50.0, y, 100.0, 24.0, label, state.fonts.small_bold, C_MUTED, TEXT_LEFT);
            canvas.text(
                158.0,
                y,
                512.0,
                24.0,
                &value,
                if mono { state.fonts.mono } else { state.fonts.body },
                color,
                TEXT_LEFT,
            );
        }

        canvas.fill(32.0, 304.0, 3.0, 18.0, C_IDENTITY_HI);
        canvas.text(
            46.0,
            301.0,
            600.0,
            24.0,
            "为什么只看到一个进程？",
            state.fonts.heading,
            C_INK,
            TEXT_LEFT,
        );
        canvas.text(
            32.0,
            331.0,
            656.0,
            20.0,
            "托盘、控制中心和本地服务都在同一个 clt-backend.exe 进程中运行（界面线程 + 服务线程）。",
            state.fonts.small,
            C_MUTED,
            TEXT_LEFT,
        );
        canvas.text(
            32.0,
            354.0,
            656.0,
            20.0,
            "后台服务不再另起子进程；关闭窗口不会退出伴侣，请用「退出伴侣」或托盘 Quit CLT Companion 退出。",
            state.fonts.small,
            C_MUTED,
            TEXT_LEFT,
        );

        let active_notice = state
            .notice
            .as_ref()
            .filter(|(_, _, at)| at.elapsed() < Duration::from_secs(6));
        let (footer, footer_color) = match active_notice {
            Some((message, error, _)) => (message.as_str(), if *error { C_WARN } else { C_OK }),
            None => ("关闭窗口后伴侣仍在托盘 · 单击或双击托盘图标即可再次打开", C_DIM),
        };
        canvas.text(32.0, 502.0, 540.0, 18.0, footer, state.fonts.small, footer_color, TEXT_LEFT);
        canvas.text(
            560.0,
            502.0,
            128.0,
            18.0,
            "LOCALHOST ONLY",
            state.fonts.mono_bold,
            C_DIM,
            TEXT_RIGHT,
        );

        let _ = EndPaint(window, &paint);
    }
}

fn draw_center_button(state: &LauncherState, item: &DRAWITEMSTRUCT) {
    if item.CtlType != ODT_BUTTON {
        return;
    }
    let disabled = item.itemState.0 & ODS_DISABLED.0 != 0;
    let pressed = item.itemState.0 & ODS_SELECTED.0 != 0;
    let (fill, border, ink) = match item.CtlID {
        BTN_OPEN_CONSOLE => {
            if disabled {
                (C_PANEL, C_BORDER, C_DIM)
            } else if pressed {
                (C_WARN_DARK, C_WARN, C_BG)
            } else {
                (C_WARN, C_WARN, C_BG)
            }
        }
        BTN_QUIT => {
            if pressed {
                (C_QUIT_BG_PRESSED, C_IDENTITY_HI, C_CRITICAL)
            } else {
                (C_QUIT_BG, C_IDENTITY_HI, C_QUIT_INK)
            }
        }
        _ => {
            if disabled {
                (C_PANEL, C_BORDER, C_DIM)
            } else if pressed {
                (0x122a38, C_CYAN, C_INK)
            } else {
                (C_PANEL_HI, C_BORDER_HI, C_INK)
            }
        }
    };
    unsafe {
        let hdc = item.hDC;
        let mut rect = item.rcItem;
        let fill_brush = CreateSolidBrush(colorref(fill));
        let _ = FillRect(hdc, &rect, fill_brush);
        let _ = DeleteObject(HGDIOBJ(fill_brush.0));
        let border_brush = CreateSolidBrush(colorref(border));
        let _ = FrameRect(hdc, &rect, border_brush);
        let _ = DeleteObject(HGDIOBJ(border_brush.0));
        let mut label = [0u16; 80];
        let length = GetWindowTextW(item.hwndItem, &mut label) as usize;
        if length > 0 {
            let previous = SelectObject(hdc, HGDIOBJ(state.fonts.button.0));
            SetBkMode(hdc, TRANSPARENT);
            SetTextColor(hdc, colorref(ink));
            let _ = DrawTextW(
                hdc,
                &mut label[..length],
                &mut rect,
                DRAW_TEXT_FORMAT(TEXT_CENTER | DT_SINGLELINE.0 | DT_NOPREFIX.0),
            );
            SelectObject(hdc, previous);
        }
    }
}

extern "system" fn center_window_proc(window: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    unsafe {
        match message {
            WM_ERASEBKGND => LRESULT(1),
            WM_CLOSE => {
                let _ = ShowWindow(window, SW_HIDE);
                LRESULT(0)
            }
            WM_PAINT => {
                if let Some(state) = state_from_window(window) {
                    paint_center(state, window);
                    LRESULT(0)
                } else {
                    DefWindowProcW(window, message, wparam, lparam)
                }
            }
            WM_DRAWITEM => {
                let item = lparam.0 as *const DRAWITEMSTRUCT;
                if item.is_null() {
                    return DefWindowProcW(window, message, wparam, lparam);
                }
                if let Some(state) = state_from_window(window) {
                    draw_center_button(state, &*item);
                    LRESULT(1)
                } else {
                    DefWindowProcW(window, message, wparam, lparam)
                }
            }
            WM_COMMAND => {
                let id = (wparam.0 & 0xFFFF) as u32;
                let code = ((wparam.0 >> 16) & 0xFFFF) as u32;
                if code == BN_CLICKED {
                    if let Some(state) = state_from_window(window) {
                        match id {
                            BTN_OPEN_CONSOLE => state.open_console(),
                            BTN_OPEN_ACTIONS => state.open_actions(),
                            BTN_MINI_HUD => state.toggle_mini_hud(),
                            BTN_COPY_TOKEN => state.copy_token(),
                            BTN_OPEN_LOGS => state.open_logs(),
                            BTN_RESTART => state.restart(),
                            BTN_QUIT => state.quit(),
                            _ => {}
                        }
                        return LRESULT(0);
                    }
                }
                DefWindowProcW(window, message, wparam, lparam)
            }
            _ => DefWindowProcW(window, message, wparam, lparam),
        }
    }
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
pub fn run_tray(base_cli: Cli) -> Result<()> {
    unsafe {
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_SYSTEM_AWARE);
    }
    let scale = ((unsafe { GetDpiForSystem() }) as f32 / 96.0).clamp(1.0, 3.0);
    hide_own_console();
    if tray_already_running() {
        return Ok(());
    }
    // Debug-build-only test hook for exercising the tray/service lifecycle in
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
    let instance: HINSTANCE = match unsafe { GetModuleHandleW(None) } {
        Ok(module) => module.into(),
        Err(error) => {
            show_error(&format!("Could not resolve the application module: {error}"));
            unsafe {
                let _ = CloseHandle(instance_mutex);
            }
            return Err(error.into());
        }
    };
    let (window, icon, icon_large) = match (|| -> Result<(HWND, HICON, HICON)> {
        let icon = load_brand_icon(instance, unsafe { GetSystemMetrics(SM_CXSMICON) }.max(16))?;
        let icon_large = match load_brand_icon(instance, scale_px(64.0, scale)) {
            Ok(large) => large,
            Err(error) => {
                unsafe {
                    let _ = DestroyIcon(icon);
                }
                return Err(error);
            }
        };
        let window = match create_host_window(instance, icon, icon_large) {
            Ok(window) => window,
            Err(error) => {
                unsafe {
                    let _ = DestroyIcon(icon_large);
                    let _ = DestroyIcon(icon);
                }
                return Err(error);
            }
        };
        Ok((window, icon, icon_large))
    })() {
        Ok(value) => value,
        Err(error) => {
            show_error(&format!("Could not create the tray host window or load its icon: {error}"));
            unsafe {
                let _ = CloseHandle(instance_mutex);
            }
            return Err(error);
        }
    };
    let state = match LauncherState::new(window, icon, icon_large, instance, scale, instance_mutex, base_cli) {
        Ok(state) => state,
        Err(error) => {
            show_error(&format!("Could not initialize the full-feature companion: {error}"));
            unsafe {
                let _ = DestroyWindow(window);
                let _ = DestroyIcon(icon_large);
                let _ = DestroyIcon(icon);
                let _ = CloseHandle(instance_mutex);
            }
            return Err(error);
        }
    };
    let pointer = Box::into_raw(Box::new(state));
    unsafe {
        SetWindowLongPtrW(window, GWLP_USERDATA, pointer as isize);
        (*pointer).self_ptr = pointer as isize;
    }
    let state = unsafe { &mut *pointer };
    if let Err(error) = (|| -> Result<()> {
        rotate_logs(&state.stdout_log, &state.stderr_log)?;
        init_tray_logging(state.service_cli.verbose, &state.stdout_log, &state.stderr_log)?;
        state.add_icon()?;
        state.start_service()?;
        Ok(())
    })() {
        show_error(&format!("Could not start the full-feature companion: {error}"));
        unsafe {
            state.remove_icon();
            state.quitting = true;
            if let Some(service) = &state.service {
                service.cancel();
            }
            let _ = DestroyWindow(window);
            let instance = state.instance_mutex;
            drop(Box::from_raw(pointer));
            let _ = CloseHandle(instance);
        }
        return Err(error);
    }
    state.initialize_mini_hud();
    unsafe {
        SetTimer(Some(window), TIMER_ID, 2000, None);
        SetTimer(Some(window), MINI_TIMER_ID, 1000, None);
    }
    state.update_status();
    // A freshly launched companion opens its control center so the user can see
    // what is running and close it explicitly. Debug builds keep the window out
    // of automation unless the test hook opts in.
    let show_center = !cfg!(debug_assertions) || std::env::var_os("CLT_LAUNCHER_TEST_SHOW_CENTER").is_some();
    if show_center {
        state.show_center();
    } else if state.service_alive() {
        state.balloon(
            "CLT Companion is running in the tray. Click the icon or right-click and choose Open Companion Center.",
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
        let _ = state.stop_service();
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
    fn project_root_hint_is_trimmed_and_requires_admin_assets() {
        let base = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(format!("clt-hint-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&base).unwrap();
        let hint_path = base.join("project-root.txt");
        std::fs::write(&hint_path, format!("  {}\r\n", base.display())).unwrap();
        assert_eq!(read_project_hint(&hint_path), Some(base.clone()));
        std::fs::write(&hint_path, " \r\n\t").unwrap();
        assert!(read_project_hint(&hint_path).is_none());
        assert!(read_project_hint(&base.join("missing.txt")).is_none());
        assert!(!is_project_root(&base));
        let project = base.join("project");
        std::fs::create_dir_all(project.join("ai")).unwrap();
        std::fs::write(project.join("ai").join("admin.html"), "<html>").unwrap();
        assert!(!is_project_root(&project));
        std::fs::write(project.join("ai").join("admin.js"), "//").unwrap();
        assert!(is_project_root(&project));
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn port_selection_honors_environment() {
        assert_eq!(ai_port_for(17890), {
            std::env::var("CLT_AI_PORT").ok().and_then(|v| v.parse().ok()).filter(|v| (1024..=65535).contains(v))
                .unwrap_or(17891)
        });
    }

    #[test]
    fn companion_center_colors_use_win32_colorref_order() {
        // GDI COLORREF is 0x00BBGGRR while the shared SHIPBOARD palette is
        // authored as 0xRRGGBB.
        assert_eq!(colorref(0x05090f).0, 0x000f0905);
        assert_eq!(colorref(0x77d3e1).0, 0x00e1d377);
        assert_eq!(colorref(0xffffff).0, 0x00ffffff);
        assert_eq!(colorref(0xf0bf57).0, 0x0057bff0);
    }

    #[test]
    fn embedded_icon_contains_required_windows_sizes() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("assets").join("clt-orbital.ico");
        let bytes = std::fs::read(&path).expect("read clt-orbital.ico");
        assert!(bytes.len() > 6, "icon file is too small");
        assert_eq!(u16::from_le_bytes([bytes[0], bytes[1]]), 0, "icon reserved field");
        assert_eq!(u16::from_le_bytes([bytes[2], bytes[3]]), 1, "icon type field");
        let count = u16::from_le_bytes([bytes[4], bytes[5]]) as usize;
        assert!(count >= 7, "icon should carry multiple DPI sizes");
        let mut sizes = Vec::new();
        for index in 0..count {
            let entry = 6 + index * 16;
            let width = if bytes[entry] == 0 { 256 } else { bytes[entry] as u32 };
            let height = if bytes[entry + 1] == 0 { 256 } else { bytes[entry + 1] as u32 };
            assert_eq!(width, height, "icon frame {index} must be square");
            sizes.push(width);
        }
        for required in [16u32, 32, 48, 256] {
            assert!(sizes.contains(&required), "icon is missing the {required}px frame");
        }
    }
}
