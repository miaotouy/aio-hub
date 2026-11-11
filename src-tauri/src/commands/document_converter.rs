// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
//! Native command compatibility; Bun owns converter discovery, processes and workspaces.
use serde_json::{json, Value};
use tauri::AppHandle;

#[tauri::command]
pub async fn detect_libreoffice_path(app: AppHandle) -> Result<Option<String>, String> {
    serde_json::from_value(
        super::asset_manager::call(&app, "detect_libreoffice_path", json!({})).await?,
    )
    .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn detect_asset_manager_document_converters(app: AppHandle) -> Result<Value, String> {
    super::asset_manager::call(&app, "detect_asset_manager_document_converters", json!({})).await
}

#[tauri::command]
pub async fn check_asset_manager_document_converter(
    app: AppHandle,
    provider: Option<String>,
    path: Option<String>,
) -> Result<Value, String> {
    super::asset_manager::call(
        &app,
        "check_asset_manager_document_converter",
        json!({ "provider": provider, "path": path }),
    )
    .await
}

#[tauri::command]
pub async fn convert_legacy_document(
    app: AppHandle,
    path: String,
) -> Result<Option<String>, String> {
    serde_json::from_value(
        super::asset_manager::call(&app, "convert_legacy_document", json!({ "path": path }))
            .await?,
    )
    .map_err(|error| error.to_string())
}
