// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
#[path = "../color_picker_batch_core.rs"]
mod core;
pub use core::{
    AnalyzeImagesRequest, AnalyzeItemResult, BatchImageCandidate, BatchOrganizeResult,
    DiskSpaceResult, OrganizeImagesRequest, ScanImagesRequest,
};
use tauri::{AppHandle, Emitter};

#[tauri::command]
pub async fn color_picker_scan_images(
    app: AppHandle,
    request: ScanImagesRequest,
) -> Result<Vec<BatchImageCandidate>, String> {
    core::prepare_scan(&request.scan_id)?;
    tokio::task::spawn_blocking(move || {
        core::color_picker_scan_images(request, |progress| {
            let _ = app.emit("color_picker_batch_progress", progress);
        })
    })
    .await
    .map_err(|e| format!("图片扫描后台任务失败: {e}"))?
}
#[tauri::command]
pub fn color_picker_cancel_scan(scan_id: String) -> Result<(), String> {
    core::color_picker_cancel_scan(scan_id)
}
#[tauri::command]
pub async fn color_picker_analyze_images(
    app: AppHandle,
    request: AnalyzeImagesRequest,
) -> Result<Vec<AnalyzeItemResult>, String> {
    core::prepare_analysis(&request.task_id)?;
    tokio::task::spawn_blocking(move || {
        core::analyze_images(request, |progress| {
            let _ = app.emit("color_picker_analyze_progress", progress);
        })
    })
    .await
    .map_err(|e| format!("颜色分析后台任务失败: {e}"))?
}
#[tauri::command]
pub fn color_picker_cancel_analyze(task_id: String) -> Result<(), String> {
    core::color_picker_cancel_analyze(task_id)
}
#[tauri::command]
pub fn color_picker_check_disk_space(
    target_directory: String,
    required_bytes: u64,
) -> Result<DiskSpaceResult, String> {
    core::color_picker_check_disk_space(target_directory, required_bytes)
}
#[tauri::command]
pub fn color_picker_check_symlink_permission(test_directory: String) -> Result<bool, String> {
    core::color_picker_check_symlink_permission(test_directory)
}
#[tauri::command]
pub fn color_picker_organize_images(
    request: OrganizeImagesRequest,
) -> Result<BatchOrganizeResult, String> {
    core::color_picker_organize_images(request)
}
