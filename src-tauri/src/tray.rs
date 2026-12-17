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

use crate::commands::{background_runtime::BackgroundJsRuntimeState, window_config};
use tauri::{
    image::Image,
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    App, AppHandle, Emitter, Manager,
};

use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

// 托盘 ID 常量
const TRAY_ID: &str = "main-tray";

// 创建系统托盘（用于应用启动时）
pub fn create_system_tray(app: &App) -> tauri::Result<()> {
    build_system_tray(app.handle())
}

// 动态构建系统托盘
pub fn build_system_tray(app_handle: &AppHandle) -> tauri::Result<()> {
    // 检查托盘是否已存在
    if app_handle.tray_by_id(TRAY_ID).is_some() {
        return Ok(()); // 已存在，不重复创建
    }

    let restart_backend = MenuItem::with_id(
        app_handle,
        "restart_backend",
        "重启后端",
        true,
        None::<&str>,
    )?;

    // 创建托盘菜单
    let menu = Menu::with_items(
        app_handle,
        &[
            &MenuItem::with_id(app_handle, "show", "显示主窗口", true, None::<&str>)?,
            &MenuItem::with_id(app_handle, "hide", "隐藏主窗口", true, None::<&str>)?,
            &MenuItem::with_id(
                app_handle,
                "reload_frontend",
                "重启前端",
                true,
                None::<&str>,
            )?,
            &restart_backend,
            &MenuItem::with_id(
                app_handle,
                "clear_window_configs",
                "清除窗口配置",
                true,
                None::<&str>,
            )?,
            &MenuItem::with_id(app_handle, "quit", "退出", true, None::<&str>)?,
        ],
    )?;

    // 加载托盘图标
    #[cfg(debug_assertions)]
    let icon_bytes = include_bytes!("../icons/icon-dev.png");
    #[cfg(not(debug_assertions))]
    let icon_bytes = include_bytes!("../icons/icon.png");

    let icon = Image::from_bytes(icon_bytes).expect("Failed to load tray icon");

    // 创建托盘图标（带 ID）
    let _tray = TrayIconBuilder::with_id(TRAY_ID)
        .icon(icon)
        .menu(&menu)
        .tooltip("AIO Hub")
        .on_menu_event(move |app_handle, event| {
            match event.id.as_ref() {
                "show" => {
                    if let Some(window) = app_handle.get_webview_window("main") {
                        let _ = window.show();
                        let _ = window.set_focus();
                    }
                }
                "hide" => {
                    if let Some(main_window) = app_handle.get_webview_window("main") {
                        let windows = app_handle.webview_windows();
                        let relevant_window_count = windows.keys().filter(|label| !crate::commands::visual_preview::is_page(label)).count();
                        if relevant_window_count > 1 {
                            let _ = main_window.show();
                            let _ = main_window.set_focus();
                        } else {
                            let _ = main_window.hide();
                        }
                    }
                }
                "reload_frontend" => {
                    if let Some(window) = app_handle.get_webview_window("main") {
                        let _ = window.show();
                        let _ = window.unminimize();
                        let _ = window.set_focus();

                        let reload_script = r#"
                            (() => {
                                window.location.reload();
                            })();
                        "#;

                        match window.eval(reload_script) {
                            Ok(_) => log::info!("[TRAY] 已通过托盘菜单请求重启前端"),
                            Err(e) => log::error!("[TRAY] 重启前端请求失败: {}", e),
                        }
                    } else {
                        log::error!("[TRAY] 重启前端失败: 主窗口不存在");
                    }
                }
                "restart_backend" => {
                    if !restart_backend.is_enabled().unwrap_or(false) {
                        return;
                    }
                    let _ = restart_backend.set_enabled(false);
                    let item = restart_backend.clone();
                    let app = app_handle.clone();
                    let runtime = app.state::<BackgroundJsRuntimeState>().inner().clone();
                    tauri::async_runtime::spawn(async move {
                        match runtime.restart(&app).await {
                            Ok(()) => {
                                let _ = app.emit("vcp-runtime://changed", ());
                                log::info!("[TRAY] 后端已重启");
                            }
                            Err(error) => {
                                log::error!("[TRAY] 重启后端失败: {error}");
                                app.dialog()
                                    .message(format!("{error}\n请重试；若仍失败，请退出并重新启动应用。"))
                                    .title("重启后端失败")
                                    .kind(MessageDialogKind::Error)
                                    .show(|_| {});
                            }
                        }
                        let _ = item.set_enabled(true);
                    });
                }
                "clear_window_configs" => {
                    // 使用同步版本的清除函数
                    match window_config::clear_all_configs_sync(app_handle) {
                        Ok(_) => log::info!("[TRAY] 已通过托盘菜单清除所有窗口配置"),
                        Err(e) => log::error!("[TRAY] 清除窗口配置失败: {}", e),
                    }
                }
                "quit" => {
                    app_handle.exit(0);
                }
                _ => {}
            }
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button,
                button_state,
                ..
            } = event
            {
                // 左键单击显示/隐藏窗口
                if button == MouseButton::Left && button_state == MouseButtonState::Up {
                    let app = tray.app_handle();
                    if let Some(window) = app.get_webview_window("main") {
                        if window.is_visible().unwrap_or(false) {
                            let windows = app.webview_windows();
                            let relevant_window_count = windows.keys().filter(|label| !crate::commands::visual_preview::is_page(label)).count();
                            if relevant_window_count > 1 {
                                let _ = window.show();
                                let _ = window.set_focus();
                            } else {
                                let _ = window.hide();
                            }
                        } else {
                            let _ = window.show();
                            let _ = window.set_focus();
                        }
                    }
                }
            }
        })
        .build(app_handle)?;

    Ok(())
}

// 动态移除系统托盘
pub fn remove_system_tray(app_handle: &AppHandle) -> tauri::Result<()> {
    // remove_tray_by_id 会处理托盘不存在的情况，所以可以直接调用
    app_handle.remove_tray_by_id(TRAY_ID);
    Ok(())
}

// 处理窗口关闭事件
pub fn should_prevent_close(tray_enabled: bool) -> bool {
    tray_enabled
}
