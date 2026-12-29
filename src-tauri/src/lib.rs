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

// 模块声明
mod backend_logging;
mod data_directory_lock;
#[cfg(windows)]
mod data_migration;
mod commands;
mod content_deduplicator;
mod dir_search;
mod file_operation_types;
mod regex_file_core;
mod symlink_mover;
mod system_pulse;
mod ocr;
mod screen_capture;
mod events;
mod frontend_monitor;
#[cfg(desktop)]
mod filesystem_scope;
mod knowledge;
mod recall;
mod tray;
mod utils;
mod web_distillery;
pub mod webkit_check;

use std::collections::HashMap;
use std::sync::Arc;
#[cfg(debug_assertions)]
use tauri::image::Image;
use tauri::{Emitter, Listener, Manager};
use tauri_plugin_deep_link::DeepLinkExt;
use tokio_util::sync::CancellationToken;

pub use utils::get_app_data_dir;

// 导入命令模块
use commands::{apply_window_effect, AppState, ClipboardMonitorState};
// 导入全局鼠标监听器
// 条件导入：仅在非 macOS 上导入
#[cfg(not(target_os = "macos"))]
use commands::window_manager::init_global_mouse_listener;

// 导入事件处理
use events::handle_global_window_event;
use tray::create_system_tray;

struct StartupConfig {
    show_tray_icon: bool,
    minimize_to_tray: bool,
    timezone_str: String,
    window_effects_config: (bool, String, bool),
    main_window_config: Option<commands::window_config::WindowConfig>,
    disable_drag_drop: bool,
}

fn load_startup_config(config: &tauri::Config) -> StartupConfig {
    let app_data_dir = get_app_data_dir(config);
    let settings_path = app_data_dir.join("app-settings").join("settings.json");

    let mut show_tray_icon = true;
    let mut minimize_to_tray = true;
    let mut timezone_str = "auto".to_string();
    let mut enable_effects = false;
    let mut effect_type = "none".to_string();
    let mut show_shadow = true;
    let mut disable_drag_drop = false;

    if settings_path.exists() {
        if let Ok(contents) = std::fs::read_to_string(&settings_path) {
            if let Ok(json) = serde_json::from_str::<serde_json::Value>(&contents) {
                show_tray_icon = json
                    .get("showTrayIcon")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(true);
                minimize_to_tray = json
                    .get("minimizeToTray")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(true);
                timezone_str = json
                    .get("timezone")
                    .and_then(|v| v.as_str())
                    .unwrap_or("auto")
                    .to_string();

                // 读取外观设置
                if let Some(appearance) = json.get("appearance") {
                    enable_effects = appearance
                        .get("enableWindowEffects")
                        .and_then(|v| v.as_bool())
                        .unwrap_or(false);
                    effect_type = appearance
                        .get("windowEffect")
                        .and_then(|v| v.as_str())
                        .unwrap_or("none")
                        .to_string();
                    show_shadow = appearance
                        .get("showWindowShadow")
                        .and_then(|v| v.as_bool())
                        .unwrap_or(true);
                }

                // 读取拖放兼容模式设置。false 表示使用 Tauri 路径优先模式。
                disable_drag_drop = json
                    .get("disableTauriDragDropHandler")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
            }
        }
    }

    // 同步读取主窗口配置，避免启动时窗口位置闪烁
    let main_window_config = {
        let config_path = app_data_dir.join("window-configs.json");
        if config_path.exists() {
            std::fs::read_to_string(&config_path)
                .ok()
                .and_then(|contents| {
                    serde_json::from_str::<HashMap<String, commands::window_config::WindowConfig>>(
                        &contents,
                    )
                    .ok()
                })
                .and_then(|configs| configs.get("main").cloned())
        } else {
            None
        }
    };

    StartupConfig {
        show_tray_icon,
        minimize_to_tray,
        timezone_str,
        window_effects_config: (enable_effects, effect_type, show_shadow),
        main_window_config,
        disable_drag_drop,
    }
}

#[cfg(mobile)]
#[tauri::mobile_entry_point]
pub fn run() {
    run_with_context(tauri::generate_context!());
}

// 配置与权限上下文随后端库缓存；前端资源依赖仅由 EXE 入口持有。
#[cfg(desktop)]
pub fn run_with_assets(assets: tauri::utils::assets::EmbeddedAssets) {
    run_with_context(tauri::generate_context!(assets = assets));
}

fn report_startup_error(context: tauri::Context<tauri::Wry>, message: String) {
    use tauri_plugin_dialog::DialogExt;
    eprintln!("{message}");
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(move |app| {
            let handle = app.handle().clone();
            app.dialog()
                .message(message)
                .title("无法打开数据目录")
                .show(move |_| handle.exit(1));
            Ok(())
        })
        .run(context)
        .expect("failed to display startup error");
}

pub fn run_with_context(context: tauri::Context<tauri::Wry>) {
    // 注意：Linux WebKitGTK 环境变量已在 main.rs 中通过智能检测设置
    // 不再在此处重复设置 WEBKIT_DISABLE_DMABUF_RENDERER

    #[cfg(windows)]
    data_migration::finish_restart(context.config());
    let root = match utils::startup_data_dir(context.config()) {
        Ok(root) => root,
        Err(message) => return report_startup_error(context, message),
    };
    // 读取配置以获取时区、窗口特效和窗口位置
    let startup_config = load_startup_config(context.config());
    let StartupConfig {
        show_tray_icon,
        minimize_to_tray,
        timezone_str,
        window_effects_config,
        main_window_config,
        disable_drag_drop,
    } = startup_config;
    // 后端日志器在每条记录写入前检查当前日期；应用跨午夜运行时会自动切换到
    // backend-YYYY-MM-DD.log，并保留按大小归档的历史文件。
    let log_timezone = backend_logging::LogTimezone::from_setting(&timezone_str);
    let now_formatted = log_timezone.format_now();
    let log_dir = root.join("logs");
    if let Err(error) = backend_logging::install(log_dir.clone(), log_timezone) {
        return report_startup_error(
            context,
            format!("无法写入日志目录 {}，请检查磁盘和访问权限。\n{error}", log_dir.display()),
        );
    }

    let builder = tauri::Builder::<tauri::Wry>::default();
    #[cfg(windows)]
    let builder = builder.manage(data_migration::Pending::default());

    #[cfg(windows)]
    let builder = builder.register_uri_scheme_protocol(
        "preview-asset-check",
        commands::visual_preview::check_asset,
    );

    let mut builder = builder
        // 插件初始化
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_os::init())
        .plugin(commands::agent_control::plugin())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build());

    // Keep the WebdriverIO bridge and embedded driver out of release runtime behavior.
    #[cfg(debug_assertions)]
    {
        builder = builder
            .plugin(tauri_plugin_wdio::init())
            .plugin(tauri_plugin_wdio_webdriver::init());
    }

    #[cfg(not(debug_assertions))]
    let mut builder = builder;
    #[cfg(not(debug_assertions))]
    {
        if std::env::var("AIO_PORTABLE_MODE").is_err() {
            builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
                log::info!("[SingleInstance] 收到新实例请求, args: {:?}", args);

                #[derive(Clone, serde::Serialize)]
                struct SingleInstancePayload {
                    args: Vec<String>,
                    cwd: String,
                }
                let _ = app.emit("single-instance", SingleInstancePayload { args, cwd });

                let _ = app.get_webview_window("main").map(|w| {
                    let _ = w.show();
                    let _ = w.unminimize();
                    let _ = w.set_focus();
                });
            }));
        }
    }

    let builder = builder
        // 管理状态
        .manage(ClipboardMonitorState::new())
        .manage(commands::background_runtime::BackgroundJsRuntimeState::default())
        .manage(commands::directory_janitor::ScanCancellation::new())
        .manage(commands::directory_janitor::CleanupCancellation::new())
        .manage(commands::dir_search::DirSearchCancellation::new())
        .manage(commands::content_deduplicator::DedupScanCancellation::new())
        .manage(AppState::default())
        .manage(commands::ffmpeg_processor::FFmpegState::default())
        .manage(Arc::new(CancellationToken::new()))
        .manage(recall::RecallState::new())
        .manage(knowledge::KnowledgeState::new())
        .manage(commands::system_pulse::PulseState::default())
        .manage(frontend_monitor::FrontendMonitorState::default())
        .on_page_load(|webview, payload| {
            if webview.label() == "main" && matches!(payload.event(), tauri::webview::PageLoadEvent::Started) {
                commands::visual_preview::close_all();
            }
            if commands::is_unprivileged_page(webview.label()) || commands::visual_preview::is_page(webview.label()) {
                return;
            }
            #[cfg(target_os = "linux")]
            if matches!(payload.event(), tauri::webview::PageLoadEvent::Started) {
                if let Some(state) = webview.try_state::<commands::media_stream::MediaStreamState>() {
                    state.release_window(webview.label());
                }
            }
            frontend_monitor::record_page_load(webview, payload);
        });

    // 注册命令处理器
    #[cfg(target_os = "linux")]
    let builder = builder.manage(commands::media_stream::MediaStreamState::default());

    let builder = commands::register_commands(builder);

    let app = builder
        // 设置应用
        .setup(move |app| {
            // 先取得数据目录所有权，再注册系统协议及装配后台。
            let app_data_dir = get_app_data_dir(app.config());
            let data_lock = match data_directory_lock::DataDirectoryLock::acquire(&app_data_dir) {
                Ok(lock) => lock,
                Err(message) => {
                    use tauri_plugin_dialog::DialogExt;
                    let handle = app.handle().clone();
                    // The event loop must run for the dialog callback; no backend is started.
                    app.dialog()
                        .message(&message)
                        .title("无法打开数据目录")
                        .show(move |_| handle.exit(1));
                    return Ok(());
                }
            };
            app.manage(data_lock);
            #[cfg(windows)]
            events::listen_for_installer_exit(app.handle().clone());

            // 在 Windows 上注册 Deep Link 协议关联
            #[cfg(windows)]
            {
                let _ = app.deep_link().register("aiohub");
            }

            // 监听 Deep Link 打开事件 (主要针对 macOS/iOS/Android)
            let handle = app.app_handle().clone();
            app.deep_link().on_open_url(move |event| {
                let urls = event.urls();
                log::info!("[DeepLink] on_open_url 捕获: {:?}", urls);
                let _ = handle.emit("deep-link://opened", urls);
            });

            commands::agent_control::setup(app);
            #[cfg(desktop)]
            {
                use tauri_plugin_fs::FsExt;
                app.fs_scope().allow_directory(&app_data_dir, true)?;
                filesystem_scope::authorize_app_data(app.handle(), &app_data_dir)?;
                log::info!("[SCOPE] 已允许访问数据目录 (fs): {:?}", app_data_dir);
                // Asset requests have a separate scope; isolated data roots may contain dot directories.
                app.asset_protocol_scope()
                    .allow_directory(&app_data_dir, true)?;
                log::info!("[SCOPE] 已允许访问数据目录 (asset): {:?}", app_data_dir);
            }

            // Previous file publication journals are recovered by Bun before native databases are admitted.
            app.state::<knowledge::KnowledgeState>()
                .prepare_startup(&app_data_dir);
            app.state::<recall::RecallState>()
                .prepare_startup(&app_data_dir);
            // Register before building the window. UI readiness schedules background warmup;
            // an earlier Recall request initializes on demand after file recovery releases admission.
            let recall_app = app.app_handle().clone();
            app.listen("frontend-ready", move |_| {
                recall::schedule_startup_warmup(recall_app.clone(), true);
            });
            log::info!("[Recall] 初始化已延后至界面显示后");

            // 打印启动元数据
            let package_info = app.package_info();
            log::info!("========================================");
            log::info!("🚀 应用启动: {}", package_info.name);
            log::info!("📦 版本: v{}", package_info.version);
            log::info!(
                "🖥️  系统: {} ({})",
                std::env::consts::OS,
                std::env::consts::ARCH
            );
            log::info!("⏰ 时间: {}", now_formatted);
            log::info!("========================================");
            // 更新应用状态
            if let Some(state) = app.try_state::<AppState>() {
                if let Ok(mut minimize_to_tray_state) = state.minimize_to_tray.lock() {
                    *minimize_to_tray_state = minimize_to_tray;
                }
            }
            // 性能 runner 使用可见但不激活的窗口，保留真实合成路径，同时不抢前台焦点。
            let perf_background_mode = cfg!(all(
                target_os = "windows",
                any(debug_assertions, feature = "perf-instrumentation")
            )) && std::env::var("AIO_PERF_BACKGROUND").as_deref() == Ok("1");
            let main_url = if perf_background_mode {
                tauri::WebviewUrl::App("index.html?aio-perf-background=1".into())
            } else {
                tauri::WebviewUrl::App("index.html".into())
            };

            // 创建主窗口
            let mut win_builder = tauri::WebviewWindowBuilder::new(app, "main", main_url)
            .title(if cfg!(debug_assertions) { "AIO Hub (Dev)" } else { "AIO Hub" })
            .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36")
            .min_inner_size(360.0, 112.0);

            #[cfg(all(
                target_os = "windows",
                any(debug_assertions, feature = "perf-instrumentation")
            ))]
            if let Ok(arguments) = std::env::var("AIO_WEBVIEW2_ADDITIONAL_BROWSER_ARGS") {
                if !arguments.trim().is_empty() {
                    win_builder = win_builder.additional_browser_args(&arguments);
                    log::info!("[WEBVIEW] 已启用受控 WebView2 验收参数");
                }
            }

            if disable_drag_drop {
                win_builder = win_builder.disable_drag_drop_handler();
            }
            // 普通启动保持隐藏，前端 mount 后再显示；性能模式直接以不激活方式显示，
            // 前端会识别 query 参数并跳过 show()，避免抢占用户当前焦点。
            win_builder = if perf_background_mode {
                win_builder.visible(true).focused(false)
            } else {
                win_builder.visible(false)
            };

            // 如果有保存的窗口配置，直接在创建时应用尺寸和最大化状态
            if let Some(ref config) = main_window_config {
                win_builder = win_builder.inner_size(config.width, config.height);
                if config.maximized {
                    win_builder = win_builder.maximized(true);
                }
            } else {
                win_builder = win_builder.inner_size(1280.0, 768.0);
            }

            // 开发模式下使用特殊的窗口图标
            #[cfg(debug_assertions)]
            {
                let icon_bytes = include_bytes!("../icons/icon-dev.png");
                if let Ok(icon) = Image::from_bytes(icon_bytes) {
                    win_builder = win_builder.icon(icon).expect("Failed to set window icon");
                }
            }

            // 根据不同平台应用不同的窗口样式
            #[cfg(target_os = "macos")]
            {
                win_builder = win_builder
                    .title_bar_style(tauri::TitleBarStyle::Transparent)
                    .hidden_title(true);
            }

            #[cfg(not(target_os = "macos"))]
            {
                win_builder = win_builder.decorations(false).transparent(true);
            }

            let main_window = commands::dev_control::configure_webview(win_builder, app.config()).build()?;

            frontend_monitor::start_frontend_monitor(app.app_handle().clone());

            // 如果有保存的配置，用物理坐标精确设置位置（窗口仍隐藏，由前端 show）
            if let Some(ref config) = main_window_config {
                use tauri::PhysicalPosition;
                let _ = main_window.set_position(PhysicalPosition::new(config.x, config.y));
            }

            // 在启动时应用窗口特效和阴影，避免前端加载延迟导致的闪烁
            let (enable_effects, effect_type, show_shadow) = window_effects_config;
            if enable_effects && effect_type != "none" {
                let window_clone = main_window.as_ref().window().clone();
                let effect_clone = effect_type.clone();
                tauri::async_runtime::spawn(async move {
                    if let Err(e) = apply_window_effect(window_clone, &effect_clone).await {
                        log::error!("[WINDOW_EFFECT] 启动时应用特效失败: {}", e);
                    }
                });
            }

            // 应用阴影设置
            if let Err(e) = main_window.set_shadow(show_shadow) {
                log::error!("[WINDOW_SHADOW] 启动时设置阴影失败: {}", e);
            }


            // 确保窗口显示在任务栏
            main_window
                .set_skip_taskbar(false)
                .expect("Failed to set skip taskbar");

            // Linux 运行时白屏检测：如果前端 15 秒内未发送 ready 信号，注入诊断提示
            #[cfg(target_os = "linux")]
            {
                let app_handle_for_watchdog = app.app_handle().clone();
                let frontend_ready = Arc::new(std::sync::atomic::AtomicBool::new(false));
                let frontend_ready_clone = frontend_ready.clone();

                // 监听前端 ready 事件
                let app_handle_listen = app.app_handle().clone();
                app_handle_listen.listen("frontend-ready", move |_| {
                    frontend_ready_clone.store(true, std::sync::atomic::Ordering::SeqCst);
                    log::info!("[WebKit 监控] 前端已就绪，白屏检测通过");
                });

                // 启动超时检测任务
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_secs(15)).await;

                    if !frontend_ready.load(std::sync::atomic::Ordering::SeqCst) {
                        log::warn!("[WebKit 监控] 前端 15 秒内未响应，疑似白屏");

                        // 尝试向主窗口注入诊断提示
                        if let Some(window) = app_handle_for_watchdog.get_webview_window("main") {
                            let diagnostic_js = r#"
                                (function() {
                                    if (document.getElementById('webkit-diagnostic-overlay')) return;
                                    var overlay = document.createElement('div');
                                    overlay.id = 'webkit-diagnostic-overlay';
                                    overlay.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,0.9);color:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center;z-index:999999;font-family:system-ui,sans-serif;padding:40px;text-align:center;';
                                    overlay.innerHTML = '<h2 style="color:#f56c6c;margin-bottom:16px;">⚠️ 界面加载超时</h2>'
                                        + '<p style="color:#ccc;max-width:500px;line-height:1.6;">AIO Hub 的前端界面未能在预期时间内加载完成。这通常是由于 WebKitGTK 兼容性问题导致的。</p>'
                                        + '<div style="background:#1a1a2e;border-radius:8px;padding:16px;margin:20px 0;text-align:left;max-width:500px;width:100%;">'
                                        + '<p style="color:#909399;font-size:12px;margin:0 0 8px;">建议尝试：</p>'
                                        + '<code style="color:#67c23a;font-size:13px;display:block;margin:4px 0;">./aiohub --diagnose</code>'
                                        + '</div>'
                                        + '<p style="color:#909399;font-size:12px;">如需帮助，请运行 <code style="color:#409eff;">--diagnose</code> 并将输出附在 GitHub Issue 中</p>'
                                        + '<button onclick="this.parentElement.remove()" style="margin-top:16px;background:#409eff;color:#fff;border:none;padding:8px 20px;border-radius:6px;cursor:pointer;font-size:14px;">关闭提示</button>';
                                    document.body.appendChild(overlay);
                                })();
                            "#;
                            let _ = window.eval(diagnostic_js);
                        }
                    }
                });
            }

            // 只在配置启用时创建系统托盘
            if show_tray_icon {
                create_system_tray(app)?;
            }

            // 初始化全局鼠标监听器（用于基于 rdev 的拖拽, 仅在非 macOS 上启用）
            #[cfg(not(target_os = "macos"))]
            init_global_mouse_listener();

            // 启动时清理过期临时文件（超过 24 小时）
            commands::temp_files::cleanup_expired_temp_files(app.app_handle());

            Ok(())
        })
        // 窗口事件处理
        .on_window_event(handle_global_window_event)
        .build(context)
        .expect("error while building tauri application");

    app.run(|app_handle, event| {
        #[cfg(windows)]
        if matches!(event, tauri::RunEvent::Exit) {
            data_migration::start_successor(app_handle);
        }
        #[cfg(desktop)]
        if let tauri::RunEvent::ExitRequested { api, code, .. } = event {
            if code == Some(0) {
                match commands::comfy_editor::close_for_quit(app_handle) {
                    Ok(false) => {}
                    pending => {
                        api.prevent_exit();
                        if let Err(error) = pending {
                            log::warn!("请求关闭 ComfyUI 编辑器失败: {error}");
                        }
                        return;
                    }
                }
            }
            let state = app_handle.state::<commands::background_runtime::BackgroundJsRuntimeState>();
            if state.defer_exit(app_handle.clone(), code.unwrap_or(0)) { api.prevent_exit(); }
        }
        #[cfg(not(desktop))]
        let _ = (app_handle, event);
    });

    // 正常退出时强制提交最后一批记录；错误记录和文件切换期间也会同步数据。
    log::logger().flush();
}
