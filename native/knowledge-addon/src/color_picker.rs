// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
use napi::bindgen_prelude::*;
use napi_derive::napi;
use serde_json::{json, Value};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    mpsc, Mutex,
};
use std::time::Duration;
#[path = "../../../src-tauri/src/color_picker_batch_core.rs"]
mod core;

#[napi]
pub struct ColorPickerRuntime {
    kind: String,
    id: String,
    started: AtomicBool,
    sender: mpsc::SyncSender<Value>,
    receiver: Mutex<mpsc::Receiver<Value>>,
}
#[napi]
impl ColorPickerRuntime {
    #[napi(constructor)]
    pub fn new(kind: String) -> Result<Self> {
        let id = uuid::Uuid::new_v4().to_string();
        match kind.as_str() {
            "scan" => core::prepare_scan(&id),
            "analyze" => core::prepare_analysis(&id),
            _ => return Err(Error::from_reason("未知图片批处理任务")),
        }
        .map_err(Error::from_reason)?;
        let (sender, receiver) = mpsc::sync_channel(8);
        Ok(Self {
            kind,
            id,
            started: AtomicBool::new(false),
            sender,
            receiver: Mutex::new(receiver),
        })
    }
    #[napi]
    pub fn cancel(&self) {
        if self.kind == "scan" {
            let _ = core::color_picker_cancel_scan(self.id.clone());
        } else {
            let _ = core::color_picker_cancel_analyze(self.id.clone());
        }
    }
    #[napi]
    pub fn drain_events(&self) -> Result<String> {
        let receiver = self
            .receiver
            .lock()
            .map_err(|_| Error::from_reason("图片事件队列不可用"))?;
        serde_json::to_string(&receiver.try_iter().collect::<Vec<_>>())
            .map_err(|e| Error::from_reason(e.to_string()))
    }
    #[napi]
    pub async fn run(&self, configuration: String) -> Result<String> {
        if self.started.swap(true, Ordering::SeqCst) {
            return Err(Error::from_reason("图片任务已启动"));
        }
        let kind = self.kind.clone();
        let id = self.id.clone();
        let sender = self.sender.clone();
        tokio::task::spawn_blocking(move || {
            let _cleanup = scopeguard::guard((), |_| core::clear_task(&kind, &id));
            let emit = |mut message| loop {
                match sender.try_send(message) {
                    Ok(()) | Err(mpsc::TrySendError::Disconnected(_)) => break,
                    Err(mpsc::TrySendError::Full(pending)) => {
                        message = pending;
                        std::thread::sleep(Duration::from_millis(5));
                    }
                }
            };
            let result = if kind == "scan" {
                let mut request: core::ScanImagesRequest = serde_json::from_str(&configuration)
                    .map_err(|e| Error::from_reason(e.to_string()))?;
                let original_id = request.scan_id.clone();
                request.scan_id = id.clone();
                let results = core::color_picker_scan_images(request, |mut progress| {
                    progress.scan_id = original_id.clone();
                    emit(json!({ "event": "color_picker_batch_progress", "payload": progress }));
                })
                .map_err(Error::from_reason)?;
                serde_json::to_value(results)
            } else {
                let mut request: core::AnalyzeImagesRequest = serde_json::from_str(&configuration)
                    .map_err(|e| Error::from_reason(e.to_string()))?;
                let original_id = request.task_id.clone();
                request.task_id = id.clone();
                let results = core::analyze_images(request, |mut progress| {
                    progress.task_id = original_id.clone();
                    emit(json!({ "event": "color_picker_analyze_progress", "payload": progress }));
                })
                .map_err(Error::from_reason)?;
                serde_json::to_value(results)
            }
            .map_err(|e| Error::from_reason(e.to_string()))?;
            serde_json::to_string(&result).map_err(|e| Error::from_reason(e.to_string()))
        })
        .await
        .map_err(|e| Error::from_reason(e.to_string()))?
    }
}
impl Drop for ColorPickerRuntime {
    fn drop(&mut self) {
        core::clear_task(&self.kind, &self.id);
    }
}
#[napi]
pub async fn color_picker_command(command: String, args_json: String) -> Result<String> {
    tokio::task::spawn_blocking(move || {
        let args: Value =
            serde_json::from_str(&args_json).map_err(|e| Error::from_reason(e.to_string()))?;
        let text = |key: &str| {
            args.get(key)
                .and_then(Value::as_str)
                .map(str::to_string)
                .ok_or_else(|| Error::from_reason(format!("缺少参数: {key}")))
        };
        let result = match command.as_str() {
            "color_picker_check_disk_space" => serde_json::to_value(
                core::color_picker_check_disk_space(
                    text("targetDirectory")?,
                    args.get("requiredBytes")
                        .and_then(Value::as_u64)
                        .ok_or_else(|| Error::from_reason("磁盘空间参数无效"))?,
                )
                .map_err(Error::from_reason)?,
            ),
            "color_picker_check_symlink_permission" => serde_json::to_value(
                core::color_picker_check_symlink_permission(text("testDirectory")?)
                    .map_err(Error::from_reason)?,
            ),
            "color_picker_organize_images" => {
                let request = serde_json::from_value(
                    args.get("request")
                        .cloned()
                        .ok_or_else(|| Error::from_reason("缺少归档请求"))?,
                )
                .map_err(|e| Error::from_reason(e.to_string()))?;
                serde_json::to_value(
                    core::color_picker_organize_images(request).map_err(Error::from_reason)?,
                )
            }
            _ => return Err(Error::from_reason("未知图片批处理命令")),
        }
        .map_err(|e| Error::from_reason(e.to_string()))?;
        serde_json::to_string(&result).map_err(|e| Error::from_reason(e.to_string()))
    })
    .await
    .map_err(|e| Error::from_reason(e.to_string()))?
}
