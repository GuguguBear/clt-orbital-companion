//! Dedicated global hotkey window (+ standalone tray icon).
//!
//! Mirrors `assistant-voice.ps1 -Mode hotkey`: a hidden Win32 window owns
//! `RegisterHotKey(Ctrl+Alt+Space)`. In standalone mode it also registers a
//! Shell tray icon with the old two menu items (double-click or "Talk to AI"
//! emits [`super::VoiceEvent::Hotkey`] with source `tray`). The companion
//! starts this module in embedded mode, where it only registers the hotkey:
//! the Companion Center owns the single tray icon and the HUD AI button uses
//! the same voice runtime. The hotkey emits source `hotkey`. A 2.5 s timer
//! watches the optional parent PID. The microphone is never opened here.

use std::cell::RefCell;
use std::sync::Arc;
use std::sync::atomic::Ordering;

use windows::Win32::Foundation::{
    CloseHandle, GetLastError, HINSTANCE, HWND, LPARAM, LRESULT, POINT, STILL_ACTIVE, WPARAM,
};
use windows::Win32::Graphics::Gdi::HBRUSH;
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Threading::{
    GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    MOD_ALT, MOD_CONTROL, MOD_NOREPEAT, RegisterHotKey, UnregisterHotKey,
};
use windows::Win32::UI::Shell::{
    NIF_ICON, NIF_MESSAGE, NIF_TIP, NIM_ADD, NIM_DELETE, NOTIFYICONDATAW, Shell_NotifyIconW,
};
use windows::Win32::UI::WindowsAndMessaging::{
    AppendMenuW, CreatePopupMenu, CreateWindowExW, DefWindowProcW, DestroyMenu, DestroyWindow,
    DispatchMessageW, GetCursorPos, GetMessageW, GetSystemMetrics, HCURSOR, HICON, IDI_APPLICATION,
    IMAGE_ICON, KillTimer, LoadIconW, LoadImageW, LR_DEFAULTCOLOR, MF_STRING, MSG, PostMessageW,
    PostQuitMessage, RegisterClassW, RegisterWindowMessageW, SetForegroundWindow, SetTimer,
    SM_CXSMICON, SM_CYSMICON, TPM_BOTTOMALIGN, TPM_RETURNCMD, TPM_RIGHTBUTTON, TrackPopupMenu,
    TranslateMessage, WINDOW_EX_STYLE, WM_APP, WM_CLOSE, WM_CONTEXTMENU, WM_DESTROY, WM_HOTKEY,
    WM_LBUTTONDBLCLK, WM_NULL, WM_RBUTTONUP, WM_TIMER, WNDCLASS_STYLES, WNDCLASSW, WS_OVERLAPPED,
};
use windows::core::{PCWSTR, w};

use super::sapi;
use super::{
    ASSISTANT_HOTKEY_LABEL, ASSISTANT_QUIT_MENU_LABEL, ASSISTANT_TALK_MENU_LABEL,
    ASSISTANT_TRAY_TOOLTIP, HotkeySource, RuntimeInner, VoiceErrorInfo, VoiceErrorSource,
    VoiceEvent, VoiceReady,
};

const HOTKEY_ID: i32 = 1;
const HOTKEY_VK_SPACE: u32 = 0x20;
const TRAY_ICON_ID: u32 = 1;
const TRAY_CALLBACK_MESSAGE: u32 = WM_APP + 1;
const WM_APP_QUIT: u32 = WM_APP + 2;
const TIMER_ID: usize = 1;
const TIMER_INTERVAL_MS: u32 = 2_500;
const MENU_ID_TALK: usize = 1;
const MENU_ID_QUIT: usize = 2;

/// Wake the tray thread's message loop from `VoiceRuntime::shutdown`.
pub(super) fn request_quit(hwnd_raw: isize) {
    if hwnd_raw == 0 {
        return;
    }
    unsafe {
        let _ = PostMessageW(
            Some(HWND(hwnd_raw as *mut core::ffi::c_void)),
            WM_APP_QUIT,
            WPARAM(0),
            LPARAM(0),
        );
    }
}

#[derive(Clone)]
struct TrayContext {
    inner: Arc<RuntimeInner>,
    parent_pid: u32,
    show_tray: bool,
}

thread_local! {
    static TRAY_CONTEXT: RefCell<Option<TrayContext>> = const { RefCell::new(None) };
}

fn current_context() -> Option<TrayContext> {
    TRAY_CONTEXT.with(|slot| slot.borrow().clone())
}

unsafe fn tray_icon_data(hwnd: HWND) -> Result<NOTIFYICONDATAW, String> {
    unsafe {
        let mut data = NOTIFYICONDATAW::default();
        data.cbSize = std::mem::size_of::<NOTIFYICONDATAW>() as u32;
        data.hWnd = hwnd;
        data.uID = TRAY_ICON_ID;
        data.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP;
        data.uCallbackMessage = TRAY_CALLBACK_MESSAGE;
        // Standalone diagnostics can still request this tray icon; use the
        // embedded CLT // ORBITAL brand (resource ID 1) instead of the
        // generic Windows application icon, falling back gracefully if the
        // resource is unavailable on a non-standard build.
        let brand = GetModuleHandleW(None).ok().and_then(|module| {
            LoadImageW(
                Some(HINSTANCE(module.0)),
                PCWSTR(1 as *const u16),
                IMAGE_ICON,
                GetSystemMetrics(SM_CXSMICON).max(16),
                GetSystemMetrics(SM_CYSMICON).max(16),
                LR_DEFAULTCOLOR,
            )
            .ok()
        });
        data.hIcon = match brand {
            Some(icon) => HICON(icon.0),
            None => LoadIconW(None, IDI_APPLICATION).map_err(|error| format!("LoadIconW failed: {error}"))?,
        };
        for (slot, unit) in data.szTip.iter_mut().zip(
            ASSISTANT_TRAY_TOOLTIP
                .encode_utf16()
                .chain(std::iter::once(0)),
        ) {
            *slot = unit;
        }
        Ok(data)
    }
}

unsafe fn add_tray_icon(hwnd: HWND) -> Result<(), String> {
    unsafe {
        let data = tray_icon_data(hwnd)?;
        if Shell_NotifyIconW(NIM_ADD, &data).as_bool() {
            Ok(())
        } else {
            Err(format!(
                "Shell_NotifyIconW(NIM_ADD) failed (Win32 error {})",
                GetLastError().0
            ))
        }
    }
}

unsafe fn remove_tray_icon(hwnd: HWND) {
    unsafe {
        let mut data = NOTIFYICONDATAW::default();
        data.cbSize = std::mem::size_of::<NOTIFYICONDATAW>() as u32;
        data.hWnd = hwnd;
        data.uID = TRAY_ICON_ID;
        let _ = Shell_NotifyIconW(NIM_DELETE, &data);
    }
}

fn parent_alive(pid: u32) -> bool {
    if pid == 0 {
        return true;
    }
    unsafe {
        let Ok(handle) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else {
            return false;
        };
        let mut code = 0u32;
        let checked = GetExitCodeProcess(handle, &mut code);
        let _ = CloseHandle(handle);
        checked.is_ok() && code == STILL_ACTIVE.0 as u32
    }
}

fn emit_tray_hotkey(context: &TrayContext) {
    context.inner.emit(VoiceEvent::Hotkey {
        source: HotkeySource::Tray,
    });
}

/// Tray-menu quit / WM_CLOSE / parent watchdog: report the helper exit like
/// the Node child-process exit handler does, then tear the window down.
fn quit_with_helper_exit(hwnd: HWND, context: &TrayContext, detail: &str) {
    if !context.inner.closing.load(Ordering::SeqCst) {
        context.inner.emit(VoiceEvent::VoiceError(VoiceErrorInfo {
            source: VoiceErrorSource::Hotkey,
            reason: "helper-exited".to_owned(),
            detail: detail.to_owned(),
        }));
    }
    unsafe {
        let _ = DestroyWindow(hwnd);
    }
}

unsafe fn show_tray_menu(hwnd: HWND, context: &TrayContext) {
    unsafe {
        let Ok(menu) = CreatePopupMenu() else {
            return;
        };
        let talk: Vec<u16> = ASSISTANT_TALK_MENU_LABEL
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        let quit: Vec<u16> = ASSISTANT_QUIT_MENU_LABEL
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        let _ = AppendMenuW(menu, MF_STRING, MENU_ID_TALK, PCWSTR(talk.as_ptr()));
        let _ = AppendMenuW(menu, MF_STRING, MENU_ID_QUIT, PCWSTR(quit.as_ptr()));
        let mut point = POINT::default();
        let _ = GetCursorPos(&mut point);
        let _ = SetForegroundWindow(hwnd);
        let chosen = TrackPopupMenu(
            menu,
            TPM_RIGHTBUTTON | TPM_RETURNCMD | TPM_BOTTOMALIGN,
            point.x,
            point.y,
            None,
            hwnd,
            None,
        );
        // Required by the shell so the menu dismisses correctly next time.
        let _ = PostMessageW(Some(hwnd), WM_NULL, WPARAM(0), LPARAM(0));
        let _ = DestroyMenu(menu);
        match chosen.0 as usize {
            MENU_ID_TALK => emit_tray_hotkey(context),
            MENU_ID_QUIT => {
                quit_with_helper_exit(hwnd, context, "assistant voice tray quit requested")
            }
            _ => {}
        }
    }
}

unsafe extern "system" fn window_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    unsafe {
        let Some(context) = current_context() else {
            return DefWindowProcW(hwnd, msg, wparam, lparam);
        };
        match msg {
            WM_HOTKEY => {
                if wparam.0 as i32 == HOTKEY_ID {
                    context.inner.emit(VoiceEvent::Hotkey {
                        source: HotkeySource::Hotkey,
                    });
                }
                LRESULT(0)
            }
            TRAY_CALLBACK_MESSAGE => {
                let mouse = (lparam.0 as u32) & 0xFFFF;
                match mouse {
                    WM_LBUTTONDBLCLK => {
                        emit_tray_hotkey(&context);
                        LRESULT(0)
                    }
                    WM_RBUTTONUP | WM_CONTEXTMENU => {
                        show_tray_menu(hwnd, &context);
                        LRESULT(0)
                    }
                    _ => DefWindowProcW(hwnd, msg, wparam, lparam),
                }
            }
            WM_TIMER => {
                if wparam.0 == TIMER_ID
                    && context.parent_pid != 0
                    && !parent_alive(context.parent_pid)
                {
                    quit_with_helper_exit(hwnd, &context, "parent process exited");
                }
                LRESULT(0)
            }
            WM_CLOSE => {
                quit_with_helper_exit(hwnd, &context, "window closed");
                LRESULT(0)
            }
            WM_APP_QUIT => {
                let _ = DestroyWindow(hwnd);
                LRESULT(0)
            }
            WM_DESTROY => {
                let _ = UnregisterHotKey(Some(hwnd), HOTKEY_ID);
                if context.show_tray {
                    remove_tray_icon(hwnd);
                }
                let _ = KillTimer(Some(hwnd), TIMER_ID);
                context.inner.tray_hwnd.store(0, Ordering::SeqCst);
                PostQuitMessage(0);
                LRESULT(0)
            }
            _ => {
                let taskbar_created = RegisterWindowMessageW(w!("TaskbarCreated"));
                if taskbar_created != 0 && msg == taskbar_created {
                    if context.show_tray {
                        let _ = add_tray_icon(hwnd);
                    }
                    return LRESULT(0);
                }
                DefWindowProcW(hwnd, msg, wparam, lparam)
            }
        }
    }
}

/// Entry point for the dedicated hotkey (+ optional tray) thread.
pub(super) fn run(inner: Arc<RuntimeInner>, parent_pid: u32, show_tray: bool) {
    if inner.closing.load(Ordering::SeqCst) {
        return;
    }
    let summary = sapi::speech_summary();
    unsafe {
        let class_name = w!("CltAssistantVoiceWindow");
        let Ok(module) = GetModuleHandleW(None) else {
            inner.emit(VoiceEvent::VoiceError(VoiceErrorInfo {
                source: VoiceErrorSource::Hotkey,
                reason: "helper-failed".to_owned(),
                detail: "GetModuleHandleW failed".to_owned(),
            }));
            return;
        };
        let window_class = WNDCLASSW {
            style: WNDCLASS_STYLES(0),
            lpfnWndProc: Some(window_proc),
            cbClsExtra: 0,
            cbWndExtra: 0,
            hInstance: HINSTANCE(module.0),
            hIcon: HICON::default(),
            hCursor: HCURSOR::default(),
            hbrBackground: HBRUSH::default(),
            lpszMenuName: PCWSTR::null(),
            lpszClassName: class_name,
        };
        let _atom = RegisterClassW(&window_class);
        let context = TrayContext {
            inner: inner.clone(),
            parent_pid,
            show_tray,
        };
        TRAY_CONTEXT.with(|slot| *slot.borrow_mut() = Some(context));

        let hwnd = match CreateWindowExW(
            WINDOW_EX_STYLE(0),
            class_name,
            w!("CLT // ORBITAL - AI assistant voice"),
            WS_OVERLAPPED,
            0,
            0,
            0,
            0,
            None,
            None,
            Some(HINSTANCE(module.0)),
            None,
        ) {
            Ok(hwnd) => hwnd,
            Err(error) => {
                inner.emit(VoiceEvent::VoiceError(VoiceErrorInfo {
                    source: VoiceErrorSource::Hotkey,
                    reason: "helper-failed".to_owned(),
                    detail: format!("CreateWindowExW failed: {error}"),
                }));
                TRAY_CONTEXT.with(|slot| *slot.borrow_mut() = None);
                return;
            }
        };
        inner.tray_hwnd.store(hwnd.0 as isize, Ordering::SeqCst);
        if inner.closing.load(Ordering::SeqCst) {
            let _ = DestroyWindow(hwnd);
            TRAY_CONTEXT.with(|slot| *slot.borrow_mut() = None);
            return;
        }

        let hotkey_registered = RegisterHotKey(
            Some(hwnd),
            HOTKEY_ID,
            MOD_CONTROL | MOD_ALT | MOD_NOREPEAT,
            HOTKEY_VK_SPACE,
        )
        .is_ok();
        if show_tray {
            if let Err(tray_error) = add_tray_icon(hwnd) {
                // Match the Node helper's NotifyIcon behavior: a missing or denied
                // notification-area icon must not disable the assistant. The
                // global hotkey and the HUD button remain usable, and Explorer's
                // TaskbarCreated broadcast gives us another registration attempt.
                tracing::warn!(detail = %tray_error, "assistant tray icon unavailable; continuing with hotkey/HUD access");
            }
        }
        if parent_pid != 0 {
            let _ = SetTimer(Some(hwnd), TIMER_ID, TIMER_INTERVAL_MS, None);
        }

        if !inner.closing.load(Ordering::SeqCst) {
            inner.emit(VoiceEvent::Ready(VoiceReady {
                hotkey: ASSISTANT_HOTKEY_LABEL.to_owned(),
                hotkey_registered,
                culture: summary.culture,
                recognizers: summary.recognizers,
                voices: summary.voices,
            }));
        }

        let mut message = std::mem::zeroed::<MSG>();
        loop {
            let result = GetMessageW(&mut message, None, 0, 0);
            if result.0 <= 0 {
                break;
            }
            let _ = TranslateMessage(&message);
            DispatchMessageW(&message);
        }
        TRAY_CONTEXT.with(|slot| *slot.borrow_mut() = None);
        inner.tray_hwnd.store(0, Ordering::SeqCst);
        // Belt and braces if the window was destroyed without WM_DESTROY.
        let _ = UnregisterHotKey(Some(hwnd), HOTKEY_ID);
        if show_tray {
            remove_tray_icon(hwnd);
        }
        let _ = KillTimer(Some(hwnd), TIMER_ID);
    }
}
