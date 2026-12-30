// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
//! Main-window-owned, single-document preview surfaces. Never resolve a caller's ID as a window label.
use tauri::WebviewWindow;

pub(crate) fn is_page(label: &str) -> bool {
    label.starts_with("visual-preview-")
}

#[cfg(windows)]
pub(crate) use native::{capture_viewport, check_asset};

pub(crate) fn allows(message: &tauri::ipc::InvokeMessage<tauri::Wry>) -> bool {
    #[cfg(windows)]
    if let tauri::ipc::InvokeBody::Json(body) = message.payload() {
        return native::allows(message.webview_ref().label(), message.command(), body);
    }
    let _ = message;
    false
}

fn check_owner(window: &WebviewWindow, id: &str) -> Result<(), String> {
    if window.label() != "main" {
        return Err("仅主窗口可以管理预览视口".into());
    }
    if id.len() != 36 || uuid::Uuid::parse_str(id).is_err() {
        return Err("预览 ID 无效".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn open_visual_preview(
    window: WebviewWindow,
    id: String,
    width: u32,
    height: u32,
) -> Result<(), String> {
    check_owner(&window, &id)?;
    if !(1..=8192).contains(&width) || !(1..=8192).contains(&height) || width * height > 4096 * 4096
    {
        return Err("预览尺寸无效，请将宽高限制在 1 至 8192，总面积控制在 4096 × 4096 以内".into());
    }
    #[cfg(windows)]
    return native::open(window, id, width, height).await;
    #[cfg(not(windows))]
    Err("此平台暂不支持离屏预览".into())
}

#[tauri::command]
pub async fn capture_visual_preview(window: WebviewWindow, id: String) -> Result<String, String> {
    check_owner(&window, &id)?;
    #[cfg(windows)]
    return native::capture(&id).await;
    #[cfg(not(windows))]
    Err("此平台暂不支持离屏预览".into())
}

#[tauri::command]
pub async fn close_visual_preview(window: WebviewWindow, id: String) -> Result<(), String> {
    check_owner(&window, &id)?;
    #[cfg(windows)]
    native::close(&id, None)?;
    Ok(())
}

pub(crate) fn close_all() {
    #[cfg(windows)]
    native::close_all();
}

#[cfg(windows)]
mod native {
    use base64::{engine::general_purpose::STANDARD, Engine};
    use serde_json::{json, Value};
    use std::{
        collections::HashMap,
        sync::{
            atomic::{AtomicBool, Ordering},
            Arc, LazyLock, Mutex, OnceLock,
        },
        time::Duration,
    };
    use tauri::{
        webview::{NewWindowResponse, PageLoadEvent},
        Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    };
    use tokio::{sync::oneshot, time::timeout};
    use tokio_util::sync::CancellationToken;
    use url::Url;
    use webview2_com::{
        CallDevToolsProtocolMethodCompletedHandler, Microsoft::Web::WebView2::Win32::*,
        PermissionRequestedEventHandler,
    };
    use windows_core61::{Interface, HSTRING};

    static ACTIVE: LazyLock<Mutex<HashMap<String, Arc<Preview>>>> = LazyLock::new(Default::default);
    const CLOSED: &str = "预览视口已关闭";
    pub(super) struct Preview {
        label: String,
        canvas: OnceLock<String>,
        url: Url,
        width: u32,
        height: u32,
        stopped: CancellationToken,
        ready: OnceLock<WebviewWindow>,
    }

    fn by_label(label: &str) -> Option<Arc<Preview>> {
        ACTIVE
            .lock()
            .unwrap()
            .values()
            .find(|p| p.label == label)
            .cloned()
    }

    // Only the fixed shell receives the invoke bridge. Bind its asset root to the first
    // canvas snapshot, before the sandboxed document or any project script is created.
    pub(super) fn allows(label: &str, command: &str, body: &Value) -> bool {
        let Some(p) = by_label(label) else {
            return false;
        };
        match command {
            "get_app_config_dir"
            | "get_system_fonts"
            | "append_app_log"
            | "background_runtime_start" => return true,
            "background_runtime_call" => (),
            _ => return false,
        }
        let call = &body["payload"];
        let method = body["method"].as_str();
        if method == Some("tools.getTask") {
            return p.canvas.get().is_some();
        }
        if call["toolId"] != "web-canvas" {
            return false;
        }
        let canvas = call["args"]["canvasId"].as_str();
        match (method, call["method"].as_str()) {
            (Some("tools.query"), Some("canvas_file_state")) => {
                let Some(id) = canvas else {
                    return false;
                };
                id.starts_with("cp_")
                    && id.len() == 18
                    && id
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
                    && p.canvas.get_or_init(|| id.to_string()) == id
            }
            (Some("tools.query"), Some("inspect_canvas_file"))
            | (Some("tools.submit"), Some("begin_canvas_preview")) => {
                canvas.is_some() && canvas == p.canvas.get().map(String::as_str)
            }
            (Some("tools.submit"), Some("report_canvas_runtime_error")) => p.canvas.get().is_some(),
            _ => false,
        }
    }

    pub(crate) fn check_asset(
        context: tauri::UriSchemeContext<'_, tauri::Wry>,
        request: tauri::http::Request<Vec<u8>>,
    ) -> tauri::http::Response<Vec<u8>> {
        let allowed = by_label(context.webview_label()).is_some_and(|preview| {
            let Some(id) = preview.canvas.get() else {
                return false;
            };
            let root = crate::get_app_data_dir(context.app_handle().config())
                .join("canvases/projects")
                .join(id);
            project_asset(&root, request.uri().path())
        });
        tauri::http::Response::builder()
            .status(if allowed { 204 } else { 403 })
            .body(Vec::new())
            .unwrap()
    }

    fn project_asset(root: &std::path::Path, uri_path: &str) -> bool {
        let Some(raw) = uri_path.strip_prefix('/') else {
            return false;
        };
        let Ok(decoded) = urlencoding::decode(raw) else {
            return false;
        };
        let path = std::path::Path::new(decoded.as_ref());
        let Ok(relative) = path.strip_prefix(root) else {
            return false;
        };
        if relative.iter().any(|part| {
            let name = part.to_string_lossy();
            name.contains(':')
                || name.ends_with(['.', ' '])
                || name.eq_ignore_ascii_case(".git")
                || name.eq_ignore_ascii_case(".canvas.json")
        }) {
            return false;
        }
        // Reject junctions or symlinks that leave the project before Tauri opens the file.
        matches!((path.canonicalize(), root.canonicalize()), (Ok(file), Ok(dir)) if file.starts_with(&dir))
    }

    pub(super) fn close(id: &str, expected: Option<&Arc<Preview>>) -> Result<(), String> {
        // A delayed callback must never close a replacement with the same request ID.
        let mut active = ACTIVE.lock().unwrap();
        if expected.is_some_and(|p| !active.get(id).is_some_and(|item| Arc::ptr_eq(item, p))) {
            return Ok(());
        }
        if let Some(p) = active.remove(id) {
            p.stopped.cancel();
            drop(active);
            if let Some(window) = p.ready.get() {
                window.destroy().map_err(|e| e.to_string())?;
            }
        }
        Ok(())
    }

    pub(super) fn close_all() {
        let previews = ACTIVE.lock().unwrap().clone();
        for (id, p) in previews {
            let _ = close(&id, Some(&p));
        }
    }

    pub(super) async fn open(
        owner: WebviewWindow,
        id: String,
        width: u32,
        height: u32,
    ) -> Result<(), String> {
        let base = if tauri::is_dev() {
            owner
                .app_handle()
                .config()
                .build
                .dev_url
                .clone()
                .ok_or("缺少开发服务器地址")?
        } else {
            Url::parse("http://tauri.localhost").unwrap()
        };
        let url = base
            .join(&format!("/visual-preview.html?id={id}"))
            .map_err(|e| e.to_string())?;
        let p = Arc::new(Preview {
            label: format!("visual-preview-{}", uuid::Uuid::new_v4()),
            canvas: OnceLock::new(),
            url,
            width,
            height,
            stopped: CancellationToken::new(),
            ready: OnceLock::new(),
        });
        {
            let mut active = ACTIVE.lock().unwrap();
            if active.contains_key(&id) {
                return Err("预览视口已存在".into());
            }
            active.insert(id.clone(), p.clone());
        }
        let result = create(&owner, &p).await;
        if result.is_err() {
            let _ = close(&id, Some(&p));
        }
        result
    }

    async fn create(owner: &WebviewWindow, p: &Preview) -> Result<(), String> {
        let app = owner.app_handle();
        let target = p.url.clone();
        let started = AtomicBool::new(false);
        let (loaded, load) = oneshot::channel();
        let loaded = Mutex::new(Some(loaded));
        let expected = p.url.clone();
        // Configure mute, permissions and the CSS grid on a blank document first. The
        // HWND stays hidden throughout, including when WebView2 is asked to paint.
        let builder = WebviewWindowBuilder::new(
            app,
            &p.label,
            WebviewUrl::External(Url::parse("about:blank").unwrap()),
        )
        .owner(owner)
        .map_err(|e| e.to_string())?
        .visible(false)
        .focused(false)
        .focusable(false)
        .skip_taskbar(true)
        .decorations(false)
        .shadow(false)
        .resizable(false)
        .devtools(false)
        .inner_size(p.width as f64, p.height as f64)
        .disable_drag_drop_handler()
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_download(|_, _| false)
        .on_navigation(move |url| {
            if url.as_str() == "about:blank" {
                return !started.load(Ordering::SeqCst);
            }
            *url == target && !started.swap(true, Ordering::SeqCst)
        })
        .on_page_load(move |_, payload| {
            if payload.url() == &expected && matches!(payload.event(), PageLoadEvent::Finished) {
                if let Some(sender) = loaded.lock().unwrap().take() {
                    let _ = sender.send(());
                }
            }
        });
        let window = crate::commands::dev_control::configure_webview(builder, app.config())
            .build()
            .map_err(|e| e.to_string())?;
        let initialize =
            async {
                configure(&window).await?;
                cdp(&window, "Emulation.setDeviceMetricsOverride", json!({
                "width": p.width, "height": p.height, "deviceScaleFactor": 1, "mobile": false
            })).await?;
                cdp(
                    &window,
                    "Emulation.setFocusEmulationEnabled",
                    json!({"enabled":true}),
                )
                .await?;
                window.navigate(p.url.clone()).map_err(|e| e.to_string())?;
                load.await.map_err(|_| CLOSED.to_string())
            };
        let result = tokio::select! {
            biased;
            _ = p.stopped.cancelled() => Err(CLOSED.to_string()),
            result = timeout(Duration::from_secs(15), initialize) => result.unwrap_or_else(|_| Err("预览页面加载超时".into())),
        };
        // Serialize handoff with close: cancellation during build also owns the late window.
        let active = ACTIVE.lock().unwrap();
        if result.is_ok() && !p.stopped.is_cancelled() {
            let _ = p.ready.set(window);
            return Ok(());
        }
        drop(active);
        let _ = window.destroy();
        result?;
        Err(CLOSED.into())
    }

    async fn configure(window: &WebviewWindow) -> Result<(), String> {
        let (send, recv) = oneshot::channel();
        window
            .with_webview(move |view| {
                // WebView2 COM interfaces never leave the UI thread.
                let result = (|| unsafe {
                    let controller = view.controller();
                    let core = controller.CoreWebView2()?;
                    core.cast::<ICoreWebView2_8>()?.SetIsMuted(true)?;
                    let settings = core.Settings()?;
                    settings.SetAreHostObjectsAllowed(false)?;
                    settings.SetIsWebMessageEnabled(false)?;
                    settings.SetAreDefaultScriptDialogsEnabled(false)?;
                    settings.SetIsZoomControlEnabled(false)?;
                    let mut token = 0;
                    core.add_PermissionRequested(
                        &PermissionRequestedEventHandler::create(Box::new(|_, args| {
                            if let Some(args) = args {
                                args.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)?;
                            }
                            Ok(())
                        })),
                        &mut token,
                    )?;
                    let scale = controller.cast::<ICoreWebView2Controller3>()?;
                    scale.SetShouldDetectMonitorScaleChanges(false)?;
                    scale.SetRasterizationScale(1.0)?;
                    controller.SetZoomFactor(1.0)?;
                    controller.SetIsVisible(true)
                })();
                let _ = send.send(result);
            })
            .map_err(|e| e.to_string())?;
        recv.await
            .map_err(|_| CLOSED)?
            .map_err(|e| format!("无法初始化 WebView2 离屏预览，请更新运行时：{e}"))
    }

    // A private, per-controller compositor API. No debugging port or script/target from IPC.
    async fn cdp(
        window: &WebviewWindow,
        method: &'static str,
        params: Value,
    ) -> Result<Value, String> {
        let (send, recv) = oneshot::channel();
        window
            .with_webview(move |view| unsafe {
                let callback = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                    move |status, response| {
                        let _ = send.send(status.map(|_| response));
                        Ok(())
                    },
                ));
                if let Ok(core) = view.controller().CoreWebView2() {
                    let _ = core.CallDevToolsProtocolMethod(
                        &HSTRING::from(method),
                        &HSTRING::from(params.to_string()),
                        &callback,
                    );
                }
            })
            .map_err(|e| e.to_string())?;
        let response = recv
            .await
            .map_err(|_| CLOSED)?
            .map_err(|e| format!("WebView2 离屏渲染失败：{e}"))?;
        serde_json::from_str(&response).map_err(|_| "无法读取 WebView2 渲染结果".into())
    }

    pub(super) async fn capture(id: &str) -> Result<String, String> {
        let p = ACTIVE.lock().unwrap().get(id).cloned().ok_or(CLOSED)?;
        let window = p.ready.get().ok_or("预览视口尚未就绪")?;
        let result = tokio::select! {
            biased;
            _ = p.stopped.cancelled() => Err(CLOSED.to_string()),
            result = timeout(Duration::from_secs(6), screenshot(window, &p)) => result.unwrap_or_else(|_| Err("预览截图超时，请重试".into())),
        };
        if result.is_err() {
            let _ = close(id, Some(&p));
        }
        result
    }

    async fn screenshot(window: &WebviewWindow, p: &Preview) -> Result<String, String> {
        // Give layout and child-frame compositing a paint boundary, but still try the
        // current surface if a background animation clock stalls.
        let paint = cdp(
            window,
            "Runtime.evaluate",
            json!({
                "expression":"new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))",
                "awaitPromise":true
            }),
        );
        let _ = timeout(Duration::from_millis(500), paint).await;
        if window.url().map_err(|e| e.to_string())? != p.url {
            return Err("预览页面已切换".into());
        }
        let data = capture_viewport(window).await?;
        let header = data
            .get(..32)
            .and_then(|s| STANDARD.decode(s).ok())
            .ok_or("无法读取预览图片")?;
        if !header.starts_with(b"\x89PNG\r\n\x1a\n")
            || header.get(16..20) != Some(&p.width.to_be_bytes())
            || header.get(20..24) != Some(&p.height.to_be_bytes())
        {
            return Err("未取得完整预览画面，请调整尺寸后重试".into());
        }
        Ok(format!("data:image/png;base64,{data}"))
    }

    pub(crate) async fn capture_viewport(window: &WebviewWindow) -> Result<String, String> {
        let image = cdp(
            window,
            "Page.captureScreenshot",
            json!({"format":"png","fromSurface":true,"captureBeyondViewport":false}),
        )
        .await?;
        image["data"]
            .as_str()
            .map(str::to_owned)
            .ok_or_else(|| "WebView2 未返回画面".into())
    }
}
