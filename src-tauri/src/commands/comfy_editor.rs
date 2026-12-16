//! An editor keeps its configured identity across login redirects and connection renames.
use super::web_panel::{self, WebPanel};
use std::sync::LazyLock;
use tauri::{
    webview::{PageLoadEvent, PageLoadPayload},
    AppHandle, Manager, WebviewWindow, WindowEvent,
};
use url::Url;

const PREFIX: &str = "comfy-editor-";

pub(crate) fn is_page(label: &str) -> bool {
    label.starts_with(PREFIX)
}

fn editor_label(connection_id: &str, target: &Url) -> String {
    let mut hash = blake3::Hasher::new();
    hash.update(connection_id.as_bytes());
    hash.update(&[0]);
    hash.update(target.as_str().as_bytes());
    format!("{PREFIX}{}", hash.finalize().to_hex())
}

fn editor_url(value: &str) -> Result<Url, String> {
    let value = value.trim();
    let url = Url::parse(value).map_err(|_| "ComfyUI 编辑器地址无效")?;
    if !value
        .get(url.scheme().len()..)
        .is_some_and(|tail| tail.starts_with("://"))
        || !web_panel::allowed(&url)
    {
        return Err("请填写完整的 ComfyUI 编辑器网址（HTTP 或 HTTPS）".into());
    }
    if url.query().is_some() || url.fragment().is_some() {
        return Err("编辑器网址请只填写服务地址和路径".into());
    }
    Ok(url)
}

#[tauri::command]
pub async fn open_comfy_editor_window(
    app: AppHandle,
    connection_id: String,
    url: String,
    name: String,
) -> Result<(), String> {
    let connection_id = connection_id.trim();
    let name = name.trim();
    if connection_id.is_empty() || name.is_empty() {
        return Err("请选择 ComfyUI 连接".into());
    }
    let target = editor_url(&url)?;
    let label = editor_label(connection_id, &target);
    WebPanel::Editor
        .open(app, label, format!("ComfyUI · {name} · AIO Hub"), target)
        .await
}

// Tauri's default close destroys the WebView without asking the page. A native
// navigation runs beforeunload; only a committed departure can close the window.
fn exit_marker() -> Url {
    let mut url = Url::parse("about:blank").unwrap();
    url.set_fragment(Some(&uuid::Uuid::new_v4().to_string()));
    url
}
static CLOSE: LazyLock<Url> = LazyLock::new(exit_marker);
static QUIT: LazyLock<Url> = LazyLock::new(exit_marker);

pub(super) fn allow_navigation(url: &Url) -> bool {
    web_panel::allowed(url) || url == &*CLOSE || url == &*QUIT
}

pub(crate) fn handle_event(window: &tauri::Window, event: &WindowEvent) {
    if let WindowEvent::CloseRequested { api, .. } = event {
        api.prevent_close();
        if let Some(editor) = window.get_webview_window(window.label()) {
            if let Err(error) = editor.navigate(CLOSE.clone()) {
                log::warn!("请求编辑器离页失败: {error}");
            }
        }
    }
}

// Ask one editor at a time, before sidecars or the background runtime stop.
// Cancelling a prompt simply leaves the current document and the app running.
pub(crate) fn close_for_quit(app: &AppHandle) -> tauri::Result<bool> {
    let Some((_, window)) = app
        .webview_windows()
        .into_iter()
        .find(|(label, _)| is_page(label))
    else {
        return Ok(false);
    };
    web_panel::activate(&window)?;
    window.navigate(QUIT.clone())?;
    Ok(true)
}

pub(super) fn on_page_load(window: WebviewWindow, payload: PageLoadPayload<'_>) {
    if !matches!(payload.event(), PageLoadEvent::Finished) {
        return;
    }
    if payload.url() == &*QUIT {
        let app = window.app_handle().clone();
        window.on_window_event(move |event| {
            if matches!(event, WindowEvent::Destroyed) {
                app.exit(0);
            }
        });
    } else if payload.url() != &*CLOSE {
        return;
    }
    if let Err(error) = window.destroy() {
        log::warn!("关闭编辑器窗口失败: {error}");
    }
}
