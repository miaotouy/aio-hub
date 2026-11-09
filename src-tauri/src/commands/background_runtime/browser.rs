//! Unprivileged native pages for the Bun-owned web task scope.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};
use tokio::sync::{oneshot, watch};
use tokio_util::sync::CancellationToken;
#[path = "browser/native.rs"]
mod native;
const PREFIX: &str = "managed-browser-";
pub(crate) fn is_page(label: &str) -> bool {
    label.starts_with(PREFIX)
}
pub(super) fn supported() -> bool {
    cfg!(any(windows, target_os = "linux"))
}
#[derive(Clone, Copy, Debug)]
pub(super) enum Failure {
    Invalid,
    Busy,
    Cancelled,
    Timeout,
    Load,
    Actions,
    Result,
    Cleanup,
    Unavailable,
}
impl Failure {
    fn public(self) -> (&'static str, &'static str) {
        match self {
            Self::Invalid => ("BROWSER_INVALID_REQUEST", "网页浏览参数无效"),
            Self::Busy => ("BROWSER_BUSY", "网页浏览任务较多，请稍后重试"),
            Self::Cancelled => ("BROWSER_CANCELLED", "网页浏览已取消"),
            Self::Timeout => ("BROWSER_TIMEOUT", "网页浏览超时，请调整等待条件后重试"),
            Self::Load => ("BROWSER_LOAD_FAILED", "网页加载失败，请检查网络与地址"),
            Self::Actions => (
                "BROWSER_ACTION_FAILED",
                "网页动作或等待条件执行失败，请检查配方",
            ),
            Self::Result => ("BROWSER_RESULT_INVALID", "网页浏览结果无效或过大"),
            Self::Cleanup => ("BROWSER_CLEANUP_FAILED", "网页浏览资源释放失败，请重启应用"),
            Self::Unavailable => ("BROWSER_UNAVAILABLE", "当前宿主的受管浏览器尚未连接"),
        }
    }
}
pub(super) fn response(id: u64, result: Result<Value, Failure>) -> Value {
    match result {
        Ok(result) => json!({"type":"host-response","id":id,"ok":true,"result":result}),
        Err(error) => {
            let (code, message) = error.public();
            json!({"type":"host-response","id":id,"ok":false,"error":{"code":code,"message":message}})
        }
    }
}
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    id: String,
    url: String,
    script: String,
    result_key: String,
    timeout_ms: u64,
}
fn uuid(value: &str) -> bool {
    value.len() == 36
        && uuid::Uuid::parse_str(value).is_ok()
        && value
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c) || c == b'-')
}
fn remote(url: &url::Url) -> bool {
    matches!(url.scheme(), "http" | "https")
        && url.username().is_empty()
        && url.password().is_none()
}
impl Request {
    fn parse(value: Value) -> Result<Self, Failure> {
        let v: Self = serde_json::from_value(value).map_err(|_| Failure::Invalid)?;
        let key = v
            .result_key
            .strip_prefix("__aioCapture_")
            .ok_or(Failure::Invalid)?;
        if !uuid(&v.id)
            || key.len() != 32
            || !key
                .bytes()
                .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
            || v.url.len() > 16384
            || v.script.len() > 256 * 1024
            || !(1..=120000).contains(&v.timeout_ms)
        {
            return Err(Failure::Invalid);
        }
        let url = url::Url::parse(&v.url).map_err(|_| Failure::Invalid)?;
        let host = url
            .host_str()
            .and_then(|h| h.strip_suffix(".localhost"))
            .ok_or(Failure::Invalid)?;
        let target = url
            .query_pairs()
            .find(|(k, _)| k == "url")
            .and_then(|(_, v)| url::Url::parse(&v).ok())
            .ok_or(Failure::Invalid)?;
        if !remote(&url)
            || url.scheme() != "http"
            || url.port().is_none()
            || url.path() != "/proxy"
            || host.len() != 32
            || !host
                .bytes()
                .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
            || !remote(&target)
        {
            return Err(Failure::Invalid);
        }
        Ok(v)
    }
}
#[derive(Serialize, Deserialize)]
struct Captured {
    html: String,
    title: String,
    url: String,
}
impl Captured {
    fn parse(value: Value) -> Result<Self, Failure> {
        let v: Self = serde_json::from_value(value).map_err(|_| Failure::Result)?;
        let url = url::Url::parse(&v.url).map_err(|_| Failure::Result)?;
        if v.html.len() > 8 * 1024 * 1024
            || v.title.chars().count() > 8192
            || v.url.len() > 8192
            || !remote(&url)
        {
            return Err(Failure::Result);
        }
        Ok(v)
    }
}
fn navigation(url: &url::Url, origin: &str) -> Option<url::Url> {
    if !remote(url) {
        return None;
    }
    if url.origin().ascii_serialization() == origin {
        let mut result = url.clone();
        if result.path() == "/proxy-resource" && result.query_pairs().any(|(k, _)| k == "url") {
            result.set_path("/proxy");
        }
        return Some(result);
    }
    let mut result = url::Url::parse(&(origin.to_string() + "/proxy")).ok()?;
    result.query_pairs_mut().append_pair("url", url.as_str());
    Some(result)
}
struct Task {
    cancel: CancellationToken,
    done: watch::Sender<bool>,
    slot: usize,
}
impl Task {
    async fn wait(&self) {
        let _ = self.done.subscribe().wait_for(|done| *done).await;
    }
}
#[derive(Default)]
struct Registry {
    tasks: HashMap<String, Arc<Task>>,
    closed: bool,
}
pub(super) struct Owner {
    registry: Mutex<Registry>,
    failed: AtomicBool,
    namespace: String,
}
impl Default for Owner {
    fn default() -> Self {
        Self {
            registry: Mutex::new(Registry::default()),
            failed: AtomicBool::new(false),
            namespace: uuid::Uuid::new_v4().to_string(),
        }
    }
}
pub(super) struct Capture {
    owner: Arc<Owner>,
    task: Arc<Task>,
    request: Request,
}
impl Owner {
    /// Register synchronously in the frame reader, before the capture future can be overtaken by cancel.
    pub(super) fn admit(self: &Arc<Self>, params: Value) -> Result<Capture, Failure> {
        if !supported() {
            return Err(Failure::Unavailable);
        }
        let request = Request::parse(params)?;
        let mut registry = self.registry.lock().map_err(|_| Failure::Cleanup)?;
        if self.failed.load(Ordering::SeqCst) {
            return Err(Failure::Cleanup);
        }
        if registry.closed || registry.tasks.contains_key(&request.id) {
            return Err(Failure::Busy);
        }
        let slot = (0..4)
            .find(|i| !registry.tasks.values().any(|task| task.slot == *i))
            .ok_or(Failure::Busy)?;
        let (done, _) = watch::channel(false);
        let task = Arc::new(Task {
            cancel: CancellationToken::new(),
            done,
            slot,
        });
        registry.tasks.insert(request.id.clone(), task.clone());
        Ok(Capture {
            owner: self.clone(),
            task,
            request,
        })
    }
    pub(super) async fn cancel(&self, params: Value) -> Result<Value, Failure> {
        let id = params
            .get("id")
            .and_then(Value::as_str)
            .filter(|id| uuid(id))
            .ok_or(Failure::Invalid)?;
        let task = self
            .registry
            .lock()
            .map_err(|_| Failure::Cleanup)?
            .tasks
            .get(id)
            .cloned();
        if let Some(task) = task {
            task.cancel.cancel();
            task.wait().await;
        }
        if self.failed.load(Ordering::SeqCst) {
            return Err(Failure::Cleanup);
        }
        Ok(Value::Null)
    }
    pub(super) async fn reset(&self) -> Result<(), Failure> {
        let tasks = {
            let mut registry = self.registry.lock().map_err(|_| Failure::Cleanup)?;
            registry.closed = true;
            registry.tasks.values().cloned().collect::<Vec<_>>()
        };
        for task in &tasks {
            task.cancel.cancel();
        }
        for task in tasks {
            task.wait().await;
        }
        if self.failed.load(Ordering::SeqCst) {
            Err(Failure::Cleanup)
        } else {
            Ok(())
        }
    }
}
impl Capture {
    pub(super) async fn run(self, app: AppHandle, root: PathBuf) -> Result<Value, Failure> {
        let timer = self.task.cancel.clone();
        let timed_out = Arc::new(AtomicBool::new(false));
        let deadline = timed_out.clone();
        let timeout = self.request.timeout_ms;
        let clock = tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(timeout)).await;
            deadline.store(true, Ordering::SeqCst);
            timer.cancel();
        });
        let result = self.execute(&app, root).await;
        clock.abort();
        let result =
            if matches!(result, Err(Failure::Cancelled)) && timed_out.load(Ordering::SeqCst) {
                Err(Failure::Timeout)
            } else {
                result
            };
        if let Ok(mut registry) = self.owner.registry.lock() {
            registry.tasks.remove(&self.request.id);
        }
        self.task.done.send_replace(true);
        result
    }
    async fn pause(&self) -> Result<(), Failure> {
        tokio::select! {
            _ = self.task.cancel.cancelled() => Err(Failure::Cancelled),
            _ = tokio::time::sleep(Duration::from_millis(100)) => Ok(()),
        }
    }
    async fn execute(&self, app: &AppHandle, root: PathBuf) -> Result<Value, Failure> {
        if self.task.cancel.is_cancelled() {
            return Err(Failure::Cancelled);
        }
        let label = PREFIX.to_string() + &self.request.id;
        let directory = root
            .join("cache/managed-browser")
            .join(&self.owner.namespace)
            .join(&self.request.id);
        #[cfg(windows)]
        tokio::fs::create_dir_all(&directory)
            .await
            .map_err(|_| Failure::Load)?;
        let (created, ready) = oneshot::channel();
        let cleanup_directory = directory.clone();
        let handle = app.clone();
        let request = self.request.clone();
        let navigation_generation = Arc::new(AtomicU64::new(0));
        let generation = navigation_generation.clone();
        let loading = Arc::new(AtomicBool::new(true));
        let page_loading = loading.clone();
        let (destroyed, mut closed) = watch::channel(false);
        app.run_on_main_thread(move || {
            let result = (|| {
                let origin = url::Url::parse(&request.url)
                    .map_err(|_| Failure::Invalid)?
                    .origin()
                    .ascii_serialization();
                let nav_app = handle.clone();
                let nav_label = label.clone();
                let builder = WebviewWindowBuilder::new(
                    &handle,
                    &label,
                    WebviewUrl::External(url::Url::parse("about:blank").unwrap()),
                )
                .title("AIO Hub")
                .visible(false)
                .focused(false)
                .skip_taskbar(true)
                .inner_size(1440.0, 1000.0)
                .incognito(true)
                .devtools(false)
                .disable_drag_drop_handler()
                .initialization_script(request.script)
                .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
                .on_download(|_, _| false)
                .on_navigation(move |url| {
                    let target = navigation(url, &origin);
                    if target.as_ref() == Some(url) {
                        return true;
                    }
                    if let Some(target) = target {
                        let app = nav_app.clone();
                        let label = nav_label.clone();
                        let _ = nav_app.run_on_main_thread(move || {
                            if let Some(win) = app.get_webview_window(&label) {
                                let _ = win.navigate(target);
                            }
                        });
                    }
                    false
                })
                .on_page_load(move |_, payload| {
                    if matches!(payload.event(), tauri::webview::PageLoadEvent::Started) {
                        page_loading.store(true, Ordering::SeqCst);
                        generation.fetch_add(1, Ordering::SeqCst);
                    } else {
                        page_loading.store(false, Ordering::SeqCst);
                    }
                });
                #[cfg(windows)]
                let builder = builder.data_directory(directory.clone());
                #[cfg(not(windows))]
                let _ = directory;
                // This closure runs on the native UI thread; Tauri constructs Wry synchronously here.
                let window = wry::with_unprivileged_webview(|| builder.build())
                    .map_err(|_| Failure::Load)?;
                window.on_window_event(move |event| {
                    if matches!(event, tauri::WindowEvent::Destroyed) {
                        destroyed.send_replace(true);
                    }
                });
                Ok(window)
            })();
            let _ = created.send(result);
        })
        .map_err(|_| Failure::Load)?;
        // Creation is completion-bound; cancellation cannot orphan a late-created page.
        let window = ready.await.map_err(|_| Failure::Load)??;
        let result = async {
            native::configure(&window).await?;
            if self.task.cancel.is_cancelled() {
                return Err(Failure::Cancelled);
            }
            window
                .navigate(url::Url::parse(&self.request.url).map_err(|_| Failure::Invalid)?)
                .map_err(|_| Failure::Load)?;
            let key =
                serde_json::to_string(&self.request.result_key).map_err(|_| Failure::Invalid)?;
            let script =
                format!("(()=>{{try{{return globalThis[{key}]??null}}catch{{return null}}}})()");
            loop {
                // Wry queues evaluation before the first load without preserving its callback.
                if loading.load(Ordering::SeqCst) {
                    self.pause().await?;
                    continue;
                }
                let sequence = navigation_generation.load(Ordering::SeqCst);
                let (sender, receiver) = oneshot::channel();
                let sender = Mutex::new(Some(sender));
                window
                    .eval_with_callback(script.clone(), move |result| {
                        if let Some(sender) =
                            sender.lock().ok().and_then(|mut sender| sender.take())
                        {
                            let _ = sender.send(result);
                        }
                    })
                    .map_err(|_| Failure::Load)?;
                let state = tokio::select! {
                    _ = self.task.cancel.cancelled() => return Err(Failure::Cancelled),
                    _ = closed.wait_for(|closed| *closed) => return Err(Failure::Load),
                    // A navigation may invalidate a queued callback. Retry in the new document.
                    state = receiver => state.unwrap_or_default(),
                };
                if state.len() > 16 * 1024 * 1024 {
                    return Err(Failure::Result);
                }
                if let Ok(value) = serde_json::from_str::<Value>(&state) {
                    if value.get("state").and_then(Value::as_str) == Some("failed") {
                        return Err(Failure::Actions);
                    }
                    if value.get("state").and_then(Value::as_str) == Some("complete")
                        && !loading.load(Ordering::SeqCst)
                        && sequence == navigation_generation.load(Ordering::SeqCst)
                    {
                        let captured =
                            Captured::parse(value.get("result").cloned().unwrap_or(Value::Null))?;
                        return serde_json::to_value(captured).map_err(|_| Failure::Result);
                    }
                }
                self.pause().await?;
            }
        }
        .await;
        let cleanup = native::begin_stop(&window).await;
        let destroying = window.destroy().map_err(|_| Failure::Cleanup);
        let destroyed = if destroying.is_ok() {
            tokio::time::timeout(Duration::from_secs(15), closed.wait_for(|closed| *closed))
                .await
                .is_ok_and(|result| result.is_ok())
        } else {
            false
        };
        let cleanup = match cleanup {
            Ok(completed) => native::finish_stop(completed).await,
            Err(error) => Err(error),
        };
        if cleanup.is_err() || !destroyed {
            self.owner.failed.store(true, Ordering::SeqCst);
            return Err(Failure::Cleanup);
        }
        #[cfg(windows)]
        {
            let mut removed = false;
            for _ in 0..12 {
                match tokio::fs::remove_dir_all(&cleanup_directory).await {
                    Ok(()) => {
                        removed = true;
                        break;
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                        removed = true;
                        break;
                    }
                    Err(_) => tokio::time::sleep(Duration::from_millis(100)).await,
                }
            }
            if !removed {
                self.owner.failed.store(true, Ordering::SeqCst);
                return Err(Failure::Cleanup);
            }
        }
        #[cfg(windows)]
        if let Some(namespace) = cleanup_directory.parent() {
            // Another capture may still own a sibling directory.
            let _ = tokio::fs::remove_dir(namespace).await;
        }
        #[cfg(not(windows))]
        let _ = cleanup_directory;
        if self.task.cancel.is_cancelled() {
            return Err(Failure::Cancelled);
        }
        result
    }
}
