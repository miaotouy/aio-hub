// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
//! Native compatibility commands. Bun owns every asset file and catalog mutation.
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};
pub(crate) async fn call(app: &AppHandle, command: &str, args: Value) -> Result<Value, String> {
    super::background_runtime::call_host(
        app,
        super::background_runtime::HostMethod::Assets,
        json!({"command":command,"args":args}),
    )
    .await
}

#[tauri::command]
pub async fn get_asset_base_path(app: AppHandle) -> Result<String, String> {
    serde_json::from_value(call(&app, "get_asset_base_path", json!({})).await?)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn import_asset_from_path(
    app: AppHandle,
    original_path: String,
    options: Option<Value>,
) -> Result<Value, String> {
    call(
        &app,
        "import_asset_from_path",
        json!({"originalPath":original_path,"options":options}),
    )
    .await
}

#[tauri::command]
pub async fn import_asset_from_bytes(
    app: AppHandle,
    bytes: Vec<u8>,
    original_name: String,
    options: Option<Value>,
) -> Result<Value, String> {
    call(
        &app,
        "import_asset_from_bytes",
        json!({"bytes":bytes,"originalName":original_name,"options":options}),
    )
    .await
}

#[tauri::command]
pub async fn save_asset_thumbnail(
    app: AppHandle,
    asset_id: String,
    base64_data: String,
) -> Result<Value, String> {
    call(
        &app,
        "save_asset_thumbnail",
        json!({"assetId":asset_id,"base64Data":base64_data}),
    )
    .await
}

#[tauri::command]
pub async fn get_asset_binary(app: AppHandle, relative_path: String) -> Result<Value, String> {
    call(
        &app,
        "get_asset_binary",
        json!({"relativePath":relative_path}),
    )
    .await
}

#[tauri::command]
pub async fn get_asset_base64(app: AppHandle, relative_path: String) -> Result<Value, String> {
    call(
        &app,
        "get_asset_base64",
        json!({"relativePath":relative_path}),
    )
    .await
}

#[tauri::command]
pub async fn list_all_assets(app: AppHandle) -> Result<Value, String> {
    call(&app, "list_all_assets", json!({})).await
}

#[tauri::command]
pub async fn read_text_file(app: AppHandle, relative_path: String) -> Result<Value, String> {
    call(
        &app,
        "read_text_file",
        json!({"relativePath":relative_path}),
    )
    .await
}

#[tauri::command]
pub async fn rebuild_hash_index(app: AppHandle) -> Result<Value, String> {
    call(&app, "rebuild_hash_index", json!({})).await
}

#[tauri::command]
pub async fn delete_asset(
    app: AppHandle,
    asset_id: String,
    relative_path: String,
) -> Result<Value, String> {
    call(
        &app,
        "delete_asset",
        json!({"assetId":asset_id,"relativePath":relative_path}),
    )
    .await
}

#[tauri::command]
pub async fn find_duplicate_files(app: AppHandle) -> Result<Value, String> {
    call(&app, "find_duplicate_files", json!({})).await
}

#[tauri::command]
pub async fn list_assets_paginated(app: AppHandle, payload: Value) -> Result<Value, String> {
    call(&app, "list_assets_paginated", json!({"payload":payload})).await
}

#[tauri::command]
pub async fn get_asset_stats(app: AppHandle) -> Result<Value, String> {
    call(&app, "get_asset_stats", json!({})).await
}

#[tauri::command]
pub async fn rebuild_catalog_index(app: AppHandle) -> Result<Value, String> {
    call(&app, "rebuild_catalog_index", json!({})).await
}

#[tauri::command]
pub async fn remove_asset_source(
    app: AppHandle,
    asset_id: String,
    source_module: String,
) -> Result<Value, String> {
    call(
        &app,
        "remove_asset_source",
        json!({"assetId":asset_id,"sourceModule":source_module}),
    )
    .await
}

#[tauri::command]
pub async fn add_asset_source(
    app: AppHandle,
    asset_id: String,
    origin: Value,
) -> Result<Value, String> {
    call(
        &app,
        "add_asset_source",
        json!({"assetId":asset_id,"origin":origin}),
    )
    .await
}

#[tauri::command]
pub async fn remove_asset_completely(app: AppHandle, asset_id: String) -> Result<Value, String> {
    call(&app, "remove_asset_completely", json!({"assetId":asset_id})).await
}

#[tauri::command]
pub async fn remove_assets_completely(
    app: AppHandle,
    asset_ids: Vec<String>,
) -> Result<Value, String> {
    call(
        &app,
        "remove_assets_completely",
        json!({"assetIds":asset_ids}),
    )
    .await
}

#[tauri::command]
pub async fn find_asset_by_hash(
    app: AppHandle,
    hash: String,
    source_to_add: Option<Value>,
) -> Result<Value, String> {
    call(
        &app,
        "find_asset_by_hash",
        json!({"hash":hash,"sourceToAdd":source_to_add}),
    )
    .await
}

#[tauri::command]
pub async fn update_asset_derived_data(
    app: AppHandle,
    asset_id: String,
    key: String,
    data: Value,
) -> Result<Value, String> {
    call(
        &app,
        "update_asset_derived_data",
        json!({"assetId":asset_id,"key":key,"data":data}),
    )
    .await
}

#[tauri::command]
pub async fn remove_asset_derived_data(
    app: AppHandle,
    asset_id: String,
    key: String,
) -> Result<Value, String> {
    call(
        &app,
        "remove_asset_derived_data",
        json!({"assetId":asset_id,"key":key}),
    )
    .await
}

#[tauri::command]
pub async fn get_asset_by_id(app: AppHandle, asset_id: String) -> Result<Value, String> {
    call(&app, "get_asset_by_id", json!({"assetId":asset_id})).await
}

#[tauri::command]
pub async fn update_audio_waveform(
    app: AppHandle,
    asset_id: String,
    waveform: Vec<u8>,
) -> Result<Value, String> {
    call(
        &app,
        "update_audio_waveform",
        json!({"assetId":asset_id,"waveform":waveform}),
    )
    .await
}
pub fn emit_import_progress(
    app: &AppHandle,
    original_path: &str,
    phase: &str,
    detail: Option<String>,
    converted_name: Option<String>,
) {
    let progress = json!({"originalPath":original_path,"phase":phase,"detail":detail,"convertedName":converted_name});
    if let Err(e) = app.emit("asset-import-progress", &progress) {
        log::debug!("[AssetImport] 发出 asset-import-progress 事件失败: {}", e);
    }
}
