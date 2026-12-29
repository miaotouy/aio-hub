use std::path::PathBuf;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{mpsc, Mutex};

pub(crate) mod browser;
mod asset_media;
mod assets;
mod context;
mod diagnostics;
mod knowledge;
mod recall;
mod recall_backup;
mod responses;
mod system_proxy;

use diagnostics::{log_worker_exit, log_worker_stderr};

const RUNTIME_VERSION: &str = "0.29.0-bun-worker";
const PROTOCOL_VERSION: u32 = 2;
const READY_TIMEOUT_MS: u64 = 15_000;
const DEFAULT_CALL_TIMEOUT_MS: u64 = 30_000;

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackgroundJsRuntimeStatus {
    pub available: bool,
    pub ready: bool,
    pub generation: u64,
    pub runtime_version: Option<String>,
    pub last_heartbeat_at: Option<u64>,
}

struct WorkerProcess {
    child: Child,
    stderr_log: tokio::task::JoinHandle<()>,
    stdin: Arc<Mutex<ChildStdin>>,
    frames: mpsc::UnboundedReceiver<Result<WorkerFrame, String>>,
    generation: u64,
    responses: Arc<responses::WorkerResponses>,
    recovery: tokio::sync::oneshot::Receiver<Result<(), String>>,
    recovery_result: Option<Result<(), String>>,
}

#[derive(Default)]
struct RuntimeInner {
    process: Mutex<Option<WorkerProcess>>,
    generation: AtomicU64,
    request_id: AtomicU64,
    last_heartbeat_at: AtomicU64,
    closing: AtomicBool,
    shutdown_complete: AtomicBool,
    asset_operations: assets::Operations,
    backup_owners: Mutex<std::collections::HashMap<String, u64>>,
}

#[derive(Clone, Default)]
pub struct BackgroundJsRuntimeState(Arc<RuntimeInner>);

impl BackgroundJsRuntimeState {
    /// Keep the host alive until accepted configuration transactions release their files.
    pub fn defer_exit(&self, app: AppHandle, code: i32) -> bool {
        if self.0.shutdown_complete.load(Ordering::SeqCst) {
            return false;
        }
        if !self.0.closing.swap(true, Ordering::SeqCst) {
            let state = self.clone();
            tauri::async_runtime::spawn(async move {
                state.shutdown().await;
                state.0.asset_operations.drain().await;
                state.0.shutdown_complete.store(true, Ordering::SeqCst);
                app.exit(code);
            });
        }
        true
    }

    /// Hold request admission across shutdown and startup; windows keep their local drafts.
    pub(crate) async fn restart(&self, app: &AppHandle) -> Result<(), String> {
        let mut process = self.0.process.lock().await;
        if self.0.closing.load(Ordering::SeqCst) {
            return Err("后台服务正在退出".into());
        }
        Self::shutdown_locked(&mut process).await;
        start_locked(app, self, &mut process).await
    }

    async fn shutdown(&self) {
        let mut process = self.0.process.lock().await;
        Self::shutdown_locked(&mut process).await;
    }

    async fn shutdown_locked(process: &mut Option<WorkerProcess>) {
        if let Some(current) = process.take() {
            let WorkerProcess {
                mut child,
                stderr_log,
                stdin,
                mut frames,
                generation,
                recovery,
                recovery_result,
                ..
            } = current;
            log::info!(
                "[BACKGROUND_JS_RUNTIME] 正在停止 Worker: generation={generation}, pid={:?}",
                child.id()
            );
            {
                let mut writer = stdin.lock().await;
                let _ = writer.write_all(b"{\"type\":\"shutdown\"}\n").await;
                let _ = writer.flush().await;
            }
            let drain = async { while frames.recv().await.is_some() {} };
            let (result, _) = tokio::join!(child.wait(), drain);
            let _ = stderr_log.await;
            match result {
                Ok(status) => log_worker_exit(generation, status),
                Err(error) => log::warn!("[BACKGROUND_JS_RUNTIME] 等待后台退出失败: generation={generation}, error={error}"),
            }
            drop(stdin);
            let cleanup = match recovery_result {
                Some(result) => result,
                None => recovery
                    .await
                    .unwrap_or_else(|_| Err("后台会话清理回执丢失".into())),
            };
            if let Err(error) = cleanup {
                log::error!("[BACKGROUND_JS_RUNTIME] 备份会话清理失败: {error}");
            }
        }
    }
}

#[derive(Deserialize)]
#[serde(
    tag = "type",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
enum WorkerFrame {
    Ready {
        runtime_version: String,
    },
    Heartbeat {
        at: Option<u64>,
    },
    Response {
        response: WorkerResponse,
    },
    AssetEvent {
        event: String,
        payload: Value,
    },
    RecallBackupProgress {
        payload: Value,
    },
    ChatGenerationsChanged {
        ids: Vec<String>,
    },
    ChatContextProgress {
        event: Value,
    },
    ChatSearchEvent {
        event: Value,
    },
    AgentsChanged {},
    UserProfilesChanged {},
    ChatPipelineSettingsChanged {},
    ChatSettingsChanged {},
    QuickActionsChanged {},
    WorldbooksChanged {},
    RecallWorkspaceChanged {},
    CanvasFilesChanged {},
    VisualPreviewChanged {},
    CanvasRuntimeChanged {},
    SkillSettingsChanged {},
    VcpSettingsChanged {},
    TranscriptionSettingsChanged {},
    AssetSettingsChanged {},
    SessionImportsChanged {},
    SubAgentNavigationChanged {},
    DistillerySettingsChanged {},
    DistilleryRecipesChanged {},
    DistilleryCookiesChanged {},
    VcpRuntimeChanged {},
    VcpEmoticonsChanged {},
    ToolSettingsChanged {},
    StartupChanged {},
    PluginsChanged {},
    KeyState {
        snapshot: Value,
    },
    ProtocolError {
        error: WorkerError,
    },
    HostRequest {
        id: u64,
        method: String,
        #[serde(default)]
        params: Value,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WorkerResponse {
    #[serde(default)]
    protocol_version: u32,
    id: String,
    ok: bool,
    #[serde(default, deserialize_with = "deserialize_present_value")]
    result: Option<Value>,
    error: Option<WorkerError>,
}

// Serde's Option maps explicit JSON null to None; successful RPC null must remain a result.
fn deserialize_present_value<'de, D>(deserializer: D) -> Result<Option<Value>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Value::deserialize(deserializer).map(Some)
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkerError {
    code: String,
    message: String,
    #[serde(default)]
    retryable: bool,
}

impl std::fmt::Display for WorkerError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl From<String> for WorkerError {
    fn from(message: String) -> Self {
        Self {
            code: "RUNTIME_TRANSPORT_FAILED".into(),
            message,
            retryable: true,
        }
    }
}

impl From<&str> for WorkerError {
    fn from(message: &str) -> Self {
        message.to_string().into()
    }
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or_default()
}

pub(super) fn runtime_directory(app: &AppHandle) -> Result<PathBuf, String> {
    if let Some(path) = std::env::var_os("AIO_BACKGROUND_RUNTIME_DIR") {
        return Ok(PathBuf::from(path));
    }
    if tauri::is_dev() {
        return Ok(PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join(".tmp")
            .join("tauri-js-runtime"));
    }
    app.path()
        .resource_dir()
        .map(|path| path.join("background-runtime"))
        .map_err(|error| format!("无法解析后台运行时资源目录: {error}"))
}

fn bun_executable(directory: &std::path::Path) -> PathBuf {
    directory.join(if cfg!(windows) { "bun.exe" } else { "bun" })
}

async fn start_locked(
    app: &AppHandle,
    state: &BackgroundJsRuntimeState,
    process: &mut Option<WorkerProcess>,
) -> Result<(), String> {
    if state.0.closing.load(Ordering::SeqCst) {
        return Err("后台服务正在退出".into());
    }
    if let Some(current) = process.as_mut() {
        match current.child.try_wait() {
            Ok(None) if !current.responses.is_closed().await => return Ok(()),
            Ok(None) => {
                log::warn!("[BACKGROUND_JS_RUNTIME] Worker 通信已关闭，终止进程后重新启动: generation={}, pid={:?}", current.generation, current.child.id());
                current.child.kill().await.map_err(|e| e.to_string())?;
                log_worker_exit(
                    current.generation,
                    current.child.wait().await.map_err(|e| e.to_string())?,
                );
            }
            Ok(Some(status)) => log_worker_exit(current.generation, status),
            Err(error) => return Err(format!("检查后台运行时状态失败: {error}")),
        }
        if current.recovery_result.is_none() {
            current.recovery_result = Some(
                (&mut current.recovery)
                    .await
                    .unwrap_or_else(|_| Err("后台会话清理回执丢失，请重启应用".into())),
            );
        }
        current.recovery_result.as_ref().unwrap().clone()?;
        // Drain the crash output before replacing this worker so its final diagnostic is retained.
        let _ = (&mut current.stderr_log).await;
        *process = None;
    }

    let directory = runtime_directory(app)?;
    let bun = bun_executable(&directory);
    let worker = directory.join("worker.cjs");
    if !bun.is_file() || !worker.is_file() {
        return Err(format!(
            "后台 JavaScript Worker 资源不完整: {}",
            directory.display()
        ));
    }

    let mut command = Command::new(&bun);
    command
        .env_clear()
        .env("AIO_BACKGROUND_INITIALIZE", "1")
        .env("AIO_BACKGROUND_RUNTIME_ROOT", &directory)
        .env(
            "AIO_BACKGROUND_DATA_DIR",
            crate::utils::get_app_data_dir(app.config()),
        )
        .arg(&worker)
        .current_dir(&directory)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    if let Some(path) = std::env::var_os("PATH") {
        command.env("PATH", path);
    }
    for key in [
        "HOME",
        "USERPROFILE",
        "APPDATA",
        "CODEX_HOME",
        "CLAUDE_CONFIG_DIR",
        "DSH_HOME",
        "DSH_AGENTS_HOME",
        "DSH_PERMISSION_MODE",
        "DSH_TELEMETRY_DISABLED",
        "GEMINI_API_KEY",
        "GOOGLE_GEMINI_BASE_URL",
        "DEEPSEEK_API_KEY",
        "DEEPSEEK_BASE_URL",
        "XDG_RUNTIME_DIR",
        "DBUS_SESSION_BUS_ADDRESS",
        "TEMP",
        "TMP",
        "SYSTEMROOT",
        "WINDIR",
        "COMSPEC",
        "PATHEXT",
    ] {
        if let Some(value) = std::env::var_os(key) {
            command.env(key, value);
        }
    }
    #[cfg(windows)]
    {
        for key in ["SystemRoot", "WINDIR"] {
            if let Some(value) = std::env::var_os(key) {
                command.env(key, value);
            }
        }
        use std::os::windows::process::CommandExt;
        command.as_std_mut().creation_flags(0x08000000);
    }

    let mut child = command
        .spawn()
        .map_err(|error| format!("启动后台 JavaScript Worker 失败: {error}"))?;
    let generation = state.0.generation.fetch_add(1, Ordering::SeqCst) + 1;
    log::info!(
        "[BACKGROUND_JS_RUNTIME] Worker 已启动: generation={generation}, pid={:?}",
        child.id()
    );
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| "后台 Worker 标准错误不可用".to_string())?;
    let stderr_log = tokio::spawn(log_worker_stderr(stderr, generation));
    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| "后台 Worker 标准输入不可用".to_string())?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "后台 Worker 标准输出不可用".to_string())?;
    let initialization = serde_json::json!({
        "type": "host-initialize", "protocolVersion": PROTOCOL_VERSION,
        "browserCaptureEnabled": browser::supported(),
        "visualPreviewEnabled": cfg!(windows),
        "knowledgeArchiveEnabled": true, "recallArchiveEnabled": true,
        "assetStorageEnabled": true, "appVersion": app.package_info().version.to_string(),
        "appMode": if tauri::is_dev() { "development" } else { "release" },
        "agentPresetRoot": if cfg!(debug_assertions) {
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap().join("public/agent-presets")
        } else {
            app.path().resource_dir().map_err(|error| error.to_string())?.join("agent-presets")
        },
        "canvasTemplateRoot": if cfg!(debug_assertions) {
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap().join("public/canvases/templates/builtin")
        } else {
            app.path().resource_dir().map_err(|error| error.to_string())?.join("canvases/templates/builtin")
        },
        "pluginDevelopmentRoot": if cfg!(debug_assertions) { Some(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap().join("plugins")) } else { None }
    });
    stdin
        .write_all(format!("{}\n", initialization).as_bytes())
        .await
        .map_err(|_| "发送后台能力初始化失败".to_string())?;
    stdin
        .flush()
        .await
        .map_err(|_| "发送后台能力初始化失败".to_string())?;
    let stdin = Arc::new(Mutex::new(stdin));
    let writer = Arc::downgrade(&stdin);
    let (sender, frames) = mpsc::unbounded_channel();
    let responses = Arc::new(responses::WorkerResponses::default());
    let reader_responses = responses.clone();
    let (recovered, recovery) = tokio::sync::oneshot::channel();
    let operations = Arc::new(assets::Operations::default());
    let cleanup_owner = state.0.asset_operations.admit()?;
    let reader_app = app.clone();
    let reader_state = state.clone();
    // Read continuously: OS/PAC capabilities and key events must progress even
    // while every Renderer is disconnected or no channel read is being polled.
    tokio::spawn(async move {
        let mut lines = BufReader::new(stdout).lines();
        let mut ready = false;
        let mut backup_used = false;
        let browser = Arc::new(browser::Owner::default());
        loop {
            let frame = match lines.next_line().await {
                Ok(Some(line)) => serde_json::from_str::<WorkerFrame>(&line)
                    .map_err(|_| "后台 Worker 响应协议无效".to_string()),
                Ok(None) => Err("后台 Worker 已退出".to_string()),
                Err(error) => Err(format!("读取后台 Worker 响应失败: {error}")),
            };
            match frame {
                Ok(WorkerFrame::Ready { runtime_version }) => {
                    ready = true;
                    if sender
                        .send(Ok(WorkerFrame::Ready { runtime_version }))
                        .is_err()
                    {
                        break;
                    }
                }
                Ok(WorkerFrame::Response { response }) if ready => {
                    reader_responses.deliver(response).await;
                }
                Ok(WorkerFrame::ProtocolError { error }) => {
                    reader_responses.close(error.clone()).await;
                    let _ = sender.send(Ok(WorkerFrame::ProtocolError { error }));
                    break;
                }
                Ok(WorkerFrame::HostRequest { id, method, params }) => {
                    // Admission is synchronous: a following cancel must see the accepted capture.
                    let capture = if method == "context.browser.capture" {
                        Some(browser.admit(params.clone()))
                    } else {
                        None
                    };
                    let page_owner = browser.clone();
                    let writer = writer.clone();
                    let context_app = reader_app.clone();
                    let backup = method == "context.recall.backup";
                    if backup {
                        backup_used = true;
                    }
                    let native_archive_control = matches!(
                        method.as_str(), "context.knowledge.archive" | "context.recall.archive"
                    )
                        && matches!(params.get("action").and_then(Value::as_str), Some("end" | "recover"));
                    let asset_operation = if native_archive_control {
                        Some(operations.admit_control())
                    } else if matches!(
                        method.as_str(),
                        "context.assets.inspect" | "context.assets.trash" | "context.recall.backup"
                            | "context.recall.archive" | "context.recall.run"
                            | "context.knowledge.archive" | "context.knowledge.run"
                            | "context.knowledge.listLibraries"
                    ) {
                        Some(operations.admit())
                    } else {
                        None
                    };
                    tokio::spawn(async move {
                        let response = if let Some(Err(message)) = &asset_operation {
                            serde_json::json!({"type":"host-response","id":id,"ok":false,"error":{"code":"HOST_UNAVAILABLE","message":message}})
                        } else if let Some(capture) = capture {
                            let root = PathBuf::from(crate::get_app_data_dir(context_app.config()));
                            browser::response(id, match capture {
                                Ok(capture) => capture.run(context_app, root).await,
                                Err(error) => Err(error),
                            })
                        } else if method == "context.browser.cancel" {
                            browser::response(id, page_owner.cancel(params).await)
                        } else if method.starts_with("context.") {
                            context::handle(context_app, id, &method, params).await
                        } else {
                            system_proxy::handle(id, &method, params).await
                        };
                        if let Some(writer) = writer.upgrade() {
                            let mut stdin = writer.lock().await;
                            let _ = stdin.write_all(format!("{response}\n").as_bytes()).await;
                            let _ = stdin.flush().await;
                        }
                    });
                }
                Ok(WorkerFrame::AssetEvent { event, payload }) => {
                    if matches!(
                        event.as_str(),
                        "asset-import-progress"
                            | "asset-imported"
                            | "asset-updated"
                            | "asset-deleted"
                            | "rebuild-index-progress"
                    ) {
                        let _ = reader_app.emit(&event, payload);
                    }
                }
                Ok(WorkerFrame::RecallBackupProgress { payload }) => {
                    let _ = reader_app.emit("recall-backup-progress", payload);
                }
                Ok(WorkerFrame::Heartbeat { at }) => {
                    reader_state
                        .0
                        .last_heartbeat_at
                        .store(at.unwrap_or_else(now_millis), Ordering::SeqCst);
                }
                Ok(WorkerFrame::ChatGenerationsChanged { ids }) => {
                    let _ = reader_app.emit("chat-generation://changed", ids);
                }
                Ok(WorkerFrame::ChatContextProgress { event }) => {
                    let _ = reader_app.emit("chat-context://progress", event);
                }
                Ok(WorkerFrame::ChatSearchEvent { event }) => {
                    let _ = reader_app.emit("chat-search://event", event);
                }
                Ok(WorkerFrame::AgentsChanged {}) => {
                    let _ = reader_app.emit("agents://changed", ());
                }
                Ok(WorkerFrame::UserProfilesChanged {}) => {
                    let _ = reader_app.emit("user-profiles://changed", ());
                }
                Ok(WorkerFrame::PluginsChanged {}) => {
                    let _ = reader_app.emit("plugins://changed", ());
                }
                Ok(WorkerFrame::StartupChanged {}) => {
                    let _ = reader_app.emit("startup://changed", ());
                }
                Ok(WorkerFrame::ToolSettingsChanged {}) => {
                    let _ = reader_app.emit("tool-settings://changed", ());
                }
                Ok(WorkerFrame::VcpEmoticonsChanged {}) => {
                    let _ = reader_app.emit("vcp-emoticons://changed", ());
                }
                Ok(WorkerFrame::VcpRuntimeChanged {}) => {
                    let _ = reader_app.emit("vcp-runtime://changed", ());
                }
                Ok(WorkerFrame::DistilleryCookiesChanged {}) => {
                    let _ = reader_app.emit("distillery-cookies://changed", ());
                }
                Ok(WorkerFrame::DistilleryRecipesChanged {}) => {
                    let _ = reader_app.emit("distillery-recipes://changed", ());
                }
                Ok(WorkerFrame::SessionImportsChanged {}) => {
                    let _ = reader_app.emit("session-imports://changed", ());
                }
                Ok(WorkerFrame::SubAgentNavigationChanged {}) => {
                    let _ = reader_app.emit("sub-agent-navigation://changed", ());
                }
                Ok(WorkerFrame::AssetSettingsChanged {}) => {
                    let _ = reader_app.emit("asset-settings://changed", ());
                }
                Ok(WorkerFrame::TranscriptionSettingsChanged {}) => {
                    let _ = reader_app.emit("transcription-settings://changed", ());
                }
                Ok(WorkerFrame::DistillerySettingsChanged {}) => {
                    let _ = reader_app.emit("distillery-settings://changed", ());
                }
                Ok(WorkerFrame::VcpSettingsChanged {}) => {
                    let _ = reader_app.emit("vcp-settings://changed", ());
                }
                Ok(WorkerFrame::SkillSettingsChanged {}) => {
                    let _ = reader_app.emit("skill-settings://changed", ());
                }
                Ok(WorkerFrame::CanvasRuntimeChanged {}) => {
                    let _ = reader_app.emit("canvas-runtime://changed", ());
                }
                Ok(WorkerFrame::CanvasFilesChanged {}) => {
                    let _ = reader_app.emit("canvas-files://changed", ());
                }
                Ok(WorkerFrame::VisualPreviewChanged {}) => {
                    let _ = reader_app.emit("visual-preview://changed", ());
                }
                Ok(WorkerFrame::RecallWorkspaceChanged {}) => {
                    let _ = reader_app.emit("recall-workspace://changed", ());
                }
                Ok(WorkerFrame::WorldbooksChanged {}) => {
                    let _ = reader_app.emit("worldbooks://changed", ());
                }
                Ok(WorkerFrame::QuickActionsChanged {}) => {
                    let _ = reader_app.emit("quick-actions://changed", ());
                }
                Ok(WorkerFrame::ChatSettingsChanged {}) => {
                    let _ = reader_app.emit("chat-settings://changed", ());
                }
                Ok(WorkerFrame::ChatPipelineSettingsChanged {}) => {
                    let _ = reader_app.emit("chat-pipeline://changed", ());
                }
                Ok(WorkerFrame::KeyState { snapshot }) => {
                    let _ = reader_app.emit("llm://key-state", snapshot);
                }
                other => {
                    let failed = other.is_err();
                    if let Err(error) = &other {
                        log::warn!("[BACKGROUND_JS_RUNTIME] Worker 通信结束: generation={generation}, error={error}");
                        reader_responses
                            .close(WorkerError::from(error.clone()))
                            .await;
                    }
                    if sender.send(other).is_err() || failed {
                        break;
                    }
                }
            }
        }
        reader_responses
            .close(WorkerError::from("后台 Worker 已退出"))
            .await;
        let page_cleanup = browser
            .reset()
            .await
            .map_err(|_| "网页浏览资源释放失败，请重启应用".to_string());
        operations.drain().await;
        reader_app
            .state::<crate::knowledge::KnowledgeState>()
            .reset_archive_owner();
        let cleanup = if backup_used {
            recall_backup::reset_sessions(reader_app.clone()).await
        } else {
            Ok(())
        };
        reader_app
            .state::<crate::recall::RecallState>()
            .reset_archive_owner();
        let _ = recovered.send(page_cleanup.and(cleanup));
        drop(cleanup_owner);
    });
    *process = Some(WorkerProcess {
        child,
        stderr_log,
        stdin,
        frames,
        generation,
        responses,
        recovery,
        recovery_result: None,
    });

    let ready = async {
        let current = process.as_mut().expect("worker inserted");
        loop {
            let frame = current
                .frames
                .recv()
                .await
                .ok_or_else(|| "后台 Worker 启动时退出".to_string())??;
            match frame {
                WorkerFrame::Ready { runtime_version } if runtime_version == RUNTIME_VERSION => {
                    log::info!("[BACKGROUND_JS_RUNTIME] Worker 已就绪: generation={generation}, runtimeVersion={runtime_version}");
                    state
                        .0
                        .last_heartbeat_at
                        .store(now_millis(), Ordering::SeqCst);
                    return Ok(());
                }
                WorkerFrame::Ready { runtime_version } => {
                    return Err(format!("后台 Worker 版本不匹配: {runtime_version}"));
                }
                WorkerFrame::Heartbeat { at } => {
                    state
                        .0
                        .last_heartbeat_at
                        .store(at.unwrap_or_else(now_millis), Ordering::SeqCst);
                }
                WorkerFrame::ProtocolError { error } => {
                    return Err(format!("{}: {}", error.code, error.message));
                }
                WorkerFrame::Response { .. }
                | WorkerFrame::AssetEvent { .. }
                | WorkerFrame::RecallBackupProgress { .. }
                | WorkerFrame::ChatGenerationsChanged { .. }
                | WorkerFrame::ChatContextProgress { .. }
                | WorkerFrame::ChatSearchEvent { .. }
                | WorkerFrame::AgentsChanged {}
                | WorkerFrame::UserProfilesChanged {}
                | WorkerFrame::SkillSettingsChanged {}
                | WorkerFrame::VcpSettingsChanged {}
                | WorkerFrame::TranscriptionSettingsChanged {}
                | WorkerFrame::AssetSettingsChanged {}
                | WorkerFrame::SessionImportsChanged {}
                | WorkerFrame::SubAgentNavigationChanged {}
                | WorkerFrame::DistillerySettingsChanged {}
                | WorkerFrame::DistilleryRecipesChanged {}
                | WorkerFrame::DistilleryCookiesChanged {}
                | WorkerFrame::VcpRuntimeChanged {}
                | WorkerFrame::VcpEmoticonsChanged {}
                | WorkerFrame::ToolSettingsChanged {}
                | WorkerFrame::StartupChanged {}
                | WorkerFrame::PluginsChanged {}
                | WorkerFrame::ChatPipelineSettingsChanged {}
                | WorkerFrame::QuickActionsChanged {}
                | WorkerFrame::ChatSettingsChanged {}
                | WorkerFrame::WorldbooksChanged {}
                | WorkerFrame::RecallWorkspaceChanged {}
                | WorkerFrame::CanvasFilesChanged {}
                | WorkerFrame::VisualPreviewChanged {}
                | WorkerFrame::CanvasRuntimeChanged {}
                | WorkerFrame::KeyState { .. }
                | WorkerFrame::HostRequest { .. } => {
                    return Err("后台 Worker 在就绪前返回了请求结果".into());
                }
            }
        }
    };

    match tokio::time::timeout(std::time::Duration::from_millis(READY_TIMEOUT_MS), ready).await {
        Ok(Ok(())) => Ok(()),
        Ok(Err(error)) => {
            log::error!(
                "[BACKGROUND_JS_RUNTIME] Worker 启动失败: generation={generation}, error={error}"
            );
            if let Some(failed) = process.as_mut() {
                failed
                    .responses
                    .close(WorkerError::from("后台 Worker 启动失败"))
                    .await;
                let _ = failed.child.start_kill();
            }
            Err(error)
        }
        Err(_) => {
            log::error!("[BACKGROUND_JS_RUNTIME] Worker 启动超时: generation={generation}");
            if let Some(mut failed) = process.take() {
                let _ = failed.child.start_kill();
            }
            Err("后台 Worker 启动超时".into())
        }
    }
}

#[tauri::command]
pub async fn background_runtime_start(
    app: AppHandle,
    state: State<'_, BackgroundJsRuntimeState>,
) -> Result<BackgroundJsRuntimeStatus, String> {
    let mut process = state.0.process.lock().await;
    start_locked(&app, &state, &mut process).await?;
    let current = process.as_mut().ok_or("后台 Worker 未运行")?;
    let alive = current
        .child
        .try_wait()
        .map_err(|error| format!("检查后台 Worker 状态失败: {error}"))?
        .is_none();
    Ok(BackgroundJsRuntimeStatus {
        available: true,
        ready: alive,
        generation: current.generation,
        runtime_version: Some(RUNTIME_VERSION.into()),
        last_heartbeat_at: Some(state.0.last_heartbeat_at.load(Ordering::SeqCst)),
    })
}

#[tauri::command]
pub async fn background_runtime_call(
    app: AppHandle,
    state: State<'_, BackgroundJsRuntimeState>,
    method: String,
    payload: Value,
    timeout_ms: Option<u64>,
    protocol_version: Option<u32>,
) -> Result<Value, WorkerError> {
    if protocol_version != Some(PROTOCOL_VERSION) {
        return Err(WorkerError {
            code: "PROTOCOL_VERSION_MISMATCH".into(),
            message: "后台通信版本不匹配，请重启应用".into(),
            retryable: false,
        });
    }
    if !matches!(
        method.as_str(),
        "vcpEmoticons.read"
            | "vcpEmoticons.refresh"
            | "vcpRuntime.read"
            | "vcpRuntime.connect"
            | "vcpRuntime.disconnect"
            | "vcpRuntime.reconnect"
            | "vcpRuntime.registerTools"
            | "vcpRuntime.refreshBridge"
            | "vcpRuntime.clearMessages"
            | "vcpRuntime.resolveToolMedia"
            | "vcpSettings.read"
            | "vcpSettings.save"
            | "vcpAdminPanel.open"
            | "transcription.result.read"
            | "transcription.result.save"
            | "transcription.result.delete"
            | "transcription.submit"
            | "transcription.list"
            | "transcription.get"
            | "transcription.cancel"
            | "transcription.hide"
            | "assetDescriptionSettings.read"
            | "assetDescriptionSettings.save"
            | "assetSettings.read"
            | "assetSettings.save"
            | "assetSettings.readView"
            | "assetSettings.saveView"
            | "approvalSettings.read"
            | "approvalSettings.save"
            | "ocr.listTesseractLanguages"
            | "transcriptionSettings.read"
            | "transcriptionSettings.save"
            | "distillerySettings.read"
            | "distillerySettings.save"
            | "distilleryRecipes.list"
            | "distilleryRecipes.get"
            | "distilleryRecipes.match"
            | "distilleryRecipes.mutate"
            | "distilleryCookies.list"
            | "distilleryCookies.get"
            | "distilleryCookies.match"
            | "distilleryCookies.matching"
            | "distilleryCookies.mutate"
            | "distilleryCookies.touch"
            | "vcpTools.submit"
            | "fileOperator.prepareTransfer"
            | "fileOperator.readTransferChunk"
            | "fileOperator.closeTransfer"
            | "fileOperator.readAudit"
            | "fileOperator.clearAudit"
            | "fileOperator.readSettings"
            | "fileOperator.saveSettings"
            | "fileOperator.defaultDirectories"
            | "fileOperator.clearSecurityAudit"
            | "quickActions.read"
            | "quickActions.mutate"
            | "userProfiles.list"
            | "userProfiles.get"
            | "userProfiles.resolve"
            | "userProfiles.markUsed"
            | "userProfiles.save"
            | "userProfiles.delete"
            | "userProfiles.selectGlobal"
            | "userProfiles.previewFile"
            | "userProfiles.refreshFile"
            | "agents.list"
            | "agents.markUsed"
            | "agents.get"
            | "agents.patch"
            | "agents.save"
            | "agents.delete"
            | "agents.previewFile"
            | "agents.refreshFile"
            | "chat.search"
            | "chat.cancelSearch"
            | "chat.completeInput"
            | "chat.cancelInputCompletion"
            | "chat.readAttachmentText"
            | "chat.cancelAttachmentText"
            | "chat.measureInputTokens"
            | "chat.submitCompression"
            | "chat.listCompressions"
            | "chat.cancelCompression"
            | "chat.updateTokenMetadata"
            | "chat.cancelTokenMeasurement"
            | "recall.readWorkspace"
            | "recall.saveWorkspace"
            | "worldbooks.list"
            | "worldbooks.read"
            | "worldbooks.write"
            | "toolHistory.call"
            | "chat.readSettings"
            | "chat.saveSettings"
            | "chat.readPipelineSettings"
            | "chat.savePipelineSettings"
            | "chat.previewContext"
            | "chat.cancelContextPreview"
            | "chat.generateSessionTopic"
            | "chat.submitGeneration"
            | "chat.readGeneration"
            | "chat.listGenerations"
            | "chat.cancelGeneration"
            | "chat.startGeneration"
            | "chat.updateQueuedInput"
            | "chat.setGenerationSilent"
            | "subAgents.getApprovals"
            | "subAgents.ensureBaseline"
            | "subAgents.listTasks"
            | "subAgents.taskHistory"
            | "subAgents.getTask"
            | "subAgents.cancelTask"
            | "subAgents.clearTaskResult"
            | "subAgents.continueConversation"
            | "subAgents.sendMessage"
            | "externalAgents.list"
            | "externalAgents.discover"
            | "externalAgents.link"
            | "externalAgents.permission"
            | "externalAgents.read"
            | "externalAgents.send"
            | "externalAgents.editQueued"
            | "externalAgents.statuses"
            | "externalAgents.stop"
            | "externalAgents.controlCodexTurn"
            | "externalAgents.approvalPolicy"
            | "externalAgents.decide"
            | "externalAgents.answer"
            | "sessions.list"
            | "sessions.readSnapshots"
            | "sessions.readSnapshotHistory"
            | "sessions.readSnapshotAttempt"
            | "sessions.prepareSnapshotCapture"
            | "sessions.reserveSnapshotAttempt"
            | "sessions.saveSnapshotAttempt"
            | "sessions.clearSnapshots"
            | "sessions.get"
            | "sessions.observeHead"
            | "sessions.mutateTree"
            | "sessions.save"
            | "sessions.importSession"
            | "sessions.updateIndex"
            | "sessions.delete"
            | "sessions.saveFolders"
            | "sessions.refreshFile"
            | "sessions.materialize"
            | "sessions.workspace"
            | "sessions.workspaceFile"
            | "sessions.reconcile"
            | "sessions.diagnostics"
            | "sessions.clearQuarantine"
            | "repositories.readRecovery"
            | "repositories.retryRecovery"
            | "repositories.cleanupRecovery"
            | "repositories.beginInput"
            | "repositories.sealInput"
            | "repositories.releaseInput"
            | "repositories.finishImport"
            | "repositories.import"
            | "repositories.importFiles"
            | "repositories.readStorage"
            | "repositories.compactStorage"
            | "repositories.export"
            | "repositories.release"
            | "sessions.exportRepository"
            | "sessions.importRepository"
            | "tools.query"
            | "tools.claimVisualPreview"
            | "tools.finishVisualPreview"
            | "tools.list"
            | "tools.submit"
            | "tools.submitAgent"
            | "tools.submitUser"
            | "tools.getContext"
            | "tools.describeAgent"
            | "tools.getTask"
            | "tools.listTasks"
            | "tools.taskHistory"
            | "tools.findTask"
            | "tools.clearTaskResult"
            | "tools.resolveFileRecovery"
            | "tools.cancel"
            | "tools.cancelAndDrain"
            | "tools.listApprovals"
            | "tools.resolveApproval"
            | "plugins.readRuntime"
            | "plugins.refreshRuntime"
            | "plugins.catalog"
            | "plugins.readSettings"
            | "plugins.saveSettings"
            | "plugins.readStates"
            | "plugins.saveStates"
            | "startup.read"
            | "startup.setEnabled"
            | "tools.getToolSettings"
            | "tools.saveToolSettings"
            | "tools.getProcessPermissions"
            | "tools.saveProcessPermissions"
            | "tools.getSettings"
            | "tools.saveSettings"
            | "runtime.ping"
            | "runtime.getInfo"
            | "channels.resolveCandidates"
            | "callLogs.list"
            | "callLogs.get"
            | "callLogs.stats"
            | "callLogs.rankings"
            | "callLogs.speedOverview"
            | "callLogs.speedDetail"
            | "callLogs.facets"
            | "callLogs.getSettings"
            | "callLogs.updateSettings"
            | "callLogs.clear"
            | "callLogs.export"
            | "inspector.internal.read"
            | "inspector.internal.configure"
            | "inspector.internal.clear"
            | "inspector.internal.delete"
            | "channels.getTaskInfo"
            | "channels.submit"
            | "channels.read"
            | "channels.readDiagnostics"
            | "channels.readOutput"
            | "channels.prepareInput"
            | "channels.writeInput"
            | "channels.releaseInput"
            | "channels.cancel"
            | "channels.release"
            | "channels.list"
            | "configuration.load"
            | "configuration.save"
            | "configuration.prepareProbe"
            | "configuration.releaseProbe"
            | "keys.call"
            | "network.prepare"
            | "network.write"
            | "network.start"
            | "network.poll"
            | "network.cancel"
    ) {
        return Err(WorkerError {
            code: "METHOD_NOT_IMPLEMENTED".into(),
            message: "后台 Worker 方法不可用".into(),
            retryable: false,
        });
    }
    let timeout_ms = timeout_ms.unwrap_or(DEFAULT_CALL_TIMEOUT_MS);
    if timeout_ms == 0 || timeout_ms > 120_000 {
        return Err(WorkerError {
            code: "INVALID_ARGUMENT".into(),
            message: "后台 Worker 请求超时参数无效".into(),
            retryable: false,
        });
    }

    dispatch(&app, &state, &method, payload, Some(timeout_ms), false).await
}

#[derive(Clone, Copy)]
pub(crate) enum HostMethod {
    Assets,
    RecallBackup,
    FormatPhp,
}
pub(crate) async fn call_host(
    app: &AppHandle,
    method: HostMethod,
    payload: Value,
) -> Result<Value, String> {
    let name = match method {
        HostMethod::Assets => "assets.hostRun",
        HostMethod::RecallBackup => "recall.backupRun",
        HostMethod::FormatPhp => "formatter.formatPhp",
    };
    dispatch(
        app,
        &app.state::<BackgroundJsRuntimeState>(),
        name,
        payload,
        None,
        true,
    )
    .await
    .map_err(|e| e.message)
}
pub(crate) async fn call_backup(
    app: &AppHandle,
    state: &BackgroundJsRuntimeState,
    label: &str,
    command: &str,
    args: Value,
) -> Result<Value, String> {
    let owner = {
        let mut owners = state.0.backup_owners.lock().await;
        let next = owners.len() as u64 + 1;
        *owners.entry(label.to_string()).or_insert(next)
    };
    call_host(
        app,
        HostMethod::RecallBackup,
        serde_json::json!({"command":command,"args":args,"owner":owner}),
    )
    .await
}
async fn dispatch(
    app: &AppHandle,
    state: &BackgroundJsRuntimeState,
    method: &str,
    payload: Value,
    timeout_ms: Option<u64>,
    host_owned: bool,
) -> Result<Value, WorkerError> {
    let mut process = state.0.process.lock().await;
    start_locked(app, state, &mut process).await?;
    let current = process.as_mut().ok_or("后台 Worker 未运行")?;
    let id = state
        .0
        .request_id
        .fetch_add(1, Ordering::Relaxed)
        .to_string();
    let request = serde_json::json!({
        "protocolVersion": PROTOCOL_VERSION,
        "id": id,
        "method": method,
        "payload": payload,
        "timeoutMs": timeout_ms,
        "hostOwned": host_owned,
    });
    let serialized = format!("{}\n", request);
    if serialized.len() > 128 * 1024 * 1024 {
        return Err("会话数据超出单次传输上限，请先导出并拆分大型会话".into());
    }
    let responses = current.responses.clone();
    let receiver = if host_owned && method == "recall.backupRun" {
        responses.subscribe_host(id.clone(), true).await?
    } else {
        responses.subscribe(id.clone()).await?
    };
    let mut stdin = current.stdin.lock().await;
    let sent = async {
        stdin
            .write_all(serialized.as_bytes())
            .await
            .map_err(|error| WorkerError::from(format!("发送后台 Worker 请求失败: {error}")))?;
        stdin
            .flush()
            .await
            .map_err(|error| WorkerError::from(format!("刷新后台 Worker 请求失败: {error}")))
    }
    .await;
    drop(stdin);
    // Request admission is serialized; waiting for its response must allow cancellation and other calls.
    drop(process);
    if let Err(error) = sent {
        responses.close(error.clone()).await;
        return Err(error);
    }
    if let Some(timeout) = timeout_ms {
        responses.wait(&id, receiver, timeout).await
    } else {
        responses.wait_completion(&id, receiver).await
    }
}

#[tauri::command]
pub async fn background_runtime_get_status(
    app: AppHandle,
    state: State<'_, BackgroundJsRuntimeState>,
) -> Result<BackgroundJsRuntimeStatus, String> {
    let mut process = state.0.process.lock().await;
    let runtime_version = Some(RUNTIME_VERSION.to_string());
    let Some(current) = process.as_mut() else {
        return Ok(BackgroundJsRuntimeStatus {
            available: runtime_directory(&app).is_ok(),
            runtime_version,
            ..Default::default()
        });
    };
    let ready = current
        .child
        .try_wait()
        .map_err(|error| format!("检查后台 Worker 状态失败: {error}"))?
        .is_none()
        && !current.responses.is_closed().await;
    Ok(BackgroundJsRuntimeStatus {
        available: true,
        ready,
        generation: current.generation,
        runtime_version,
        last_heartbeat_at: Some(state.0.last_heartbeat_at.load(Ordering::SeqCst)),
    })
}

#[cfg(test)]
mod response_tests {
    use super::{WorkerFrame, WorkerResponse};
    use serde_json::Value;

    // JSON omits undefined parameters for the private parameter-free read capabilities.
    #[test]
    fn accepts_parameter_free_host_requests() {
        let frame: WorkerFrame = serde_json::from_str(
            r#"{"type":"host-request","id":1,"method":"context.knowledge.listLibraries"}"#,
        )
        .unwrap();
        match frame {
            WorkerFrame::HostRequest { params, .. } => assert_eq!(params, Value::Null),
            _ => panic!("expected host request"),
        }
    }
    #[test]
    fn distinguishes_explicit_null_results_from_missing_results() {
        let response: WorkerResponse =
            serde_json::from_str(r#"{"protocolVersion":2,"id":"r1","ok":true,"result":null}"#)
                .unwrap();
        assert_eq!(response.result, Some(Value::Null));
        let missing: WorkerResponse =
            serde_json::from_str(r#"{"protocolVersion":2,"id":"r1","ok":true}"#).unwrap();
        assert_eq!(missing.result, None);
    }
}
