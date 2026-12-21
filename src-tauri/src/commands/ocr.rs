// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

pub use crate::ocr::OcrResult;

#[tauri::command]
pub async fn check_native_ocr_availability() -> Result<(), String> {
    tokio::task::spawn_blocking(|| crate::ocr::check_native_ocr_availability(&Default::default()))
        .await
        .map_err(|e| format!("系统 OCR 任务失败: {e}"))?
}
#[tauri::command]
pub async fn native_ocr(image_data: String) -> Result<OcrResult, String> {
    tokio::task::spawn_blocking(move || crate::ocr::native_ocr(&image_data, &Default::default()))
        .await
        .map_err(|e| format!("系统 OCR 任务失败: {e}"))?
}

/// 屏幕区域截屏：抓取屏幕指定物理坐标区域 (x, y, width, height) 的像素，
/// 计算 aHash 并与 last_hash 对比。若汉明距离小于 threshold，则判定为无变化，
/// 不进行 PNG 编码，直接返回 changed: false。否则进行 PNG 编码并返回 changed: true。
/// 用于“实时字幕 OCR”工具的高频低开销采样。
///
/// 注意：参数均为**物理像素**坐标（相对于主显示器左上角，跨屏时可为负值）。
#[cfg(windows)]
#[tauri::command]
pub fn capture_screen_rect(
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    last_hash: Option<String>,
    threshold: Option<i32>,
) -> Result<crate::screen_capture::CaptureResult, String> {
    crate::screen_capture::capture_screen_rect(
        x,
        y,
        width,
        height,
        last_hash,
        threshold,
        &Default::default(),
    )
}
