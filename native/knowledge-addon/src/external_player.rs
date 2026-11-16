// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
use napi::bindgen_prelude::*;
use napi_derive::napi;
#[cfg(windows)]
#[path = "../../../src-tauri/src/external_player_core.rs"]
mod core;

#[napi]
pub async fn external_player(command: String, configuration: String) -> Result<String> {
    #[cfg(windows)]
    {
        let args: serde_json::Value =
            serde_json::from_str(&configuration).map_err(|e| Error::from_reason(e.to_string()))?;
        let text = |key: &str| args.get(key).and_then(|v| v.as_str()).map(String::from);
        let value = if command == "get_external_player_status" || command == "get_mpc_be_status" {
            let port = args
                .get("port")
                .and_then(|v| v.as_u64())
                .filter(|v| *v > 0 && *v <= 65535)
                .ok_or_else(|| Error::from_reason("播放器端口需为 1–65535"))?
                as u16;
            let player_type = text("playerType").unwrap_or_else(|| "mpc-be".into());
            let hwnd = args.get("hwnd").and_then(|v| v.as_i64());
            let mpv_path = text("mpvIpcPath");
            let vlc_password = text("vlcPassword");
            // PotPlayer's synchronous Win32 messages stay off Electron's main thread.
            let status = if player_type.trim().eq_ignore_ascii_case("potplayer") {
                tokio::task::spawn_blocking(move || core::get_potplayer_status(hwnd))
                    .await
                    .map_err(|e| Error::from_reason(e.to_string()))?
            } else {
                core::get_external_player_status(player_type, port, hwnd, mpv_path, vlc_password)
                    .await
            }
            .map_err(Error::from_reason)?;
            serde_json::to_value(status).map_err(|e| Error::from_reason(e.to_string()))?
        } else {
            tokio::task::spawn_blocking(
                move || -> std::result::Result<serde_json::Value, String> {
                    let hwnd = |key: &str| {
                        args.get(key)
                            .and_then(|v| v.as_i64())
                            .ok_or_else(|| format!("缺少窗口句柄：{key}"))
                    };
                    Ok(match command.as_str() {
                        "find_player_windows" => {
                            let classes = args
                                .get("classNames")
                                .filter(|v| !v.is_null())
                                .map(|v| serde_json::from_value::<Vec<String>>(v.clone()))
                                .transpose()
                                .map_err(|e| e.to_string())?;
                            serde_json::to_value(core::find_player_windows(classes)?)
                                .map_err(|e| e.to_string())?
                        }
                        "get_player_window_rect" => {
                            serde_json::to_value(core::get_player_window_rect(hwnd("hwnd")?)?)
                                .map_err(|e| e.to_string())?
                        }
                        "is_window_valid" => {
                            serde_json::json!(core::is_window_valid(hwnd("hwnd")?))
                        }
                        "set_window_decorations" => {
                            frame::set(
                                hwnd("hwnd")?,
                                args.get("decorations")
                                    .and_then(|v| v.as_bool())
                                    .ok_or("窗口边框设置无效")?,
                            )?;
                            serde_json::Value::Null
                        }
                        "set_overlay_zorder" => {
                            core::set_overlay_zorder(
                                hwnd("overlayHwnd")?,
                                hwnd("targetHwnd")?,
                                args.get("topmost")
                                    .and_then(|v| v.as_bool())
                                    .unwrap_or(false),
                            )?;
                            serde_json::Value::Null
                        }
                        _ => return Err("未知的外部播放器操作".into()),
                    })
                },
            )
            .await
            .map_err(|e| Error::from_reason(e.to_string()))?
            .map_err(Error::from_reason)?
        };
        serde_json::to_string(&value).map_err(|e| Error::from_reason(e.to_string()))
    }
    #[cfg(not(windows))]
    {
        let _ = (command, configuration);
        Err(Error::from_reason("外部播放器弹幕覆盖需要 Windows 桌面版"))
    }
}

#[cfg(windows)]
mod frame {
    use std::{
        collections::HashMap,
        sync::{Mutex, OnceLock},
    };
    use windows::Win32::{
        Foundation::{HWND, LPARAM, LRESULT, WPARAM},
        UI::WindowsAndMessaging::*,
    };
    #[derive(Clone, Copy)]
    struct Frame {
        original: isize,
        decorated: bool,
    }
    fn frames() -> &'static Mutex<HashMap<isize, Frame>> {
        static FRAMES: OnceLock<Mutex<HashMap<isize, Frame>>> = OnceLock::new();
        FRAMES.get_or_init(|| Mutex::new(HashMap::new()))
    }
    // Chromium's frameless handler otherwise keeps using the whole window as its client area.
    unsafe extern "system" fn procedure(
        hwnd: HWND,
        message: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        let key = hwnd.0 as isize;
        let state = frames().lock().ok().and_then(|mut entries| {
            let state = entries.get(&key).copied();
            if message == WM_NCDESTROY {
                entries.remove(&key);
            }
            state
        });
        if let Some(state) = state {
            if state.decorated
                && matches!(
                    message,
                    WM_NCCALCSIZE | WM_NCHITTEST | WM_NCPAINT | WM_NCACTIVATE
                )
            {
                return DefWindowProcW(hwnd, message, wparam, lparam);
            }
            let original: WNDPROC = std::mem::transmute(state.original);
            return CallWindowProcW(original, hwnd, message, wparam, lparam);
        }
        DefWindowProcW(hwnd, message, wparam, lparam)
    }
    pub fn set(raw: i64, decorations: bool) -> Result<(), String> {
        let hwnd = HWND(raw as isize as *mut std::ffi::c_void);
        unsafe {
            if !IsWindow(hwnd).as_bool() {
                return Err("窗口已关闭".into());
            }
            let first = {
                let mut entries = frames().lock().map_err(|_| "窗口边框状态不可用")?;
                let first = !entries.contains_key(&(raw as isize));
                let state = entries.entry(raw as isize).or_insert_with(|| Frame {
                    original: GetWindowLongPtrW(hwnd, GWLP_WNDPROC),
                    decorated: decorations,
                });
                state.decorated = decorations;
                first
            };
            if first {
                SetWindowLongPtrW(hwnd, GWLP_WNDPROC, procedure as *const () as isize);
            }
            let style = GetWindowLongW(hwnd, GWL_STYLE) as u32;
            let flags = (WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX | WS_MAXIMIZEBOX).0;
            SetWindowLongW(
                hwnd,
                GWL_STYLE,
                if decorations {
                    style | flags
                } else {
                    style & !flags
                } as i32,
            );
            SetWindowPos(
                hwnd,
                None,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
            )
            .map_err(|e| format!("更新窗口边框失败: {e}"))?;
        }
        Ok(())
    }
}
