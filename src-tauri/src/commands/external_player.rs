// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

#[cfg(windows)]
#[cfg(windows)]
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, WebviewUrl, WebviewWindowBuilder};
#[cfg(windows)]
#[path = "../external_player_core.rs"]
mod core;
#[cfg(windows)]
use core::{MpcBeStatusResult, PlayerWindowInfo, WindowRect};
#[cfg(windows)]
const OVERLAY_WINDOW_LABEL: &str = "danmaku-overlay";

#[cfg(windows)]
#[tauri::command]
pub fn find_player_windows(
    class_names: Option<Vec<String>>,
) -> Result<Vec<PlayerWindowInfo>, String> {
    core::find_player_windows(class_names)
}
#[cfg(windows)]
#[tauri::command]
pub fn get_player_window_rect(hwnd: i64) -> Result<WindowRect, String> {
    core::get_player_window_rect(hwnd)
}
#[cfg(windows)]
#[tauri::command]
pub fn is_window_valid(hwnd: i64) -> bool {
    core::is_window_valid(hwnd)
}

#[cfg(windows)]
fn overlay_url() -> WebviewUrl {
    // WebviewUrl::App 在 dev 模式下自动映射到 devUrl（Tauri 内置代理），
    // 在 release 模式下映射到 dist 目录，无需手动区分构建类型。
    // 切勿使用 WebviewUrl::External + localhost，那会让 overlay 窗口以独立
    // HTTP 客户端身份访问 Vite dev server，导致 ERR_CONNECTION_REFUSED。
    WebviewUrl::App("danmaku-overlay.html".into())
}

/// 创建或复用透明弹幕覆盖窗口，并将其初始位置同步到目标播放器客户区。
#[cfg(windows)]
#[tauri::command]
pub async fn create_danmaku_overlay_window(
    app: AppHandle,
    target_hwnd: i64,
) -> Result<String, String> {
    let rect = core::get_player_window_rect(target_hwnd)?;

    let logical_x = rect.x as f64 / rect.scale_factor;
    let logical_y = rect.y as f64 / rect.scale_factor;
    let logical_width = rect.width as f64 / rect.scale_factor;
    let logical_height = rect.height as f64 / rect.scale_factor;

    if let Some(existing_window) = app.get_webview_window(OVERLAY_WINDOW_LABEL) {
        log::info!("[EXTERNAL_PLAYER] 复用已有弹幕覆盖窗口");

        existing_window
            .set_ignore_cursor_events(true)
            .map_err(|e| e.to_string())?;
        existing_window
            .set_position(LogicalPosition::new(logical_x, logical_y))
            .map_err(|e| e.to_string())?;
        existing_window
            .set_size(LogicalSize::new(logical_width, logical_height))
            .map_err(|e| e.to_string())?;
        existing_window.show().map_err(|e| e.to_string())?;

        return Ok(OVERLAY_WINDOW_LABEL.to_string());
    }

    let url = overlay_url();

    log::info!(
        "[EXTERNAL_PLAYER] 创建弹幕覆盖窗口，目标 HWND: {}, rect: {}x{} @ ({}, {}), scale: {}",
        target_hwnd,
        rect.width,
        rect.height,
        rect.x,
        rect.y,
        rect.scale_factor
    );
    let window = crate::commands::dev_control::configure_webview(
        WebviewWindowBuilder::new(&app, OVERLAY_WINDOW_LABEL, url)
            .title("Danmaku Overlay")
            .inner_size(logical_width, logical_height)
            .position(logical_x, logical_y)
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .skip_taskbar(true)
            .always_on_top(false) // 初始不强制置顶，由同步逻辑动态控制
            .visible(false),
        app.config(),
    )
    .build()
    .map_err(|e| e.to_string())?;

    window
        .set_ignore_cursor_events(true)
        .map_err(|e| e.to_string())?;
    window
        .set_position(LogicalPosition::new(logical_x, logical_y))
        .map_err(|e| e.to_string())?;
    window
        .set_size(LogicalSize::new(logical_width, logical_height))
        .map_err(|e| e.to_string())?;
    window.show().map_err(|e| e.to_string())?;

    // 初始根据全屏状态设置层级
    let _ = set_danmaku_overlay_zorder(app, target_hwnd, rect.is_fullscreen);

    Ok(OVERLAY_WINDOW_LABEL.to_string())
}
#[cfg(windows)]
#[tauri::command]
pub fn set_danmaku_overlay_zorder(
    app: AppHandle,
    target_hwnd: i64,
    topmost: bool,
) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(OVERLAY_WINDOW_LABEL) {
        let hwnd = window.hwnd().map_err(|e| e.to_string())?;
        core::set_overlay_zorder(hwnd.0 as isize as i64, target_hwnd, topmost)?;
    }
    Ok(())
}
#[cfg(windows)]
#[tauri::command]
pub fn bring_danmaku_overlay_to_top(app: AppHandle) -> Result<(), String> {
    set_danmaku_overlay_zorder(app, 0, true)
}
#[cfg(windows)]
#[tauri::command]
pub async fn get_mpc_be_status(port: u16) -> Result<Option<MpcBeStatusResult>, String> {
    core::get_mpc_be_status(port).await
}
#[cfg(windows)]
#[tauri::command]
pub async fn get_external_player_status(
    player_type: String,
    port: u16,
    hwnd: Option<i64>,
    mpv_ipc_path: Option<String>,
    vlc_password: Option<String>,
) -> Result<Option<MpcBeStatusResult>, String> {
    core::get_external_player_status(player_type, port, hwnd, mpv_ipc_path, vlc_password).await
}

/// 关闭透明弹幕覆盖窗口。
#[cfg(windows)]
#[tauri::command]
pub fn close_danmaku_overlay_window(app: AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(OVERLAY_WINDOW_LABEL) {
        log::info!("[EXTERNAL_PLAYER] 关闭弹幕覆盖窗口");
        window.close().map_err(|e| e.to_string())?;
    }

    Ok(())
}

/// 设置透明弹幕覆盖窗口是否忽略鼠标事件。
#[cfg(windows)]
#[tauri::command]
pub fn set_danmaku_overlay_ignore_cursor(app: AppHandle, ignore: bool) -> Result<(), String> {
    let window = app
        .get_webview_window(OVERLAY_WINDOW_LABEL)
        .ok_or_else(|| "弹幕覆盖窗口不存在".to_string())?;

    window
        .set_ignore_cursor_events(ignore)
        .map_err(|e| e.to_string())?;

    log::info!("[EXTERNAL_PLAYER] 设置弹幕覆盖窗口鼠标穿透: {}", ignore);
    Ok(())
}
