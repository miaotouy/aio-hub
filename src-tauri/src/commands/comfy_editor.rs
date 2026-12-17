//! An editor keeps its configured identity across login redirects and connection renames.
use super::web_panel::{self, WebPanel};
use serde_json::json;
use std::{
    collections::HashMap,
    sync::{LazyLock, Mutex},
    time::Duration,
};
use tauri::{
    webview::{PageLoadEvent, PageLoadPayload},
    AppHandle, Emitter, Manager, WebviewWindow, WindowEvent,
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

const INSTALL: &str = include_str!("../../../src/platform/browser/comfy-publish.js");
const SIGNAL: &str = "https://aiohub.invalid/comfy-publish/";
const MAX_CONTENT: usize = 4 * 1024 * 1024;

#[derive(Clone)]
struct PublishGrant {
    api_base_url: String,
    connection_id: String,
    entry: Url,
    token: String,
    enabled: bool,
}

// The label binds the original connection and full configured URL. A new
// document or another enable request invalidates even an in-flight evaluation.
static GRANTS: LazyLock<Mutex<HashMap<String, PublishGrant>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn at_entry(editor: &WebviewWindow, entry: &Url) -> bool {
    editor.url().is_ok_and(|url| {
        web_panel::allowed(&url)
            && url.origin() == entry.origin()
            && url.path().trim_end_matches('/') == entry.path().trim_end_matches('/')
            && url.query().is_none()
            && url.fragment().is_none()
    })
}

async fn evaluate(editor: &WebviewWindow, script: String) -> Option<String> {
    let (send, mut receive) = tokio::sync::mpsc::channel(1);
    editor
        .eval_with_callback(script, move |value| {
            let _ = send.try_send(value);
        })
        .ok()?;
    // A navigation can discard the callback.
    tokio::time::timeout(Duration::from_secs(8), receive.recv())
        .await
        .ok()?
}

#[tauri::command]
pub async fn enable_comfy_publish(
    window: WebviewWindow,
    api_base_url: String,
    connection_id: String,
    url: String,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("请从主窗口启用 AIO 工具栏".into());
    }
    let connection_id = connection_id.trim();
    let entry = editor_url(&url)?;
    let label = editor_label(connection_id, &entry);
    let editor = window
        .get_webview_window(&label)
        .ok_or("请先打开此连接的 ComfyUI 编辑器")?;
    if !at_entry(&editor, &entry) {
        return Err("请先回到此连接的 ComfyUI 编辑页".into());
    }
    let token = uuid::Uuid::new_v4().to_string();
    let script = format!(
        "(() => {{\n{}\nreturn installComfyPublish({}, {});\n}})()",
        INSTALL.replacen("export default ", "", 1),
        json!(entry.as_str()),
        json!(token),
    );
    GRANTS.lock().unwrap().insert(
        label.clone(),
        PublishGrant {
            api_base_url,
            connection_id: connection_id.to_owned(),
            entry: entry.clone(),
            token: token.clone(),
            enabled: false,
        },
    );
    let installed = evaluate(&editor, script).await.as_deref() == Some("true");
    let current = at_entry(&editor, &entry);
    {
        let mut grants = GRANTS.lock().unwrap();
        let grant = grants
            .get_mut(&label)
            .filter(|grant| grant.token == token)
            .ok_or("编辑页已变更，请重新启用 AIO 工具栏")?;
        if !installed || !current {
            grants.remove(&label);
            return Err("请先打开兼容的 ComfyUI 编辑页，等画布加载完成后重试".into());
        }
        grant.enabled = true;
    }
    web_panel::activate(&editor).map_err(|_| "无法激活 ComfyUI 编辑器".into())
}

pub(super) fn on_publish_signal(app: &AppHandle, label: &str, url: &Url) {
    let Some(token) = url.as_str().strip_prefix(SIGNAL) else {
        return;
    };
    let Some(grant) = GRANTS
        .lock()
        .unwrap()
        .get(label)
        .filter(|grant| grant.enabled && token == grant.token)
        .cloned()
    else {
        return;
    };
    let app = app.clone();
    let label = label.to_owned();
    tauri::async_runtime::spawn(async move {
        let Some(editor) = app.get_webview_window(&label) else {
            return;
        };
        if !at_entry(&editor, &grant.entry) {
            return;
        }
        let key = json!(format!("__aioPublish_{}", grant.token));
        let script = format!("globalThis[{key}]?.() ?? null");
        let Some(content) = evaluate(&editor, script)
            .await
            .and_then(|value| serde_json::from_str::<String>(&value).ok())
        else {
            return;
        };
        if content.is_empty()
            || content.len() > MAX_CONTENT
            || !at_entry(&editor, &grant.entry)
            || GRANTS
                .lock()
                .unwrap()
                .get(&label)
                .is_none_or(|g| g.token != grant.token)
        {
            return;
        }
        if let Some(main) = app.get_webview_window("main") {
            let mut payload = json!({
                "connectionId": grant.connection_id,
                "editorUrl": grant.entry.as_str(),
            });
            let event = if let Some(receipts) = content.strip_prefix("outputs:") {
                if content.len() > 16384 {
                    return;
                }
                payload["sourceApiBaseUrl"] = json!(grant.api_base_url);
                payload["content"] = json!(receipts);
                "comfyui:outputs"
            } else if content.len() < 80 && content.starts_with(&format!("pick:{}:", grant.token)) {
                payload["requestId"] = json!(content);
                "comfyui:pick-image"
            } else {
                payload["content"] = json!(content);
                "comfyui:publish"
            };
            if app.emit_to("main", event, payload).is_ok() {
                let _ = web_panel::activate(&main);
            }
        }
    });
}

#[tauri::command]
pub async fn comfy_editor_image(
    window: WebviewWindow,
    connection_id: String,
    editor_url: String,
    request_id: String,
    filename: Option<String>,
) -> Result<bool, String> {
    if window.label() != "main" {
        return Ok(false);
    }
    let entry = self::editor_url(&editor_url)?;
    let label = editor_label(&connection_id, &entry);
    let Some(grant) = GRANTS.lock().unwrap().get(&label).cloned() else {
        return Ok(false);
    };
    let Some(editor) = window.get_webview_window(&label) else {
        return Ok(false);
    };
    if !grant.enabled
        || !request_id.starts_with(&format!("pick:{}:", grant.token))
        || !at_entry(&editor, &entry)
    {
        return Ok(false);
    }
    let key = json!(format!("__aioPublish_{}", grant.token));
    let script = format!(
        "globalThis[{key}]?.image?.({}, {}) ?? false",
        json!(request_id),
        json!(filename)
    );
    if evaluate(&editor, script).await.as_deref() != Some("true")
        || !at_entry(&editor, &entry)
        || GRANTS
            .lock()
            .unwrap()
            .get(&label)
            .is_none_or(|g| g.token != grant.token)
    {
        return Ok(false);
    }
    if filename.is_some_and(|name| !name.is_empty()) {
        let _ = web_panel::activate(&editor);
    }
    Ok(true)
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
    if matches!(event, WindowEvent::Destroyed) {
        GRANTS.lock().unwrap().remove(window.label());
    }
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
        GRANTS.lock().unwrap().remove(window.label());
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
