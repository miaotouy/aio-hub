// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
use napi::bindgen_prelude::*;
use napi_derive::napi;
#[path = "../../../src-tauri/src/system_wallpaper_core.rs"]
mod core;

#[napi]
pub async fn get_system_wallpapers() -> Result<String> {
    let wallpapers = tokio::task::spawn_blocking(core::get_system_wallpapers)
        .await
        .map_err(|e| Error::from_reason(e.to_string()))?
        .map_err(Error::from_reason)?;
    serde_json::to_string(&wallpapers).map_err(|e| Error::from_reason(e.to_string()))
}
