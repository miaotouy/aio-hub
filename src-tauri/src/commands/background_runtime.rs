use std::path::PathBuf;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};
use tokio::sync::Mutex;

const RUNTIME_VERSION: &str = "0.21.0-bun-worker";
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
    stdin: ChildStdin,
    stdout: Lines<BufReader<ChildStdout>>,
    generation: u64,
}

#[derive(Default)]
struct RuntimeInner {
    process: Mutex<Option<WorkerProcess>>,
    generation: AtomicU64,
    request_id: AtomicU64,
    last_heartbeat_at: AtomicU64,
    closing: AtomicBool,
    shutdown_complete: AtomicBool,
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
                if tokio::time::timeout(std::time::Duration::from_secs(10), state.shutdown())
                    .await
                    .is_err()
                {
                    log::warn!("[BACKGROUND_JS_RUNTIME] 后台退出等待超时，回收进程");
                }
                state.0.shutdown_complete.store(true, Ordering::SeqCst);
                app.exit(code);
            });
        }
        true
    }

    async fn shutdown(&self) {
        let mut process = self.0.process.lock().await;
        if let Some(current) = process.take() {
            let WorkerProcess {
                mut child,
                stdin,
                mut stdout,
                ..
            } = current;
            drop(stdin);
            let drain = async { while let Ok(Some(_)) = stdout.next_line().await {} };
            let (result, _) = tokio::join!(child.wait(), drain);
            if let Err(error) = result {
                log::warn!("[BACKGROUND_JS_RUNTIME] 等待后台退出失败: {error}");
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
    Ready { runtime_version: String },
    Heartbeat { at: Option<u64> },
    Response { response: WorkerResponse },
    KeyState { snapshot: Value },
    ProtocolError { error: WorkerError },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WorkerResponse {
    #[serde(default)]
    protocol_version: u32,
    id: String,
    ok: bool,
    result: Option<Value>,
    error: Option<WorkerError>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkerError {
    code: String,
    message: String,
    #[serde(default)]
    retryable: bool,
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

fn runtime_directory(app: &AppHandle) -> Result<PathBuf, String> {
    if let Some(path) = std::env::var_os("AIO_BACKGROUND_RUNTIME_DIR") {
        return Ok(PathBuf::from(path));
    }
    if cfg!(debug_assertions) {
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
            Ok(None) => return Ok(()),
            Ok(Some(_)) => *process = None,
            Err(error) => return Err(format!("检查后台运行时状态失败: {error}")),
        }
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

    let network = super::llm_proxy::start_llm_proxy_server(0)
        .await
        .map_err(|_| "初始化后台网络能力失败，请重新启动应用".to_string())?;
    let mut command = Command::new(&bun);
    command
        .env_clear()
        .env("AIO_BACKGROUND_INITIALIZE", "1")
        .env(
            "AIO_BACKGROUND_DATA_DIR",
            crate::utils::get_app_data_dir(app.config()),
        )
        .arg(&worker)
        .current_dir(&directory)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .kill_on_drop(true);
    if let Some(path) = std::env::var_os("PATH") {
        command.env("PATH", path);
    }
    for key in ["HOME", "USERPROFILE", "TEMP", "TMP"] {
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
        "network": {"port": network.port, "token": network.token}
    });
    stdin
        .write_all(format!("{}\n", initialization).as_bytes())
        .await
        .map_err(|_| "发送后台能力初始化失败".to_string())?;
    stdin
        .flush()
        .await
        .map_err(|_| "发送后台能力初始化失败".to_string())?;
    let generation = state.0.generation.fetch_add(1, Ordering::SeqCst) + 1;
    *process = Some(WorkerProcess {
        child,
        stdin,
        stdout: BufReader::new(stdout).lines(),
        generation,
    });

    let ready = async {
        let current = process.as_mut().expect("worker inserted");
        loop {
            let line = current
                .stdout
                .next_line()
                .await
                .map_err(|error| format!("读取后台 Worker 启动状态失败: {error}"))?
                .ok_or_else(|| "后台 Worker 启动时退出".to_string())?;
            let frame: WorkerFrame = serde_json::from_str(&line)
                .map_err(|error| format!("后台 Worker 启动协议无效: {error}"))?;
            match frame {
                WorkerFrame::Ready { runtime_version } if runtime_version == RUNTIME_VERSION => {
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
                WorkerFrame::Response { .. } | WorkerFrame::KeyState { .. } => {
                    return Err("后台 Worker 在就绪前返回了请求结果".into());
                }
            }
        }
    };

    match tokio::time::timeout(std::time::Duration::from_millis(READY_TIMEOUT_MS), ready).await {
        Ok(Ok(())) => Ok(()),
        Ok(Err(error)) => {
            if let Some(mut failed) = process.take() {
                let _ = failed.child.start_kill();
            }
            Err(error)
        }
        Err(_) => {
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
        "runtime.ping"
            | "runtime.getInfo"
            | "channels.resolveCandidates"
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

    let mut process = state.0.process.lock().await;
    start_locked(&app, &state, &mut process).await?;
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
    });
    current
        .stdin
        .write_all(format!("{}\n", request).as_bytes())
        .await
        .map_err(|error| format!("发送后台 Worker 请求失败: {error}"))?;
    current
        .stdin
        .flush()
        .await
        .map_err(|error| format!("刷新后台 Worker 请求失败: {error}"))?;

    tokio::time::timeout(std::time::Duration::from_millis(timeout_ms), async {
        loop {
            let line = current
                .stdout
                .next_line()
                .await
                .map_err(|error| format!("读取后台 Worker 响应失败: {error}"))?
                .ok_or_else(|| "后台 Worker 已退出".to_string())?;
            let frame: WorkerFrame = serde_json::from_str(&line)
                .map_err(|error| format!("后台 Worker 响应协议无效: {error}"))?;
            match frame {
                WorkerFrame::Heartbeat { at } => {
                    state
                        .0
                        .last_heartbeat_at
                        .store(at.unwrap_or_else(now_millis), Ordering::SeqCst);
                }
                WorkerFrame::Response { response } if response.id == id => {
                    if response.protocol_version != PROTOCOL_VERSION {
                        return Err(WorkerError {
                            code: "PROTOCOL_VERSION_MISMATCH".into(),
                            message: "后台通信版本不匹配，请重启应用".into(),
                            retryable: false,
                        });
                    }
                    return if response.ok {
                        response
                            .result
                            .ok_or_else(|| WorkerError::from("后台 Worker 响应缺少结果"))
                    } else {
                        let error = response.error.unwrap_or(WorkerError {
                            code: "RUNTIME_CALL_FAILED".into(),
                            message: "后台 Worker 请求失败".into(),
                            retryable: false,
                        });
                        Err(error)
                    };
                }
                WorkerFrame::KeyState { snapshot } => {
                    let _ = app.emit("llm://key-state", snapshot);
                }
                WorkerFrame::ProtocolError { error } => {
                    return Err(error);
                }
                WorkerFrame::Ready { .. } | WorkerFrame::Response { .. } => {}
            }
        }
    })
    .await
    .map_err(|_| WorkerError {
        code: "RUNTIME_CALL_TIMEOUT".into(),
        message: "后台 Worker 请求超时".into(),
        retryable: true,
    })?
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
        .is_none();
    Ok(BackgroundJsRuntimeStatus {
        available: true,
        ready,
        generation: current.generation,
        runtime_version,
        last_heartbeat_at: Some(state.0.last_heartbeat_at.load(Ordering::SeqCst)),
    })
}
