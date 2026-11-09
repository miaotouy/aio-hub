// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
use crate::commands::background_runtime::{call_backup, BackgroundJsRuntimeState};
use crate::knowledge::KnowledgeState;
pub use crate::recall::backup_archive::*;
use crate::recall::backup_conversion::import_legacy_backup_to_knowledge;
use crate::recall::state::RecallState;
use serde_json::{json, Value};
use std::path::Path;
use tauri::{AppHandle, State, WebviewWindow};
use uuid::Uuid;

#[tauri::command]
pub async fn recall_export_backup(
    app: AppHandle,
    state: State<'_, BackgroundJsRuntimeState>,
    webview_window: WebviewWindow,
    recall_id: Uuid,
    target_directory: String,
) -> Result<Value, String> {
    call_backup(
        &app,
        &state,
        webview_window.label(),
        "recall_export_backup",
        json!({"recallId":recall_id,"targetDirectory":target_directory}),
    )
    .await
}

#[tauri::command]
pub async fn recall_export_backups(
    app: AppHandle,
    state: State<'_, BackgroundJsRuntimeState>,
    webview_window: WebviewWindow,
    recall_ids: Vec<Uuid>,
    target_directory: String,
) -> Result<Value, String> {
    call_backup(
        &app,
        &state,
        webview_window.label(),
        "recall_export_backups",
        json!({"recallIds":recall_ids,"targetDirectory":target_directory}),
    )
    .await
}

#[tauri::command]
pub async fn recall_import_backup(
    app: AppHandle,
    state: State<'_, BackgroundJsRuntimeState>,
    webview_window: WebviewWindow,
    source_path: String,
    source_entry: Option<String>,
    options: BackupImportOptions,
) -> Result<Value, String> {
    call_backup(
        &app,
        &state,
        webview_window.label(),
        "recall_import_backup",
        json!({"sourcePath":source_path,"sourceEntry":source_entry,"options":options}),
    )
    .await
}

#[tauri::command]
pub async fn recall_cancel_backup_operation(
    app: AppHandle,
    state: State<'_, BackgroundJsRuntimeState>,
    webview_window: WebviewWindow,
) -> Result<Value, String> {
    call_backup(
        &app,
        &state,
        webview_window.label(),
        "recall_cancel_backup_operation",
        json!({}),
    )
    .await
}
#[tauri::command]
pub async fn recall_inspect_backup(
    _app: AppHandle,
    state: State<'_, RecallState>,
    source_path: String,
) -> Result<BackupInspectResult, String> {
    let _operation = state.enter()?;
    crate::recall::backup_archive::recall_inspect_backup(state.repository()?.as_ref(), source_path)
}

#[tauri::command]
pub async fn recall_inspect_backups(
    _app: AppHandle,
    state: State<'_, RecallState>,
    source_path: String,
) -> Result<Vec<BackupInspectItem>, String> {
    let _operation = state.enter()?;
    crate::recall::backup_archive::recall_inspect_backups(state.repository()?.as_ref(), source_path)
}

#[tauri::command]
pub async fn recall_import_legacy_backup_to_knowledge(
    state: State<'_, KnowledgeState>,
    source_path: String,
    source_entry: Option<String>,
) -> Result<LegacyKnowledgeImportReport, String> {
    import_legacy_backup_to_knowledge(
        state.repository()?.as_ref(),
        Path::new(&source_path),
        source_entry.as_deref(),
    )
}
