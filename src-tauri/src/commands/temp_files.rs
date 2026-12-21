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

//! 应用共享临时文件的写入、回收与启动清理。

use serde::Deserialize;
use std::path::PathBuf;
use tauri::AppHandle;
use uuid::Uuid;

/// 临时文件数据
#[derive(Debug, Deserialize)]
pub struct FileData {
    /// 文件名（不含路径）
    pub filename: String,
    /// 文件内容（base64 编码）
    pub content_base64: String,
}

/// 写入临时文件
///
/// 将前端传来的二进制数据写入共享临时目录，返回完整路径列表。
#[tauri::command]
pub async fn write_temp_files(
    app: AppHandle,
    source: String,
    files: Vec<FileData>,
) -> Result<Vec<String>, String> {
    let temp_dir = get_shared_temp_dir(&app);
    let source_dir = temp_dir.join(&source);
    std::fs::create_dir_all(&source_dir).map_err(|e| format!("创建临时目录失败: {}", e))?;

    let mut paths = Vec::with_capacity(files.len());

    for file in &files {
        let timestamp = chrono::Utc::now().format("%Y%m%d%H%M%S");
        let file_uuid = Uuid::new_v4();
        let safe_filename = format!("{}_{}_{}", source, timestamp, file_uuid);
        // 保留原始扩展名
        let ext = std::path::Path::new(&file.filename)
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("bin");
        let final_filename = format!("{}.{}", safe_filename, ext);
        let file_path = source_dir.join(&final_filename);

        // 解码 base64 并写入
        use base64::Engine as _;
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(&file.content_base64)
            .map_err(|e| format!("base64 解码失败: {}", e))?;

        std::fs::write(&file_path, &bytes).map_err(|e| format!("写入文件失败: {}", e))?;

        paths.push(file_path.to_string_lossy().to_string());
    }

    log::info!(
        "[SIDECAR_RESIDENT] 写入 {} 个临时文件到 {}",
        files.len(),
        source_dir.display()
    );

    Ok(paths)
}

/// 清理临时文件
///
/// 批量删除指定的临时文件。
#[tauri::command]
pub async fn cleanup_temp_files(paths: Vec<String>) -> Result<(), String> {
    let mut deleted = 0usize;
    let mut errors = Vec::new();

    for path_str in &paths {
        let path = std::path::Path::new(path_str);
        // 安全检查：只允许删除共享临时目录下的文件
        if !is_in_shared_temp_dir(path) {
            errors.push(format!("路径不在共享临时目录内: {}", path_str));
            continue;
        }

        match std::fs::remove_file(path) {
            Ok(_) => deleted += 1,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                // 文件已不存在，忽略
                deleted += 1;
            }
            Err(e) => {
                errors.push(format!("删除文件失败 {}: {}", path_str, e));
            }
        }
    }

    log::info!(
        "[SIDECAR_RESIDENT] 清理临时文件: {}/{} 成功, {} 失败",
        deleted,
        paths.len(),
        errors.len()
    );

    if errors.is_empty() {
        Ok(())
    } else {
        Err(format!("部分文件删除失败: {}", errors.join("; ")))
    }
}

/// 启动时清理过期临时文件（超过 24 小时）
pub fn cleanup_expired_temp_files(app: &AppHandle) {
    let temp_dir = get_shared_temp_dir(app);
    if !temp_dir.exists() {
        return;
    }

    let max_age = std::time::Duration::from_secs(24 * 60 * 60); // 24 小时
    let mut cleaned = 0usize;

    if let Ok(entries) = std::fs::read_dir(&temp_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                // 递归清理子目录
                if let Ok(sub_entries) = std::fs::read_dir(&path) {
                    for sub_entry in sub_entries.flatten() {
                        let sub_path = sub_entry.path();
                        if sub_path.is_file() {
                            if let Ok(metadata) = std::fs::metadata(&sub_path) {
                                if let Ok(modified) = metadata.modified() {
                                    if let Ok(duration) = modified.elapsed() {
                                        if duration > max_age {
                                            let _ = std::fs::remove_file(&sub_path);
                                            cleaned += 1;
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    if cleaned > 0 {
        log::info!(
            "[SIDECAR_RESIDENT] 启动清理：已删除 {} 个过期临时文件",
            cleaned
        );
    }
}

// ============================================================================
// 辅助函数
// ============================================================================

/// 获取共享临时目录路径
fn get_shared_temp_dir(app: &AppHandle) -> PathBuf {
    let app_data_dir = crate::get_app_data_dir(app.config());
    app_data_dir.join("temp").join("aiohub-shared")
}

/// 检查路径是否在共享临时目录下（安全校验）
fn is_in_shared_temp_dir(path: &std::path::Path) -> bool {
    // 规范化路径
    let normalized = if path.is_absolute() {
        path.to_path_buf()
    } else {
        match std::env::current_dir() {
            Ok(cwd) => cwd.join(path),
            Err(_) => return false,
        }
    };

    // 使用 canonicalize 解析符号链接和相对路径
    let canonical = match normalized.canonicalize() {
        Ok(p) => p,
        Err(_) => normalized,
    };

    // 检查路径中是否包含 aiohub-shared
    canonical.to_string_lossy().contains("aiohub-shared")
}
