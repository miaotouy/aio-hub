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

use lazy_static::lazy_static;
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime};
use tauri::AppHandle;

pub use crate::file_operation_types::OperationLog;

// 全局操作日志历史（最多保存100条）
lazy_static! {
    static ref OPERATION_LOGS: Mutex<Vec<OperationLog>> = Mutex::new(Vec::new());
    // 所有 WebView 共用此锁。前端日志文件的日期切换、大小滚动和追加必须在同一
    // 临界区内完成，避免多窗口同时轮转时覆盖或丢失记录。
    static ref APP_LOG_WRITE_LOCK: Mutex<()> = Mutex::new(());
    static ref APP_LOG_LAST_CLEANUP_DATE: Mutex<Option<String>> = Mutex::new(None);
}

// 添加操作日志
pub(crate) fn add_operation_log(log: OperationLog) {
    if let Ok(mut logs) = OPERATION_LOGS.lock() {
        logs.push(log);
        // 只保留最近100条
        if logs.len() > 100 {
            logs.remove(0);
        }
    }
}

// 获取最新的操作日志
#[tauri::command]
pub fn get_latest_operation_log() -> Option<OperationLog> {
    if let Ok(logs) = OPERATION_LOGS.lock() {
        logs.last().cloned()
    } else {
        None
    }
}

// 获取所有操作日志
#[tauri::command]
pub fn get_all_operation_logs() -> Vec<OperationLog> {
    if let Ok(logs) = OPERATION_LOGS.lock() {
        logs.clone()
    } else {
        Vec::new()
    }
}

// Shared Rust regex engine; legacy snake_case batch results remain the public contract.
pub use crate::regex_file_core::{ProcessResult, RegexRule, RegexValidation};

#[tauri::command]
pub async fn process_files_with_regex(
    file_paths: Vec<String>,
    output_dir: String,
    rules: Vec<RegexRule>,
    force_txt: Option<bool>,
    filename_suffix: Option<String>,
) -> Result<ProcessResult, String> {
    tokio::task::spawn_blocking(move || {
        crate::regex_file_core::process_files_with_regex(
            file_paths, output_dir, rules, force_txt, filename_suffix,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn validate_regex_pattern(regex: String) -> RegexValidation {
    crate::regex_file_core::validate_regex_pattern(regex)
}

// 检测是否跨盘/跨设备移动

fn resolve_path_for_security_impl(path: &Path) -> Result<PathBuf, String> {
    if !path.is_absolute() {
        return Err(format!("安全路径解析要求绝对路径: {}", path.display()));
    }
    // 逐段解析现有祖先，先跟随符号链接再处理后续的 ..。
    // 提前做词法折叠会把 link/../file 与实际 OS 访问的路径混为一处。
    let mut resolved = PathBuf::new();
    let mut missing = false;
    for component in path.components() {
        match component {
            Component::Prefix(prefix) => resolved.push(prefix.as_os_str()),
            Component::RootDir => {
                resolved.push(component.as_os_str());
                resolved = fs::canonicalize(&resolved)
                    .map_err(|error| format!("解析根目录失败 {}: {error}", resolved.display()))?;
            }
            Component::CurDir => {}
            Component::ParentDir => {
                if missing {
                    return Err(format!("无法解析不存在目录后的父路径: {}", path.display()));
                }
                resolved.pop();
            }
            Component::Normal(part) => {
                resolved.push(part);
                match fs::symlink_metadata(&resolved) {
                    Ok(_) => {
                        resolved = fs::canonicalize(&resolved).map_err(|error| {
                            format!("解析真实路径失败 {}: {error}", resolved.display())
                        })?;
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => missing = true,
                    Err(error) => {
                        return Err(format!(
                            "读取路径元数据失败 {}: {error}",
                            resolved.display()
                        ))
                    }
                }
            }
        }
    }
    Ok(resolved)
}

#[cfg(test)]
mod security_path_tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn resolves_the_nearest_existing_ancestor_for_new_paths() {
        let temp = tempdir().unwrap();
        let existing = temp.path().join("allowed");
        fs::create_dir_all(&existing).unwrap();
        let target = existing.join("new").join("file.txt");

        let resolved = resolve_path_for_security_impl(&target).unwrap();
        assert_eq!(
            resolved,
            fs::canonicalize(&existing)
                .unwrap()
                .join("new")
                .join("file.txt")
        );
    }

    #[test]
    fn resolves_root_and_new_children_with_the_same_canonical_prefix() {
        let temp = tempdir().unwrap();
        let root = temp.path().ancestors().last().unwrap();
        let canonical_root = fs::canonicalize(root).unwrap();
        assert_eq!(
            resolve_path_for_security_impl(root).unwrap(),
            canonical_root
        );
        let missing = root.join(format!("aio-security-{}", uuid::Uuid::new_v4()));
        assert!(resolve_path_for_security_impl(&missing)
            .unwrap()
            .starts_with(canonical_root));
    }

    #[test]
    fn rejects_relative_paths() {
        assert!(resolve_path_for_security_impl(Path::new("relative/file.txt")).is_err());
    }

    #[test]
    fn resolves_directory_symlinks_before_policy_comparison() {
        let temp = tempdir().unwrap();
        let allowed = temp.path().join("allowed");
        let outside = temp.path().join("outside");
        fs::create_dir_all(&allowed).unwrap();
        fs::create_dir_all(&outside).unwrap();
        let link = allowed.join("link");

        #[cfg(unix)]
        std::os::unix::fs::symlink(&outside, &link).unwrap();

        #[cfg(windows)]
        if std::os::windows::fs::symlink_dir(&outside, &link).is_err() {
            // Windows 未开启开发者模式或缺少创建符号链接权限时跳过。
            return;
        }

        let resolved = resolve_path_for_security_impl(&link.join("file.txt")).unwrap();
        assert_eq!(
            resolved,
            fs::canonicalize(&outside).unwrap().join("file.txt")
        );
    }

    #[cfg(unix)]
    #[test]
    fn resolves_symlinks_before_parent_components_for_existing_and_new_files() {
        let temp = tempdir().unwrap();
        let safe = temp.path().join("safe");
        let outside = temp.path().join("outside");
        fs::create_dir_all(&safe).unwrap();
        fs::create_dir_all(outside.join("sub")).unwrap();
        fs::write(outside.join("secret.txt"), "fixture").unwrap();
        std::os::unix::fs::symlink(outside.join("sub"), safe.join("jump")).unwrap();
        let outside = fs::canonicalize(&outside).unwrap();
        assert_eq!(
            resolve_path_for_security_impl(&safe.join("jump/../secret.txt")).unwrap(),
            outside.join("secret.txt")
        );
        assert_eq!(
            resolve_path_for_security_impl(&safe.join("jump/../new/file.txt")).unwrap(),
            outside.join("new/file.txt")
        );
        let resolved_target =
            resolve_path_for_security_impl(&safe.join("jump/../../safe/child")).unwrap();
        assert!(path_is_within(&resolved_target, &fs::canonicalize(&safe).unwrap()));
    }
}

#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ExternalTransferSecurityRule {
    pub path: String,
    #[serde(rename = "type")]
    pub rule_type: String,
}

fn path_is_within(target: &Path, root: &Path) -> bool {
    #[cfg(windows)]
    {
        let target = target.to_string_lossy().replace('\\', "/").to_lowercase();
        let root = root.to_string_lossy().replace('\\', "/").to_lowercase();
        target == root || target.starts_with(&format!("{}/", root.trim_end_matches('/')))
    }
    #[cfg(not(windows))]
    {
        target == root || target.starts_with(root)
    }
}

// Tauri 命令：检查路径是否存在
#[tauri::command]
pub fn path_exists(path: String) -> bool {
    Path::new(&path).exists()
}

// Tauri 命令：检查路径是否为目录
#[tauri::command]
pub fn is_directory(path: String) -> Result<bool, String> {
    let path = Path::new(&path);
    if !path.exists() {
        return Err(format!("路径不存在: {}", path.display()));
    }
    Ok(path.is_dir())
}

// 文件元数据结构
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileMetadata {
    pub size: u64,
    pub is_file: bool,
    pub is_dir: bool,
    pub modified: Option<u64>,
    pub created: Option<u64>,
}
// Tauri 命令：获取文件元数据
#[tauri::command]
pub fn get_file_metadata(path: String) -> Result<FileMetadata, String> {
    let path = Path::new(&path);

    if !path.exists() {
        return Err(format!("路径不存在: {}", path.display()));
    }

    let metadata = fs::metadata(path).map_err(|e| format!("获取文件元数据失败: {}", e))?;

    let modified = metadata
        .modified()
        .ok()
        .and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok())
        .map(|d| d.as_secs());

    let created = metadata
        .created()
        .ok()
        .and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok())
        .map(|d| d.as_secs());

    Ok(FileMetadata {
        size: metadata.len(),
        is_file: metadata.is_file(),
        is_dir: metadata.is_dir(),
        modified,
        created,
    })
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageDimensions {
    pub width: u32,
    pub height: u32,
}

// Tauri 命令：获取图片尺寸
#[tauri::command]
pub fn get_image_dimensions(path: String) -> Result<ImageDimensions, String> {
    let img = image::image_dimensions(Path::new(&path))
        .map_err(|e| format!("获取图片尺寸失败: {}", e))?;
    Ok(ImageDimensions {
        width: img.0,
        height: img.1,
    })
}

// Tauri 命令：读取文件为二进制数据
#[tauri::command]
pub fn read_file_binary(
    path: String,
    security: Option<AgentFileSecurity>,
) -> Result<Vec<u8>, String> {
    if let Some(scope) = security {
        return scope.read_bytes(Path::new(&path));
    }
    let file_path = Path::new(&path);
    if !file_path.exists() {
        return Err(format!("文件不存在: {}", path));
    }

    let bytes = fs::read(file_path).map_err(|e| format!("读取文件失败: {}", e))?;

    Ok(bytes)
}

// Tauri 命令：读取文件为原始二进制数据（使用 IPC Response 绕过 JSON 序列化）
// 与 read_file_binary 不同，此命令返回 tauri::ipc::Response，
// 前端收到的是 ArrayBuffer 而非 number[]，避免了 3-4x 的传输膨胀
#[tauri::command]
pub fn read_file_binary_raw(path: String) -> Result<tauri::ipc::Response, String> {
    let file_path = Path::new(&path);
    if !file_path.exists() {
        return Err(format!("文件不存在: {}", path));
    }

    let bytes = fs::read(file_path).map_err(|e| format!("读取文件失败: {}", e))?;

    Ok(tauri::ipc::Response::new(bytes))
}

// Tauri 命令：读取文件为base64
#[tauri::command]
pub fn read_file_as_base64(path: String) -> Result<String, String> {
    use base64::{engine::general_purpose, Engine as _};

    let file_path = Path::new(&path);
    if !file_path.exists() {
        return Err(format!("文件不存在: {}", path));
    }

    let bytes = fs::read(file_path).map_err(|e| format!("读取文件失败: {}", e))?;

    Ok(general_purpose::STANDARD.encode(&bytes))
}

// Tauri 命令：获取文件的 MIME 类型
#[tauri::command]
pub fn get_file_mime_type(path: String) -> Result<String, String> {
    let file_path = Path::new(&path);
    if !file_path.exists() {
        return Err(format!("文件不存在: {}", path));
    }

    Ok(crate::utils::mime::guess_mime_type(file_path))
}

pub use crate::file_operation_types::FileValidation;

#[tauri::command]
pub fn validate_file_for_link(
    source_path: String,
    target_dir: String,
    link_type: String,
) -> Result<FileValidation, String> {
    crate::symlink_mover::validate_file_for_link(source_path, target_dir, link_type)
}

#[tauri::command]
pub fn validate_files_for_link(
    source_paths: Vec<String>,
    target_dir: String,
    link_type: String,
) -> Vec<FileValidation> {
    crate::symlink_mover::validate_files_for_link(source_paths, target_dir, link_type)
}

// Tauri 命令：保存上传的文件到应用数据目录
#[tauri::command]
pub async fn save_uploaded_file(
    app: AppHandle,
    file_data: Vec<u8>,
    filename: String,
    subdirectory: String,
) -> Result<String, String> {
    // 获取应用数据目录
    let app_data_dir = crate::get_app_data_dir(app.config());

    // 创建子目录路径
    let target_dir = app_data_dir.join(&subdirectory);

    // 确保目录存在
    if !target_dir.exists() {
        fs::create_dir_all(&target_dir).map_err(|e| format!("创建目录失败: {}", e))?;
    }

    // 构建目标文件路径
    let target_file = target_dir.join(&filename);

    // 写入文件
    fs::write(&target_file, &file_data).map_err(|e| format!("写入文件失败: {}", e))?;

    // 返回相对于应用数据目录的路径
    let relative_path = target_file
        .strip_prefix(&app_data_dir)
        .map_err(|e| format!("生成相对路径失败: {}", e))?;

    Ok(relative_path.to_string_lossy().to_string())
}

// Tauri 命令：删除文件到回收站
#[tauri::command]
pub async fn delete_file_to_trash(
    file_path: String,
    security: Option<AgentFileSecurity>,
) -> Result<String, String> {
    if let Some(ref scope) = security {
        scope.ensure_deletion(Path::new(&file_path))?;
    }
    let path = PathBuf::from(&file_path);

    // 检查文件是否存在
    if !path.exists() {
        return Err(format!("文件不存在: {}", file_path));
    }

    // 使用 trash crate 移到回收站
    trash::delete(&path).map_err(|e| format!("移入回收站失败: {}", e))?;

    Ok(format!("文件已移入回收站: {}", file_path))
}

// 正则验证结果
// Tauri 命令：在文件管理器中显示文件或目录
#[tauri::command]
pub fn open_file_directory(file_path: String) -> Result<String, String> {
    let path = PathBuf::from(&file_path);

    if !path.exists() {
        return Err(format!("路径不存在: {}", file_path));
    }

    #[cfg(target_os = "windows")]
    {
        // Git 返回的相对路径使用 /，Windows Shell 需要原生分隔符。
        let shell_path = PathBuf::from(file_path.replace('/', "\\"));
        if path.is_dir() {
            tauri_plugin_opener::open_path(&shell_path, None::<&str>)
                .map_err(|e| format!("打开目录失败: {}", e))?;
        } else {
            // 原生 Shell API 会规范化路径，避免 Explorer /select 参数的解析歧义。
            tauri_plugin_opener::reveal_item_in_dir(&shell_path)
                .map_err(|e| format!("打开并选中文件失败: {}", e))?;
        }
    }

    #[cfg(target_os = "macos")]
    {
        if path.is_dir() {
            // 是目录，直接打开
            std::process::Command::new("open")
                .arg(&path)
                .spawn()
                .map_err(|e| format!("打开目录失败: {}", e))?;
        } else {
            // 是文件，在 Finder 中显示
            std::process::Command::new("open")
                .arg("-R")
                .arg(&path)
                .spawn()
                .map_err(|e| format!("打开并选中文件失败: {}", e))?;
        }
    }

    #[cfg(target_os = "linux")]
    {
        // On Linux, there's no standard way to select a file.
        // We just open the parent directory.
        let dir_to_open = if path.is_dir() {
            Some(path.as_path())
        } else {
            path.parent()
        };

        if let Some(dir) = dir_to_open {
            std::process::Command::new("xdg-open")
                .arg(dir)
                .spawn()
                .map_err(|e| format!("打开目录失败: {}", e))?;
        } else {
            return Err("无法获取文件所在目录".to_string());
        }
    }

    Ok(format!("已请求在文件管理器中显示: {}", file_path))
}

// Tauri 命令：从应用数据目录复制文件
#[tauri::command]
pub async fn copy_file_to_app_data(
    app: AppHandle,
    source_path: String,
    subdirectory: String,
    new_filename: Option<String>,
) -> Result<String, String> {
    let source = PathBuf::from(&source_path);

    // 检查源文件是否存在
    if !source.exists() {
        return Err(format!("源文件不存在: {}", source_path));
    }

    if !source.is_file() {
        return Err(format!("源路径不是文件: {}", source_path));
    }

    // 获取应用数据目录
    let app_data_dir = crate::get_app_data_dir(app.config());

    // 创建子目录路径
    let target_dir = app_data_dir.join(&subdirectory);

    // 确保目录存在
    if !target_dir.exists() {
        fs::create_dir_all(&target_dir).map_err(|e| format!("创建目录失败: {}", e))?;
    }

    // 确定目标文件名
    let filename = new_filename.unwrap_or_else(|| {
        source
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .to_string()
    });

    // 构建目标文件路径
    let target_file = target_dir.join(&filename);

    // 复制文件
    fs::copy(&source, &target_file).map_err(|e| format!("复制文件失败: {}", e))?;

    // 返回相对于应用数据目录的路径
    let relative_path = target_file
        .strip_prefix(&app_data_dir)
        .map_err(|e| format!("生成相对路径失败: {}", e))?;

    Ok(relative_path.to_string_lossy().to_string())
}

// Tauri 命令：读取应用数据目录下的二进制文件
#[tauri::command]
pub fn read_app_data_file_binary(app: AppHandle, relative_path: String) -> Result<Vec<u8>, String> {
    // 获取应用数据目录
    let app_data_dir = crate::get_app_data_dir(app.config());

    // 构建完整路径
    let full_path = app_data_dir.join(&relative_path);

    // 安全性检查：确保路径仍在 app_data_dir 内
    if !full_path.starts_with(&app_data_dir) {
        return Err("不允许访问应用数据目录之外的路径".to_string());
    }

    if !full_path.exists() {
        return Err(format!("文件不存在: {}", full_path.display()));
    }

    let bytes = fs::read(&full_path).map_err(|e| format!("读取文件失败: {}", e))?;

    Ok(bytes)
}

// Tauri 命令：删除应用数据目录下的整个目录（移入回收站）
#[tauri::command]
pub async fn delete_directory_in_app_data(
    app: AppHandle,
    relative_path: String,
) -> Result<String, String> {
    // 获取应用数据目录
    let app_data_dir = crate::get_app_data_dir(app.config());

    // 构建完整路径
    let full_path = app_data_dir.join(&relative_path);

    // 安全性检查
    if !full_path.starts_with(&app_data_dir) {
        return Err("不允许删除应用数据目录之外的目录".to_string());
    }
    if !full_path.exists() {
        return Err(format!("目录不存在: {}", full_path.display()));
    }
    if !full_path.is_dir() {
        return Err(format!("路径不是一个目录: {}", full_path.display()));
    }

    // 使用 trash crate 移到回收站
    trash::delete(&full_path).map_err(|e| format!("移入回收站失败: {}", e))?;

    Ok(format!("目录已移入回收站: {}", full_path.display()))
}

// Tauri 命令：强制写入文件（绕过前端路径检查，自动创建父目录）
// 安全限制：仅允许写入特定扩展名的文件，防止覆盖系统文件或写入可执行程序
#[tauri::command]
pub async fn write_file_force(path: String, content: Vec<u8>) -> Result<(), String> {
    let file_path = PathBuf::from(&path);

    // 1. 扩展名白名单检查
    let allowed_extensions = [
        // 配置文件
        "json", "yaml", "yml", "toml", "ini", "xml", // 图片资源
        "png", "jpg", "jpeg", "gif", "webp", "svg", "ico", "bmp", "tiff",
        // 文档文本
        "txt", "md", "markdown", "log", // 压缩包
        "zip", "7z", "tar", "gz", "rar",
    ];

    let ext = file_path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_lowercase())
        .unwrap_or_default();

    if !allowed_extensions.contains(&ext.as_str()) {
        return Err(format!("安全限制：不允许写入扩展名为 .{} 的文件", ext));
    }

    // 2. 确保父目录存在
    let start = Instant::now();
    if let Some(parent) = file_path.parent() {
        if !parent.exists() {
            fs::create_dir_all(parent).map_err(|e| format!("创建父目录失败: {}", e))?;
        }
    }
    let dir_duration = start.elapsed();

    // 3. 写入文件
    let write_start = Instant::now();
    fs::write(&file_path, &content).map_err(|e| format!("写入文件失败: {}", e))?;
    let write_duration = write_start.elapsed();

    if dir_duration.as_millis() > 100 || write_duration.as_millis() > 100 {
        log::warn!(
            "[Perf] write_file_force 耗时过长 - 目录: {:?}, 写入: {:?}, 路径: {:?}",
            dir_duration,
            write_duration,
            path
        );
    }

    Ok(())
}

/// Publish a complete export alongside its staging file. False means a name collision.
#[tauri::command]
pub async fn publish_text_file(path: String, content: String) -> Result<bool, String> {
    let target = Path::new(&path);
    let extension = target
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or_default();
    if !target.is_absolute()
        || !matches!(
            extension.to_ascii_lowercase().as_str(),
            "txt" | "md" | "markdown" | "srt" | "vtt"
        )
    {
        return Err("请选择有效的文本导出路径".into());
    }
    let dir = target.parent().ok_or("缺少输出目录")?;
    let mut stage = tempfile::Builder::new()
        .prefix(".aio-translation-")
        .tempfile_in(dir)
        .map_err(|e| format!("无法创建暂存文件：{e}"))?;
    stage
        .write_all(content.as_bytes())
        .map_err(|e| format!("写入译文失败：{e}"))?;
    match stage.into_temp_path().persist_noclobber(target) {
        Ok(()) => Ok(true),
        Err(e) if e.error.kind() == std::io::ErrorKind::AlreadyExists => Ok(false),
        Err(e) => Err(format!("无法保存译文：{}", e.error)),
    }
}

// Tauri 命令：强制写入文本文件（绕过前端路径检查，自动创建父目录）
// 与 write_file_force 不同，此命令直接接受 String 参数，
// 避免了前端 Array.from(Uint8Array) → number[] → IPC JSON 序列化膨胀 3-4x 的问题。
// 适用于写入 JSON、文本等字符串内容的场景。
#[tauri::command]
pub async fn write_text_file_force(
    path: String,
    content: String,
    security: Option<AgentFileSecurity>,
    overwrite: Option<bool>,
) -> Result<(), String> {
    let file_path = PathBuf::from(&path);

    if let Some(ref scope) = security {
        scope.ensure_path(&file_path)?;
        scope.ensure_size(content.len() as u64)?;
    } else {
        // 通用调用方沿用扩展名限制；Agent 受路径规则与大小限制保护。
        let allowed_extensions = [
            // 配置文件
            "json", "yaml", "yml", "toml", "ini", "xml", // 文档文本
            "txt", "md", "markdown", "log",
        ];

        let ext = file_path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_lowercase())
            .unwrap_or_default();

        if !allowed_extensions.contains(&ext.as_str()) {
            return Err(format!(
                "安全限制：write_text_file_force 不允许写入扩展名为 .{} 的文件",
                ext
            ));
        }
    }

    // 2. 确保父目录存在
    if let Some(parent) = file_path.parent() {
        if !parent.exists() {
            fs::create_dir_all(parent).map_err(|e| format!("创建父目录失败: {}", e))?;
        }
    }

    // 3. 直接写入字符串内容
    let start = Instant::now();
    if overwrite == Some(false) {
        // 保留原文件策略通过排他创建实现，避免检查存在性后被其他调用抢占。
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&file_path)
            .map_err(|e| format!("创建文件失败: {e}"))?;
        file.write_all(content.as_bytes())
            .map_err(|e| format!("写入文件失败: {e}"))?;
    } else {
        fs::write(&file_path, content.as_bytes()).map_err(|e| format!("写入文件失败: {e}"))?;
    }
    let write_duration = start.elapsed();

    if write_duration.as_millis() > 100 {
        log::warn!(
            "[Perf] write_text_file_force 写入耗时: {:?}, 大小: {} bytes, 路径: {:?}",
            write_duration,
            content.len(),
            path
        );
    }

    Ok(())
}

// Tauri 命令：强制读取文本文件（绕过前端路径检查）
#[tauri::command]
pub async fn read_text_file_force(
    path: String,
    security: Option<AgentFileSecurity>,
) -> Result<String, String> {
    if let Some(scope) = security {
        return String::from_utf8(scope.read_bytes(Path::new(&path))?)
            .map_err(|e| format!("读取 UTF-8 文本失败: {e}"));
    }
    let file_path = PathBuf::from(&path);

    if !file_path.exists() {
        return Err(format!("文件不存在: {}", path));
    }

    fs::read_to_string(file_path).map_err(|e| format!("读取文件失败: {}", e))
}

const APP_LOG_MIN_FILE_SIZE: u64 = 128 * 1024;
const APP_LOG_MAX_FILE_SIZE: u64 = 20 * 1024 * 1024;
const APP_LOG_RETENTION_DAYS: u64 = 30;

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AppLogAppendResult {
    pub path: String,
    pub rotated_file_name: Option<String>,
}

fn validate_app_log_date(date: &str) -> Result<(), String> {
    chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d")
        .map(|_| ())
        .map_err(|_| format!("无效的日志日期: {date}"))
}

fn validate_app_log_archive_time(archive_time: &str) -> Result<(), String> {
    let is_valid = archive_time.len() == 12
        && archive_time
            .chars()
            .enumerate()
            .all(|(index, character)| match index {
                2 | 5 | 8 => character == '-',
                _ => character.is_ascii_digit(),
            });

    if is_valid {
        Ok(())
    } else {
        Err(format!("无效的日志归档时间: {archive_time}"))
    }
}

fn app_log_active_path(log_dir: &Path, date: &str) -> PathBuf {
    log_dir.join(format!("app-{date}.log"))
}

fn next_app_log_archive_path(log_dir: &Path, date: &str, archive_time: &str) -> PathBuf {
    let base_name = format!("app-{date}.{archive_time}");
    let mut candidate = log_dir.join(format!("{base_name}.log"));
    let mut index = 1;

    while candidate.exists() {
        candidate = log_dir.join(format!("{base_name}-{index}.log"));
        index += 1;
    }

    candidate
}

fn append_app_log_to_dir(
    log_dir: &Path,
    date: &str,
    archive_time: &str,
    content: &[u8],
    max_file_size: u64,
    sync_data: bool,
) -> Result<AppLogAppendResult, String> {
    validate_app_log_date(date)?;
    validate_app_log_archive_time(archive_time)?;
    fs::create_dir_all(log_dir).map_err(|error| format!("创建日志目录失败: {error}"))?;

    let max_file_size = max_file_size.clamp(APP_LOG_MIN_FILE_SIZE, APP_LOG_MAX_FILE_SIZE);
    let active_path = app_log_active_path(log_dir, date);
    let current_size = match fs::metadata(&active_path) {
        Ok(metadata) => metadata.len(),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => 0,
        Err(error) => return Err(format!("读取日志文件大小失败: {error}")),
    };

    let rotated_file_name =
        if current_size > 0 && current_size.saturating_add(content.len() as u64) > max_file_size {
            let archive_path = next_app_log_archive_path(log_dir, date, archive_time);
            fs::rename(&active_path, &archive_path).map_err(|error| {
                format!(
                    "轮转前端日志失败 ({} -> {}): {error}",
                    active_path.display(),
                    archive_path.display()
                )
            })?;
            archive_path
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
        } else {
            None
        };

    let mut file = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&active_path)
        .map_err(|error| format!("打开日志文件失败: {error}"))?;
    file.write_all(content)
        .map_err(|error| format!("写入日志文件失败: {error}"))?;
    // 逐条 flush 让正在诊断的读取器立刻看到日志；ERROR 则额外同步到磁盘。
    file.flush()
        .map_err(|error| format!("刷新日志文件失败: {error}"))?;
    if sync_data {
        file.sync_data()
            .map_err(|error| format!("同步日志文件失败: {error}"))?;
    }

    Ok(AppLogAppendResult {
        path: active_path.to_string_lossy().into_owned(),
        rotated_file_name,
    })
}

fn cleanup_expired_app_logs(log_dir: &Path) {
    let Some(cutoff) =
        SystemTime::now().checked_sub(Duration::from_secs(APP_LOG_RETENTION_DAYS * 24 * 60 * 60))
    else {
        return;
    };

    let entries = match fs::read_dir(log_dir) {
        Ok(entries) => entries,
        Err(error) => {
            eprintln!("[app logger] 无法扫描日志保留期: {error}");
            return;
        }
    };

    for entry in entries.flatten() {
        let path = entry.path();
        let is_app_log = path.is_file()
            && path
                .file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| name.starts_with("app-") && name.ends_with(".log"));
        if !is_app_log {
            continue;
        }

        let is_expired = entry
            .metadata()
            .and_then(|metadata| metadata.modified())
            .map(|modified| modified < cutoff)
            .unwrap_or(false);
        if is_expired {
            if let Err(error) = fs::remove_file(&path) {
                eprintln!("[app logger] 无法删除过期日志 {}: {error}", path.display());
            }
        }
    }
}

/// 将前端日志写入应用数据目录。日期切换和大小轮转都在 Rust 端原子执行，
/// 因而多个 WebView 同时记录日志时也不会竞态覆盖文件。
#[tauri::command]
pub fn append_app_log(
    app: AppHandle,
    date: String,
    archive_time: String,
    content: Vec<u8>,
    max_file_size: u64,
    sync_data: bool,
) -> Result<AppLogAppendResult, String> {
    validate_app_log_date(&date)?;
    validate_app_log_archive_time(&archive_time)?;

    let _write_guard = APP_LOG_WRITE_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let log_dir = crate::get_app_data_dir(app.config()).join("logs");

    {
        let mut last_cleanup_date = APP_LOG_LAST_CLEANUP_DATE
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if last_cleanup_date.as_deref() != Some(date.as_str()) {
            cleanup_expired_app_logs(&log_dir);
            *last_cleanup_date = Some(date.clone());
        }
    }

    append_app_log_to_dir(
        &log_dir,
        &date,
        &archive_time,
        &content,
        max_file_size,
        sync_data,
    )
}

// Tauri 命令：强制打开路径（绕过前端 Scope 检查）
#[tauri::command]
pub fn open_path_force(path: String) -> Result<(), String> {
    let path_buf = PathBuf::from(&path);
    if !path_buf.exists() {
        return Err(format!("路径不存在: {}", path));
    }

    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(&path)
            .spawn()
            .map_err(|e| format!("打开路径失败: {}", e))?;
    }

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&path)
            .spawn()
            .map_err(|e| format!("打开路径失败: {}", e))?;
    }

    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(&path)
            .spawn()
            .map_err(|e| format!("打开路径失败: {}", e))?;
    }

    Ok(())
}

// Tauri 命令：列出目录下的文件（仅限文件名，不包含完整路径）
#[tauri::command]
pub async fn list_directory(
    path: String,
    security: Option<AgentFileSecurity>,
) -> Result<Vec<String>, String> {
    if let Some(ref scope) = security {
        scope.ensure_path(Path::new(&path))?;
    }
    let dir_path = PathBuf::from(&path);
    if !dir_path.exists() {
        return Err(format!("目录不存在: {}", path));
    }
    if !dir_path.is_dir() {
        return Err(format!("路径不是目录: {}", path));
    }

    let entries = fs::read_dir(dir_path).map_err(|e| format!("读取目录失败: {}", e))?;
    let mut files = Vec::new();

    for entry in entries.flatten() {
        if security
            .as_ref()
            .is_some_and(|scope| !scope.allows_child(&entry.path()))
        {
            continue;
        }
        if let Some(name) = entry.file_name().to_str() {
            files.push(name.to_string());
        }
    }

    Ok(files)
}

// Tauri 命令：强制创建目录（绕过前端路径检查）
#[tauri::command]
pub async fn create_dir_force(path: String) -> Result<(), String> {
    let dir_path = PathBuf::from(&path);

    if !dir_path.exists() {
        fs::create_dir_all(&dir_path).map_err(|e| format!("强制创建目录失败: {}", e))?;
    }

    Ok(())
}

mod agent_security;
pub use agent_security::*;

/// 简单通配符匹配：支持 `*`（任意长度）与 `?`（单字符），大小写不敏感。
/// 无通配符时退化为包含匹配（子串搜索）。
fn match_search_pattern(pattern: &str, candidate: &str) -> bool {
    let pattern_lower = pattern.to_lowercase();
    let candidate_lower = candidate.to_lowercase();

    if !pattern_lower.contains('*') && !pattern_lower.contains('?') {
        return candidate_lower.contains(&pattern_lower);
    }

    // 经典双指针通配符匹配（贪心回溯）
    let p: Vec<char> = pattern_lower.chars().collect();
    let c: Vec<char> = candidate_lower.chars().collect();
    let (mut pi, mut ci) = (0usize, 0usize);
    let (mut star, mut mark) = (usize::MAX, 0usize);

    while ci < c.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == c[ci]) {
            pi += 1;
            ci += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star = pi;
            mark = ci;
            pi += 1;
        } else if star != usize::MAX {
            pi = star + 1;
            mark += 1;
            ci = mark;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

/// 文件搜索命中项
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileSearchHit {
    pub name: String,
    pub relative_path: String,
    pub absolute_path: String,
    pub is_dir: bool,
    pub size: u64,
}

/// Tauri 命令：在目录下按通配符/子串搜索文件名（供 aio-file-operator 使用）
#[tauri::command]
pub async fn search_files(
    directory_path: String,
    pattern: String,
    recursive: Option<bool>,
    max_results: Option<usize>,
    security: Option<AgentFileSecurity>,
) -> Result<Vec<FileSearchHit>, String> {
    if let Some(ref scope) = security {
        scope.ensure_path(Path::new(&directory_path))?;
    }
    let root = PathBuf::from(&directory_path);
    if !root.exists() {
        return Err(format!("目录不存在: {}", directory_path));
    }
    if !root.is_dir() {
        return Err(format!("路径不是目录: {}", directory_path));
    }
    if pattern.trim().is_empty() {
        return Err("搜索模式不能为空".to_string());
    }

    let do_recursive = recursive.unwrap_or(true);
    // 结果上限：默认 100，硬上限 1000，防止巨型目录拖垮 IPC
    let limit = max_results.unwrap_or(100).clamp(1, 1000);

    let mut hits: Vec<FileSearchHit> = Vec::new();
    let mut stack: Vec<PathBuf> = vec![root.clone()];

    while let Some(current) = stack.pop() {
        let entries = match fs::read_dir(&current) {
            Ok(entries) => entries,
            Err(error) if current == root => {
                return Err(format!("读取搜索目录失败 {}: {error}", root.display()))
            }
            Err(_) => continue,
        };

        for entry in entries.flatten() {
            let entry_path = entry.path();
            if security
                .as_ref()
                .is_some_and(|scope| !scope.allows_child(&entry_path))
            {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();

            let is_dir = entry_path.is_dir();

            if match_search_pattern(pattern.trim(), &name) {
                let relative = entry_path
                    .strip_prefix(&root)
                    .unwrap_or(&entry_path)
                    .to_string_lossy()
                    .to_string();
                #[cfg(windows)]
                let relative = relative.replace('\\', "/");
                let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
                hits.push(FileSearchHit {
                    name,
                    relative_path: relative,
                    absolute_path: entry_path.to_string_lossy().to_string(),
                    is_dir,
                    size,
                });
                if hits.len() >= limit {
                    return Ok(hits);
                }
            }

            if do_recursive && is_dir {
                // 不跟随符号链接目录，防止环形遍历
                if !entry_path.is_symlink() {
                    stack.push(entry_path);
                }
            }
        }
    }

    Ok(hits)
}

#[cfg(test)]
mod app_log_tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn app_log_writes_to_the_event_date_file() {
        let temp_dir = tempdir().expect("create temp dir");

        append_app_log_to_dir(
            temp_dir.path(),
            "2026-08-23",
            "23-59-59-999",
            b"before midnight\n",
            APP_LOG_MIN_FILE_SIZE,
            false,
        )
        .expect("write first day");
        append_app_log_to_dir(
            temp_dir.path(),
            "2026-08-24",
            "00-00-00-000",
            b"after midnight\n",
            APP_LOG_MIN_FILE_SIZE,
            false,
        )
        .expect("write second day");

        assert_eq!(
            fs::read_to_string(temp_dir.path().join("app-2026-08-23.log")).expect("read first day"),
            "before midnight\n"
        );
        assert_eq!(
            fs::read_to_string(temp_dir.path().join("app-2026-08-24.log"))
                .expect("read second day"),
            "after midnight\n"
        );
    }

    #[test]
    fn app_log_archives_instead_of_overwriting_when_max_size_is_reached() {
        let temp_dir = tempdir().expect("create temp dir");
        let first_content = vec![b'a'; 100 * 1024];
        let second_content = vec![b'b'; 40 * 1024];

        append_app_log_to_dir(
            temp_dir.path(),
            "2026-08-23",
            "12-00-00-000",
            &first_content,
            APP_LOG_MIN_FILE_SIZE,
            false,
        )
        .expect("write active file");
        let result = append_app_log_to_dir(
            temp_dir.path(),
            "2026-08-23",
            "12-00-01-000",
            &second_content,
            APP_LOG_MIN_FILE_SIZE,
            false,
        )
        .expect("rotate and write active file");

        assert_eq!(
            result.rotated_file_name.as_deref(),
            Some("app-2026-08-23.12-00-01-000.log")
        );
        assert_eq!(
            fs::read(temp_dir.path().join("app-2026-08-23.12-00-01-000.log"))
                .expect("read archive"),
            first_content
        );
        assert_eq!(
            fs::read(temp_dir.path().join("app-2026-08-23.log")).expect("read active file"),
            second_content
        );
    }
}
