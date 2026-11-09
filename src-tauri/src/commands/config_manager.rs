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

use super::background_runtime::{background_runtime_call, BackgroundJsRuntimeState};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};
use walkdir::WalkDir;
use zip::write::SimpleFileOptions;
use zip::{ZipArchive, ZipWriter};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxySettings {
    pub mode: String,
    pub custom_url: String,
}

/// 获取应用数据目录
fn get_app_data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(crate::get_app_data_dir(app.config()))
}

/// 深度合并两个 JSON 值
/// - 如果两个值都是对象，则递归合并它们的字段
/// - 如果两个值都是数组，则将 source 的元素追加到 target
/// - 否则，source 的值会覆盖 target 的值
fn merge_json_values(target: &mut Value, source: &Value) {
    match (target, source) {
        (Value::Object(target_map), Value::Object(source_map)) => {
            // 两者都是对象，递归合并
            for (key, source_value) in source_map {
                if let Some(target_value) = target_map.get_mut(key) {
                    // 键已存在，递归合并
                    merge_json_values(target_value, source_value);
                } else {
                    // 键不存在，直接插入
                    target_map.insert(key.clone(), source_value.clone());
                }
            }
        }
        (Value::Array(target_array), Value::Array(source_array)) => {
            // 两者都是数组，将 source 的元素追加到 target（去重）
            for item in source_array {
                if !target_array.contains(item) {
                    target_array.push(item.clone());
                }
            }
        }
        (target_value, source_value) => {
            // 其他情况，直接用 source 覆盖 target
            *target_value = source_value.clone();
        }
    }
}

/// 检查是否应该排除该目录
fn should_exclude_dir(dir_name: &str) -> bool {
    // 排除的目录列表
    matches!(dir_name, "logs")
}

/// 检查是否应该排除该文件
fn should_exclude_file(file_name: &str) -> bool {
    // 排除日志文件和其他不需要的文件
    file_name.ends_with(".log") || file_name == ".DS_Store" || file_name == "Thumbs.db"
}

// Browser-owned caches live alongside application data in isolated desktop
// instances. They have open locks and are recreated by the host on startup.
fn is_runtime_config_path(relative: &str) -> bool {
    let value = relative.replace('\\', "/").to_ascii_lowercase();
    matches!(
        value.split('/').next().unwrap_or(""),
        "webview2-profile" | "ebwebview"
    ) || value == "microsoft/windows/caches"
        || value.starts_with("microsoft/windows/caches/")
        || value == "runtime/plugin-chat"
        || value.starts_with("runtime/plugin-chat/")
}

fn is_repository_transfer_path(relative: &str) -> bool {
    let value = relative.replace('\\', "/").to_ascii_lowercase();
    [
        "llm-chat/session-transfer",
        "backend/tool-transfer",
        "backend/repository-transfer",
        "backend/repository-archives",
        "backend/repository-restores",
        "backend/repository-restores.lock",
        "backend/file-replacements",
    ]
    .iter()
    .any(|root| value == *root || value.starts_with(&format!("{root}/")))
        || value.split('/').any(|part| {
            part.rsplit_once(".aio-").is_some_and(|(_, tail)| {
                tail.strip_suffix(".tmp")
                    .or_else(|| tail.strip_suffix(".previous"))
                    .is_some_and(|id| uuid::Uuid::parse_str(id).is_ok())
            })
        })
}

const REPOSITORY_DOMAINS: &[(&str, &str)] = &[
    ("worldbooks", "backend/worldbooks.sqlite"),
    ("canvasFiles", "backend/canvas-files.sqlite"),
    ("canvasProjects", "backend/canvas-projects.sqlite"),
    ("canvasRuntime", "backend/canvas-runtime.sqlite"),
    ("transcription", "transcription/tasks.sqlite"),
];
#[derive(Deserialize)]
struct RepositorySnapshot {
    #[serde(default)]
    lease: Option<Value>,
    sessions: PathBuf,
    tools: PathBuf,
    #[serde(default)]
    domains: HashMap<String, PathBuf>,
}

fn is_repository_companion_path(relative: &str) -> bool {
    let value = relative.replace('\\', "/").to_ascii_lowercase();
    [
        "llm-chat/session-repository.sqlite-",
        "backend/tool-runtime.sqlite-",
    ]
    .iter()
    .any(|root| value.starts_with(root))
        || REPOSITORY_DOMAINS.iter().any(|(_, path)| {
            ["-wal", "-shm", "-journal"]
                .iter()
                .any(|suffix| value == format!("{path}{suffix}"))
        })
}

#[derive(Default)]
struct RepositoryTransfers(Vec<PathBuf>);
impl RepositoryTransfers {
    fn write(&mut self, root: &Path, relative: &str, bytes: &[u8]) -> Result<(), String> {
        let canonical_root = fs::canonicalize(root).map_err(|e| e.to_string())?;
        let target = root.join(relative);
        let parent = target.parent().ok_or("数据库临时目录无效")?;
        let mut current = root.to_path_buf();
        for part in parent
            .strip_prefix(root)
            .map_err(|e| e.to_string())?
            .components()
        {
            current.push(part);
            #[allow(unused_mut)]
            let mut builder = fs::DirBuilder::new();
            #[cfg(unix)]
            {
                use std::os::unix::fs::DirBuilderExt;
                builder.mode(0o700);
            }
            match builder.create(&current) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
                Err(e) => return Err(e.to_string()),
            }
            let info = fs::symlink_metadata(&current).map_err(|e| e.to_string())?;
            if !info.is_dir()
                || info.file_type().is_symlink()
                || !fs::canonicalize(&current)
                    .map_err(|e| e.to_string())?
                    .starts_with(&canonical_root)
            {
                return Err("数据库临时目录包含链接，请先处理该目录".into());
            }
        }
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&target).map_err(|e| e.to_string())?;
        self.0.push(target);
        file.write_all(bytes)
            .and_then(|_| file.sync_all())
            .map_err(|e| e.to_string())
    }
}
impl Drop for RepositoryTransfers {
    fn drop(&mut self) {
        for path in &self.0 {
            for suffix in ["", "-wal", "-shm", "-journal"] {
                let _ = fs::remove_file(format!("{}{suffix}", path.display()));
            }
        }
    }
}

/// 获取配置文件列表
#[tauri::command]
pub async fn list_config_files(app: AppHandle) -> Result<HashMap<String, Vec<String>>, String> {
    let app_data_dir = get_app_data_dir(&app)?;
    let mut result: HashMap<String, Vec<String>> = HashMap::new();

    // 扫描应用数据目录下的所有子目录
    if let Ok(entries) = fs::read_dir(&app_data_dir) {
        for entry in entries.flatten() {
            if let Ok(file_type) = entry.file_type() {
                if file_type.is_dir() {
                    let dir_name = entry.file_name();
                    let dir_name_str = dir_name.to_string_lossy();

                    // 跳过排除的目录
                    if should_exclude_dir(&dir_name_str) || is_runtime_config_path(&dir_name_str) {
                        continue;
                    }

                    let module_dir = entry.path();
                    let mut files = Vec::new();

                    if let Ok(file_entries) = fs::read_dir(&module_dir) {
                        for file_entry in file_entries.flatten() {
                            if let Ok(file_type) = file_entry.file_type() {
                                if file_type.is_file() {
                                    let file_name = file_entry.file_name();
                                    let file_name_str = file_name.to_string_lossy();

                                    // 排除不需要的文件
                                    if !should_exclude_file(&file_name_str)
                                        && file_name_str.ends_with(".json")
                                    {
                                        files.push(file_name_str.to_string());
                                    }
                                }
                            }
                        }
                    }

                    if !files.is_empty() {
                        result.insert(dir_name_str.to_string(), files);
                    }
                }
            }
        }
    }

    Ok(result)
}

/// 清单文件结构
#[derive(Serialize, Deserialize)]
struct ZipManifest {
    /// 导出时间戳
    timestamp: String,
    /// 应用版本
    app_version: String,
    /// 导出的文件数量
    file_count: usize,
}

/// 将所有配置导出为 ZIP 压缩包
#[tauri::command]
pub async fn export_all_configs_to_zip(app: AppHandle) -> Result<Vec<u8>, String> {
    let app_data_dir = get_app_data_dir(&app)?;
    let snapshot_id = uuid::Uuid::new_v4().to_string();
    let snapshot: Result<RepositorySnapshot, String> = background_runtime_call(
        app.clone(),
        app.state::<BackgroundJsRuntimeState>(),
        "repositories.export".into(),
        serde_json::json!({"id":snapshot_id}),
        Some(120_000),
        Some(2),
    )
    .await
    .map_err(|error| format!("数据库备份失败: {error:?}"))
    .and_then(|value| {
        serde_json::from_value(value).map_err(|e| format!("数据库备份回执无效: {e}"))
    });
    let mut release_payload = serde_json::json!({"id":snapshot_id});
    if let Some(lease) = snapshot
        .as_ref()
        .ok()
        .and_then(|snapshot| snapshot.lease.as_ref())
    {
        release_payload["lease"] = lease.clone();
    }
    let result = snapshot.and_then(|snapshot| {
        // 在内存中创建 ZIP
        let mut zip_buffer = Vec::new();
        let mut zip = ZipWriter::new(std::io::Cursor::new(&mut zip_buffer));
        let options = SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated)
            .compression_level(Some(6));

        let mut file_count = 0;

        // 遍历应用数据目录
        for entry in WalkDir::new(&app_data_dir).into_iter().filter_entry(|e| {
            // 过滤掉不需要的目录
            let file_name = e.file_name().to_string_lossy();
            !should_exclude_dir(&file_name)
                && !is_runtime_config_path(
                    &e.path()
                        .strip_prefix(&app_data_dir)
                        .unwrap_or(e.path())
                        .to_string_lossy(),
                )
                && !is_repository_transfer_path(
                    &e.path()
                        .strip_prefix(&app_data_dir)
                        .unwrap_or(e.path())
                        .to_string_lossy(),
                )
        }) {
            let entry = entry.map_err(|e| format!("遍历目录失败: {}", e))?;
            let path = entry.path();

            // 只处理文件
            if path.is_file() {
                let file_name = path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .ok_or_else(|| "无效的文件名".to_string())?;

                // 跳过不需要的文件
                if should_exclude_file(file_name) {
                    continue;
                }

                // 计算相对路径
                let relative_path = path
                    .strip_prefix(&app_data_dir)
                    .map_err(|e| format!("计算相对路径失败: {}", e))?;

                let zip_path_str = relative_path.to_string_lossy().replace('\\', "/"); // 统一使用 Unix 风格路径

                if is_repository_companion_path(&zip_path_str) {
                    continue;
                }
                let source = if zip_path_str == "llm-chat/session-repository.sqlite" {
                    snapshot.sessions.as_path()
                } else if zip_path_str == "backend/tool-runtime.sqlite" {
                    snapshot.tools.as_path()
                } else if let Some((key, _)) = REPOSITORY_DOMAINS
                    .iter()
                    .find(|(_, file)| *file == zip_path_str)
                {
                    match snapshot.domains.get(*key) {
                        Some(path) => path.as_path(),
                        None => continue,
                    }
                } else {
                    path
                };
                // 添加文件到 ZIP
                zip.start_file(&zip_path_str, options)
                    .map_err(|e| format!("添加文件到 ZIP 失败: {}", e))?;

                let mut file = fs::File::open(source)
                    .map_err(|e| format!("打开文件失败 {}: {}", path.display(), e))?;

                std::io::copy(&mut file, &mut zip).map_err(|e| {
                    format!("写入配置 {} 到 ZIP 失败: {}", relative_path.display(), e)
                })?;

                file_count += 1;
            }
        }

        // 获取时区设置
        let timezone_str = {
            let app_data_dir = get_app_data_dir(&app)?;
            let settings_path = app_data_dir.join("app-settings").join("settings.json");
            if settings_path.exists() {
                let contents = fs::read_to_string(settings_path).unwrap_or_default();
                let json: serde_json::Value = serde_json::from_str(&contents).unwrap_or_default();
                json.get("timezone")
                    .and_then(|v| v.as_str())
                    .unwrap_or("auto")
                    .to_string()
            } else {
                "auto".to_string()
            }
        };

        // 格式化导出时间戳
        let timestamp = if timezone_str != "auto" {
            if let Ok(tz) = timezone_str.parse::<chrono_tz::Tz>() {
                chrono::Utc::now().with_timezone(&tz).to_rfc3339()
            } else {
                chrono::Local::now().to_rfc3339()
            }
        } else {
            chrono::Local::now().to_rfc3339()
        };

        // 创建并添加清单文件
        let manifest = ZipManifest {
            timestamp,
            app_version: app.package_info().version.to_string(),
            file_count,
        };

        let manifest_json = serde_json::to_string_pretty(&manifest)
            .map_err(|e| format!("序列化清单失败: {}", e))?;

        zip.start_file("manifest.json", options)
            .map_err(|e| format!("添加清单文件失败: {}", e))?;

        zip.write_all(manifest_json.as_bytes())
            .map_err(|e| format!("写入清单文件失败: {}", e))?;

        // 完成 ZIP 文件
        zip.finish()
            .map_err(|e| format!("完成 ZIP 文件失败: {}", e))?;

        // 返回 ZIP 文件的二进制数据
        Ok(zip_buffer)
    });
    let released = background_runtime_call(
        app.clone(),
        app.state::<BackgroundJsRuntimeState>(),
        "repositories.release".into(),
        release_payload,
        Some(120_000),
        Some(2),
    )
    .await
    .map_err(|error| format!("释放配置快照失败: {error:?}"));
    if result.is_ok() {
        released?;
    }
    result
}

/// 从 settings.json 获取代理配置
pub fn get_proxy_settings(app: &AppHandle) -> ProxySettings {
    let app_data_dir = crate::get_app_data_dir(app.config());
    let settings_path = app_data_dir.join("app-settings").join("settings.json");

    if settings_path.exists() {
        if let Ok(contents) = std::fs::read_to_string(&settings_path) {
            if let Ok(json) = serde_json::from_str::<serde_json::Value>(&contents) {
                if let Some(proxy) = json.get("proxy") {
                    if let Ok(settings) = serde_json::from_value::<ProxySettings>(proxy.clone()) {
                        return settings;
                    }
                }
            }
        }
    }

    ProxySettings {
        mode: "system".to_string(),
        custom_url: String::new(),
    }
}

/// 从 ZIP 压缩包导入配置
#[tauri::command]
pub async fn import_all_configs_from_zip(
    app: AppHandle,
    zip_file_path: String,
    merge: bool,
) -> Result<String, String> {
    let zip_path = Path::new(&zip_file_path);

    if !zip_path.exists() {
        return Err("ZIP 文件不存在".to_string());
    }

    let file = fs::File::open(zip_path).map_err(|e| format!("打开 ZIP 文件失败: {}", e))?;

    let mut archive = ZipArchive::new(file).map_err(|e| format!("解析 ZIP 文件失败: {}", e))?;

    // 首先读取清单文件进行校验
    let mut manifest: Option<ZipManifest> = None;
    for i in 0..archive.len() {
        let mut file = archive
            .by_index(i)
            .map_err(|e| format!("读取 ZIP 条目失败: {}", e))?;

        if file.name() == "manifest.json" {
            let mut content = String::new();
            file.read_to_string(&mut content)
                .map_err(|e| format!("读取清单文件失败: {}", e))?;

            manifest = Some(
                serde_json::from_str(&content).map_err(|e| format!("解析清单文件失败: {}", e))?,
            );
            break;
        }
    }

    let manifest = manifest.ok_or_else(|| "ZIP 文件中未找到清单文件".to_string())?;

    let app_data_dir = get_app_data_dir(&app)?;
    let mut imported_count = 0;
    let mut merged_count = 0;
    let mut errors: Vec<String> = Vec::new();

    // Validate the archive before handing complete file/database restoration to the shared backend.
    let mut indices = Vec::new();
    let mut names = HashSet::new();
    let mut session_index = None;
    let mut tool_index = None;
    let mut domain_indices: HashMap<String, usize> = HashMap::new();
    for i in 0..archive.len() {
        let entry = archive.by_index(i).map_err(|e| e.to_string())?;
        let name = entry.name().trim_end_matches('/');
        if name.is_empty()
            || name.split('/').any(|part| {
                part.is_empty()
                    || part == "."
                    || part == ".."
                    || part.ends_with('.')
                    || part.ends_with(' ')
                    || part.chars().any(|c| {
                        c.is_control()
                            || matches!(c, '\\' | ':' | '<' | '>' | '"' | '|' | '?' | '*')
                    })
            })
        {
            return Err("配置备份包含越界路径或无效文件名".into());
        }
        if is_runtime_config_path(name) {
            continue;
        }
        let protected = name.to_ascii_lowercase();
        if !names.insert(protected.clone()) {
            return Err("配置备份包含重复文件名".into());
        }
        if is_repository_companion_path(name) || is_repository_transfer_path(name) {
            return Err("备份含运行中的数据库临时文件，请使用新版应用重新导出配置".into());
        }
        if entry
            .unix_mode()
            .is_some_and(|mode| mode & 0o170000 == 0o120000)
        {
            return Err("配置备份包含链接，请先处理该链接".into());
        }
        if !entry.is_dir() {
            if let Some((key, _)) = REPOSITORY_DOMAINS
                .iter()
                .find(|(_, path)| name.eq_ignore_ascii_case(path))
            {
                domain_indices.insert((*key).to_string(), i);
            }
            if name.eq_ignore_ascii_case("llm-chat/session-repository.sqlite") {
                session_index = Some(i);
            }
            if name.eq_ignore_ascii_case("backend/tool-runtime.sqlite") {
                tool_index = Some(i);
            }
        }
        indices.push(i);
    }
    if !domain_indices.is_empty() && tool_index.is_none() {
        return Err("配置包缺少配套工具数据库，请重新导出完整配置".into());
    }
    let mut held_import: Option<String> = None;
    let result = async {
        if tool_index.is_some() && session_index.is_none() {
            return Err("配置包缺少配套会话数据库，请重新导出完整配置".into());
        }
        if let Some(session_index) = session_index {
            let operation_id = uuid::Uuid::new_v4().to_string();
            let sessions = format!("llm-chat/session-transfer/{operation_id}.sqlite");
            let tools = tool_index.map(|_| format!("backend/tool-transfer/{operation_id}.sqlite"));
            let domain_files: HashMap<String, String> = domain_indices
                .keys()
                .map(|key| {
                    (
                        key.clone(),
                        format!("backend/repository-transfer/{operation_id}-{key}.sqlite"),
                    )
                })
                .collect();
            let mut staged = vec![(session_index, sessions.clone())];
            if let (Some(index), Some(tools)) = (tool_index, &tools) {
                staged.push((index, tools.clone()));
            }
            for (key, index) in &domain_indices {
                staged.push((*index, domain_files[key].clone()));
            }
            let mut transfers = RepositoryTransfers::default();
            for (index, relative) in staged {
                let mut bytes = Vec::new();
                archive
                    .by_index(index)
                    .map_err(|e| e.to_string())?
                    .take(256 * 1024 * 1024 + 1)
                    .read_to_end(&mut bytes)
                    .map_err(|e| e.to_string())?;
                if bytes.len() > 256 * 1024 * 1024 {
                    return Err("数据库备份超过 256 MiB，请分批备份大型资产".into());
                }
                transfers.write(&app_data_dir, &relative, &bytes)?;
            }
            let file_manifest = format!("backend/repository-transfer/{operation_id}-files.json");
            let mut file_entries = Vec::new();
            let mut expanded = 0usize;
            for index in &indices {
                if *index == session_index || Some(*index) == tool_index || domain_indices.values().any(|value| value == index) { continue; }
                let mut entry = archive.by_index(*index).map_err(|e| e.to_string())?;
                if entry.is_dir() || entry.name() == "manifest.json" { continue; }
                let relative = entry.name().to_string();
                let staged = format!("backend/repository-transfer/{operation_id}-{}.bin", file_entries.len());
                let mut bytes = Vec::new();
                entry.by_ref().take(256 * 1024 * 1024 + 1).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
                expanded = expanded.checked_add(bytes.len()).ok_or("配置包展开内容超过恢复限量")?;
                if bytes.len() > 256 * 1024 * 1024 || expanded > 1024 * 1024 * 1024 { return Err("配置包展开内容超过恢复限量".into()); }
                transfers.write(&app_data_dir, &staged, &bytes)?;
                file_entries.push(serde_json::json!({"relative":relative,"staged":staged}));
            }
            transfers.write(&app_data_dir, &file_manifest, &serde_json::to_vec(&file_entries).map_err(|e| e.to_string())?)?;
            let mut payload = serde_json::json!({"operationId":operation_id,"sessions":sessions,"merge":merge,"files":file_manifest});
            if let Some(tools) = tools {
                payload["tools"] = Value::String(tools);
            }
            if !domain_files.is_empty() {
                payload["domains"] = serde_json::to_value(domain_files).map_err(|e| e.to_string())?;
            }
            held_import = Some(operation_id);
            let receipt = background_runtime_call(
                app.clone(),
                app.state::<BackgroundJsRuntimeState>(),
                "repositories.import".into(),
                payload,
                Some(120_000),
                Some(2),
            )
            .await
            .map_err(|error| format!("恢复数据库备份失败: {error:?}"))?;
            imported_count += (if tool_index.is_some() { 2 } else { 1 }) + domain_indices.len()
                + receipt.get("fileCount").and_then(Value::as_u64).unwrap_or(0) as usize;
            merged_count += receipt.get("mergedCount").and_then(Value::as_u64).unwrap_or(0) as usize;
        }
        // 兼容纯文件旧配置包；含会话库的完整包已在共享后台恢复。
        for i in indices {
            if session_index.is_some() { break; }
            if Some(i) == session_index
                || Some(i) == tool_index
                || domain_indices.values().any(|index| *index == i)
            {
                continue;
            }
            let (file_name, mut content) = {
                let mut file = archive
                    .by_index(i)
                    .map_err(|e| format!("读取 ZIP 条目失败: {e}"))?;
                let file_name = file.name().to_string();
                if file_name == "manifest.json" || file.is_dir() {
                    continue;
                }
                let mut content = Vec::new();
                file.read_to_end(&mut content)
                    .map_err(|e| format!("读取文件内容失败 {file_name}: {e}"))?;
                (file_name, content)
            };
            let target_path = app_data_dir.join(&file_name);

            if is_repository_companion_path(&file_name) || is_repository_transfer_path(&file_name) {
                return Err("备份含运行中的数据库临时文件，请使用新版应用重新导出配置".into());
            }
            // 根据 merge 参数决定是覆盖还是合并
            let should_write = if merge && target_path.exists() && file_name.ends_with(".json") {
                // 合并模式：对于 JSON 文件，尝试合并
                match (
                    fs::read_to_string(&target_path).and_then(|s| {
                        serde_json::from_str::<Value>(&s)
                            .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))
                    }),
                    serde_json::from_slice::<Value>(&content),
                ) {
                    (Ok(mut existing), Ok(new_value)) => {
                        merge_json_values(&mut existing, &new_value);
                        content = serde_json::to_vec_pretty(&existing)
                            .map_err(|e| format!("序列化合并后的配置失败: {}", e))?;
                        merged_count += 1;
                        true
                    }
                    _ => {
                        // 合并失败，直接覆盖
                        log::warn!("合并配置失败 {}，将直接覆盖", file_name);
                        true
                    }
                }
            } else {
                // 覆盖模式或非 JSON 文件
                true
            };

            if should_write {
                // 确保目标目录存在
                if let Some(parent) = target_path.parent() {
                    fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {}", e))?;
                }

                // 写入文件
                match fs::write(&target_path, &content) {
                    Ok(_) => {
                        imported_count += 1;
                    }
                    Err(e) => {
                        errors.push(format!("{}: {}", file_name, e));
                    }
                }
            }
        }

        // 构建结果消息
        if errors.is_empty() {
            if merge && merged_count > 0 {
                Ok(format!(
                    "成功导入 {} 个文件（其中 {} 个已合并）\n导出时间: {}\n导出版本: {}",
                    imported_count, merged_count, manifest.timestamp, manifest.app_version
                ))
            } else {
                Ok(format!(
                    "成功导入 {} 个文件\n导出时间: {}\n导出版本: {}",
                    imported_count, manifest.timestamp, manifest.app_version
                ))
            }
        } else {
            Err(format!(
                "导入了 {} 个文件，但有 {} 个错误:\n{}",
                imported_count,
                errors.len(),
                errors.join("\n")
            ))
        }
    }
    .await;
    if let Some(operation_id) = held_import {
        let released = background_runtime_call(
            app.clone(),
            app.state::<BackgroundJsRuntimeState>(),
            "repositories.finishImport".into(),
            serde_json::json!({"operationId":operation_id}),
            Some(120_000),
            Some(2),
        )
        .await
        .map_err(|error| format!("配置恢复收尾失败: {error:?}"));
        if result.is_ok() {
            released?;
        }
    }
    result
}
