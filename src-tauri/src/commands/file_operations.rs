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

use fs_extra;
use lazy_static::lazy_static;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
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

// 正则规则结构体
#[derive(Deserialize)]
pub struct RegexRule {
    pub regex: String,
    pub replacement: String,
    pub name: Option<String>,        // 规则名称
    pub preset_name: Option<String>, // 所属预设名称
}

// 解析正则表达式字符串，支持 /pattern/flags 格式
fn parse_regex_pattern(pattern: &str) -> Result<(String, String), String> {
    // 检查是否是 /pattern/flags 格式
    if let Some(stripped) = pattern.strip_prefix('/') {
        if let Some(end_pos) = stripped.rfind('/') {
            let pattern_part = &stripped[..end_pos];
            let flags_part = &pattern[end_pos + 2..];

            // 过滤并验证 flags
            let mut valid_flags = String::new();
            let mut has_g_flag = false;

            for c in flags_part.chars() {
                if c == 'g' {
                    // JavaScript 的 g 标志在 Rust 中不需要（replace_all 已是全局替换）
                    has_g_flag = true;
                } else if "imsuxU".contains(c) {
                    valid_flags.push(c);
                } else {
                    return Err(format!("无效的正则标志: {} - Rust 后端不支持该语法", c));
                }
            }

            // 如果原本有 g 标志但被过滤，返回处理后的标志和提示
            if has_g_flag && !flags_part.chars().all(|c| c == 'g') {
                // 有其他有效标志，仅过滤 g
                return Ok((pattern_part.to_string(), valid_flags));
            } else if has_g_flag {
                // 只有 g 标志，使用默认的 m 标志
                return Ok((pattern_part.to_string(), "m".to_string()));
            }

            return Ok((pattern_part.to_string(), valid_flags));
        }
    }

    // 默认使用 m 标志以支持多行匹配
    Ok((pattern.to_string(), "m".to_string()))
}

// 根据标志构建正则表达式
fn build_regex_with_flags(pattern: &str, flags: &str) -> Result<Regex, regex::Error> {
    let mut builder = regex::RegexBuilder::new(pattern);

    for flag in flags.chars() {
        match flag {
            'i' => {
                builder.case_insensitive(true);
            }
            'm' => {
                builder.multi_line(true);
            }
            's' => {
                builder.dot_matches_new_line(true);
            }
            'u' => {
                builder.unicode(true);
            }
            'x' => {
                builder.ignore_whitespace(true);
            }
            'U' => {
                builder.swap_greed(true);
            }
            _ => {}
        }
    }

    builder.build()
}

// 日志条目结构体
#[derive(Serialize, Clone)]
pub struct LogEntry {
    pub message: String,
    pub level: String, // "info", "warn", "error"
}

// 文件处理结果结构体
#[derive(Serialize)]
pub struct ProcessResult {
    pub success_count: usize,
    pub error_count: usize,
    pub total_matches: usize,
    pub duration_ms: f64,
    pub errors: HashMap<String, String>,
    pub logs: Vec<LogEntry>,
}

// Tauri 命令：批量处理文件应用正则规则
#[tauri::command]
pub async fn process_files_with_regex(
    file_paths: Vec<String>,
    output_dir: String,
    rules: Vec<RegexRule>,
    force_txt: Option<bool>,
    filename_suffix: Option<String>,
) -> Result<ProcessResult, String> {
    let start_time = Instant::now();
    let force_txt = force_txt.unwrap_or(false);
    let filename_suffix = filename_suffix.unwrap_or_default();
    let output_path = PathBuf::from(&output_dir);
    let mut logs = Vec::new();

    // 添加日志辅助函数
    let mut add_log = |message: String, level: &str| {
        log::debug!("{}", message);
        logs.push(LogEntry {
            message,
            level: level.to_string(),
        });
    };

    add_log("========== 正则文件处理开始 ==========".to_string(), "info");
    add_log(format!("输出目录: {}", output_dir), "info");
    add_log(format!("规则数量: {}", rules.len()), "info");
    add_log(format!("强制 TXT: {}", force_txt), "info");
    if !filename_suffix.is_empty() {
        add_log(format!("文件后缀: {}", filename_suffix), "info");
    }

    // 确保输出目录存在
    if !output_path.exists() {
        fs::create_dir_all(&output_path).map_err(|e| format!("创建输出目录失败: {}", e))?;
    }

    if !output_path.is_dir() {
        return Err(format!("输出路径不是目录: {}", output_dir));
    }

    // 编译所有正则表达式
    add_log("--- 编译正则表达式 ---".to_string(), "info");
    let mut compiled_rules_vec = Vec::new();
    let mut skipped_count = 0;

    for (idx, rule) in rules.iter().enumerate() {
        // 构建规则标识（用于日志和错误消息）
        let rule_label = match (&rule.preset_name, &rule.name) {
            (Some(preset), Some(name)) => format!("[{}] {}", preset, name),
            (Some(preset), None) => format!("[{}] 规则 {}", preset, idx + 1),
            (None, Some(name)) => name.clone(),
            (None, None) => format!("规则 {}", idx + 1),
        };

        let (pattern, flags) = match parse_regex_pattern(&rule.regex) {
            Ok(result) => result,
            Err(e) => {
                add_log(
                    format!("⚠ {} 跳过: {} - Rust 后端不支持该语法", rule_label, e),
                    "warn",
                );
                skipped_count += 1;
                continue;
            }
        };

        add_log(
            format!(
                "{}: /{}/{} -> \"{}\"",
                rule_label, pattern, flags, rule.replacement
            ),
            "info",
        );

        match build_regex_with_flags(&pattern, &flags) {
            Ok(r) => {
                compiled_rules_vec.push((r, rule.replacement.clone(), pattern, flags));
            }
            Err(e) => {
                add_log(
                    format!(
                        "⚠ {} 跳过: 无效的正则表达式 '{}' - {} (Rust 后端不支持)",
                        rule_label, rule.regex, e
                    ),
                    "warn",
                );
                skipped_count += 1;
            }
        }
    }

    if skipped_count > 0 {
        add_log(
            format!("已跳过 {} 条 Rust 后端不支持的规则", skipped_count),
            "warn",
        );
    }

    if compiled_rules_vec.is_empty() {
        return Err("所有规则都无法在 Rust 后端编译，请检查规则语法".to_string());
    }

    // 收集所有需要处理的文件
    add_log("--- 收集文件 ---".to_string(), "info");
    let mut all_files = Vec::new();
    for path_str in &file_paths {
        let path = PathBuf::from(path_str);
        if path.is_file() {
            all_files.push(path);
        } else if path.is_dir() {
            collect_files_recursive(&path, &mut all_files)?;
        }
    }
    add_log(format!("找到 {} 个文件待处理", all_files.len()), "info");

    // 处理每个文件
    add_log("--- 处理文件 ---".to_string(), "info");
    let mut success_count = 0;
    let mut error_count = 0;
    let mut errors = HashMap::new();
    let mut total_matches = 0;

    for (idx, file_path) in all_files.iter().enumerate() {
        let file_name = file_path.display().to_string();
        match process_single_file(
            file_path,
            &output_path,
            &compiled_rules_vec,
            force_txt,
            &filename_suffix,
        ) {
            Ok(matches) => {
                success_count += 1;
                total_matches += matches;
                add_log(
                    format!(
                        "[{}/{}] {}: 成功 (匹配 {} 次)",
                        idx + 1,
                        all_files.len(),
                        file_name,
                        matches
                    ),
                    "info",
                );
            }
            Err(e) => {
                error_count += 1;
                errors.insert(file_name.clone(), e.clone());
                add_log(
                    format!(
                        "[{}/{}] {}: 失败 - {}",
                        idx + 1,
                        all_files.len(),
                        file_name,
                        e
                    ),
                    "error",
                );
            }
        }
    }

    let duration = start_time.elapsed();
    let duration_ms = duration.as_secs_f64() * 1000.0;

    add_log("========== 处理完成 ==========".to_string(), "info");
    add_log(format!("成功: {} 个文件", success_count), "info");
    add_log(
        format!("失败: {} 个文件", error_count),
        if error_count > 0 { "warn" } else { "info" },
    );
    add_log(format!("总匹配次数: {}", total_matches), "info");
    add_log(format!("总耗时: {:.2}ms", duration_ms), "info");
    add_log("================================".to_string(), "info");

    Ok(ProcessResult {
        success_count,
        error_count,
        total_matches,
        duration_ms,
        errors,
        logs,
    })
}

// 递归收集目录中的所有文件
fn collect_files_recursive(dir: &Path, files: &mut Vec<PathBuf>) -> Result<(), String> {
    if dir.is_dir() {
        let entries =
            fs::read_dir(dir).map_err(|e| format!("读取目录失败 {}: {}", dir.display(), e))?;

        for entry in entries {
            let entry = entry.map_err(|e| format!("读取目录项失败: {}", e))?;
            let path = entry.path();

            if path.is_file() {
                files.push(path);
            } else if path.is_dir() {
                collect_files_recursive(&path, files)?;
            }
        }
    }
    Ok(())
}

// 处理单个文件，返回总匹配次数
fn process_single_file(
    file_path: &Path,
    output_dir: &Path,
    rules: &[(Regex, String, String, String)], // (regex, replacement, pattern, flags)
    force_txt: bool,
    filename_suffix: &str,
) -> Result<usize, String> {
    // 读取文件内容
    let content = fs::read_to_string(file_path).map_err(|e| format!("读取文件失败: {}", e))?;

    let original_len = content.len();

    // 应用所有正则规则
    let mut processed = content.clone();
    let mut total_matches = 0;

    for (regex, replacement, _pattern, _flags) in rules {
        let before = processed.clone();
        let matches = regex.find_iter(&before).count();
        if matches > 0 {
            processed = regex
                .replace_all(&processed, replacement.as_str())
                .to_string();
            total_matches += matches;
        }
    }

    let final_len = processed.len();
    let text_changed = content != processed;

    // 构造输出文件路径
    let original_name = file_path
        .file_stem()
        .ok_or_else(|| "无法获取文件名".to_string())?
        .to_string_lossy();

    let extension = if force_txt {
        "txt".to_string()
    } else {
        file_path
            .extension()
            .map(|e| e.to_string_lossy().to_string())
            .unwrap_or_else(|| "txt".to_string())
    };

    let final_name = if filename_suffix.is_empty() {
        format!("{}.{}", original_name, extension)
    } else {
        format!("{}{}.{}", original_name, filename_suffix, extension)
    };

    let output_file = output_dir.join(final_name);

    // 写入处理后的内容
    fs::write(&output_file, &processed).map_err(|e| format!("写入文件失败: {}", e))?;

    // 如果文本发生变化，输出详细统计
    if text_changed {
        let len_diff = final_len as i64 - original_len as i64;
        let sign = if len_diff >= 0 { "+" } else { "" };
        log::debug!(
            "    原始长度: {} 字符, 处理后: {} 字符 ({}{})",
            original_len,
            final_len,
            sign,
            len_diff
        );
    }

    Ok(total_matches)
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

/// 为前端安全策略解析路径：
/// - 现有路径会解析所有符号链接；
/// - 尚未创建的写入目标会解析最深已存在祖先，再附加剩余路径段。
#[tauri::command]
pub fn resolve_path_for_security(path: String) -> Result<String, String> {
    resolve_path_for_security_impl(Path::new(&path))
        .map(|resolved| resolved.to_string_lossy().to_string())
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
        assert!(prepare_transfer_paths(
            safe.to_str().unwrap(),
            safe.join("jump/../../safe/child").to_str().unwrap(),
            true
        )
        .is_err());
    }

    fn external_rule(path: &Path, rule_type: &str) -> ExternalTransferSecurityRule {
        ExternalTransferSecurityRule {
            path: path.to_string_lossy().to_string(),
            rule_type: rule_type.to_string(),
        }
    }

    #[test]
    fn external_transfer_enforces_whitelist_boundaries_and_size() {
        let temp = tempdir().unwrap();
        let allowed = temp.path().join("allowed");
        let prefix_collision = temp.path().join("allowed-copy");
        fs::create_dir_all(&allowed).unwrap();
        fs::create_dir_all(&prefix_collision).unwrap();
        let allowed_file = allowed.join("small.txt");
        let outside_file = prefix_collision.join("small.txt");
        fs::write(&allowed_file, b"ok").unwrap();
        fs::write(&outside_file, b"no").unwrap();
        let allowed_dirs = vec![allowed.to_string_lossy().to_string()];

        let inspection =
            inspect_external_transfer_impl(&allowed_file, &allowed_dirs, &[], "whitelist", 2)
                .unwrap();
        assert_eq!(inspection.policy, "allow");
        assert_eq!(inspection.size, 2);

        assert!(
            inspect_external_transfer_impl(&outside_file, &allowed_dirs, &[], "whitelist", 2,)
                .is_err()
        );
        assert!(
            inspect_external_transfer_impl(&allowed_file, &allowed_dirs, &[], "whitelist", 1,)
                .is_err()
        );
    }

    #[test]
    fn external_transfer_requires_approval_and_blocks_dead_zones() {
        let temp = tempdir().unwrap();
        let allowed = temp.path().join("allowed");
        let approve = allowed.join("approve");
        let blocked = approve.join("blocked");
        fs::create_dir_all(&blocked).unwrap();
        let approval_file = approve.join("approval.txt");
        let blocked_file = blocked.join("blocked.txt");
        fs::write(&approval_file, b"approval").unwrap();
        fs::write(&blocked_file, b"blocked").unwrap();
        let allowed_dirs = vec![allowed.to_string_lossy().to_string()];
        let rules = vec![
            external_rule(&approve, "approve"),
            external_rule(&blocked, "block"),
        ];

        let inspection = inspect_external_transfer_impl(
            &approval_file,
            &allowed_dirs,
            &rules,
            "whitelist",
            1024,
        )
        .unwrap();
        assert_eq!(inspection.policy, "approve");
        assert!(inspect_external_transfer_impl(
            &blocked_file,
            &allowed_dirs,
            &rules,
            "whitelist",
            1024,
        )
        .is_err());
    }

    #[test]
    fn external_transfer_keeps_dead_zone_priority_over_deeper_approval() {
        let temp = tempdir().unwrap();
        let parent = temp.path().join("blocked");
        let child = parent.join("review");
        fs::create_dir_all(&child).unwrap();
        let file = child.join("fixture.txt");
        fs::write(&file, "protected").unwrap();
        for rules in [
            vec![
                external_rule(&parent, "block"),
                external_rule(&child, "approve"),
            ],
            vec![
                external_rule(&child, "approve"),
                external_rule(&parent, "block"),
            ],
        ] {
            assert!(inspect_external_transfer_impl(&file, &[], &rules, "blacklist", 1024).is_err());
        }
    }

    #[cfg(windows)]
    #[test]
    fn external_transfer_rejects_unc_paths() {
        assert!(inspect_external_transfer_impl(
            Path::new(r"\\server\share\file.txt"),
            &[],
            &[],
            "blacklist",
            1024,
        )
        .is_err());
    }
}

#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ExternalTransferSecurityRule {
    pub path: String,
    #[serde(rename = "type")]
    pub rule_type: String,
}

#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ExternalTransferInspection {
    pub normalized_path: String,
    pub size: u64,
    pub mime_type: String,
    pub policy: String,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ExternalTransferReadResult {
    pub normalized_path: String,
    pub size: u64,
    pub mime_type: String,
    pub file_data: String,
}

fn is_unc_path(path: &Path) -> bool {
    #[cfg(windows)]
    {
        let value = path.as_os_str().to_string_lossy();
        value.starts_with(r"\\")
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        false
    }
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

fn inspect_external_transfer_impl(
    path: &Path,
    allowed_directories: &[String],
    black_list_rules: &[ExternalTransferSecurityRule],
    sandbox_mode: &str,
    max_file_size: u64,
) -> Result<ExternalTransferInspection, String> {
    if is_unc_path(path) {
        return Err("外部文件传输不允许 UNC 或网络共享路径".to_string());
    }
    if sandbox_mode != "whitelist" && sandbox_mode != "blacklist" {
        return Err("安全沙箱配置无效：sandboxMode 必须是 whitelist 或 blacklist".to_string());
    }

    let resolved = resolve_path_for_security_impl(path)?;
    let metadata = fs::metadata(&resolved)
        .map_err(|error| format!("读取文件元数据失败 {}: {error}", resolved.display()))?;
    if !metadata.is_file() {
        return Err(format!(
            "外部文件传输只允许普通文件: {}",
            resolved.display()
        ));
    }
    if metadata.len() > max_file_size {
        return Err(format!(
            "文件大小 {} 字节超过外部传输上限 {} 字节",
            metadata.len(),
            max_file_size
        ));
    }

    if sandbox_mode == "whitelist" {
        let mut allowed = false;
        for directory in allowed_directories {
            let root = resolve_path_for_security_impl(Path::new(directory))?;
            if path_is_within(&resolved, &root) {
                allowed = true;
                break;
            }
        }
        if !allowed {
            return Err(format!(
                "安全沙箱拦截：路径不在允许的白名单目录中: {}",
                resolved.display()
            ));
        }
    }

    let mut policy = "allow";
    for rule in black_list_rules {
        if rule.rule_type != "block" && rule.rule_type != "approve" {
            return Err("安全沙箱配置无效：规则类型必须是 block 或 approve".to_string());
        }
        let rule_path = resolve_path_for_security_impl(Path::new(&rule.path))?;
        if path_is_within(&resolved, &rule_path) {
            if rule.rule_type == "block" {
                return Err(format!("安全规则禁止外部传输文件: {}", resolved.display()));
            }
            policy = "approve";
        }
    }

    Ok(ExternalTransferInspection {
        normalized_path: resolved.to_string_lossy().to_string(),
        size: metadata.len(),
        mime_type: crate::utils::mime::guess_mime_type(&resolved),
        policy: policy.to_string(),
    })
}

#[tauri::command]
pub fn inspect_file_for_external_transfer(
    path: String,
    allowed_directories: Vec<String>,
    black_list_rules: Vec<ExternalTransferSecurityRule>,
    sandbox_mode: String,
    max_file_size: u64,
) -> Result<ExternalTransferInspection, String> {
    inspect_external_transfer_impl(
        Path::new(&path),
        &allowed_directories,
        &black_list_rules,
        &sandbox_mode,
        max_file_size,
    )
}

#[tauri::command]
pub fn read_file_for_external_transfer(
    path: String,
    allowed_directories: Vec<String>,
    black_list_rules: Vec<ExternalTransferSecurityRule>,
    sandbox_mode: String,
    max_file_size: u64,
    approval_granted: bool,
) -> Result<ExternalTransferReadResult, String> {
    use base64::{engine::general_purpose, Engine as _};

    let inspection = inspect_external_transfer_impl(
        Path::new(&path),
        &allowed_directories,
        &black_list_rules,
        &sandbox_mode,
        max_file_size,
    )?;
    if inspection.policy == "approve" && !approval_granted {
        return Err("该路径位于审批区，外部文件传输需要本地批准".to_string());
    }

    let bytes = fs::read(&inspection.normalized_path)
        .map_err(|error| format!("读取文件失败 {}: {error}", inspection.normalized_path))?;
    if bytes.len() as u64 > max_file_size {
        return Err(format!(
            "文件在读取期间超过外部传输上限 {max_file_size} 字节"
        ));
    }

    Ok(ExternalTransferReadResult {
        normalized_path: inspection.normalized_path,
        size: bytes.len() as u64,
        mime_type: inspection.mime_type,
        file_data: general_purpose::STANDARD.encode(bytes),
    })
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
        scope.ensure_operation("delete_file", Some(Path::new(&file_path)), None, None)?;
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
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RegexValidation {
    pub is_valid: bool,
    pub error_message: Option<String>,
    pub parsed_pattern: Option<String>,
    pub parsed_flags: Option<String>,
    pub warning: Option<String>,
}

// Tauri 命令：验证正则表达式的 Rust 兼容性
#[tauri::command]
pub fn validate_regex_pattern(regex: String) -> RegexValidation {
    // 解析正则表达式
    let (pattern, flags) = match parse_regex_pattern(&regex) {
        Ok(result) => result,
        Err(e) => {
            return RegexValidation {
                is_valid: false,
                error_message: Some(e),
                parsed_pattern: None,
                parsed_flags: None,
                warning: None,
            };
        }
    };

    // 检查是否有被过滤的 g 标志
    let has_g_warning = regex.contains("/g") && !flags.contains('g');

    // 尝试编译正则表达式
    match build_regex_with_flags(&pattern, &flags) {
        Ok(_) => {
            RegexValidation {
                is_valid: true,
                error_message: None,
                parsed_pattern: Some(pattern),
                parsed_flags: Some(flags.clone()),
                warning: if has_g_warning {
                    Some("JavaScript 的 g 标志在 Rust 中不需要（replace_all 已是全局替换），已自动过滤".to_string())
                } else {
                    None
                },
            }
        }
        Err(e) => {
            // 检查是否是常见的不支持特性
            let error_str = e.to_string();
            let error_message = if error_str.contains("look-around")
                || error_str.contains("look-ahead")
                || error_str.contains("look-behind")
            {
                format!(
                    "Rust 正则引擎不支持前瞻/后瞻断言 (?=...) (?!...) (?<=...) (?<!...)：{}",
                    e
                )
            } else if error_str.contains("backreference") {
                format!("Rust 正则引擎不支持反向引用 \\1 \\2 等：{}", e)
            } else {
                format!("无效的正则表达式：{}", e)
            };

            RegexValidation {
                is_valid: false,
                error_message: Some(error_message),
                parsed_pattern: Some(pattern),
                parsed_flags: Some(flags),
                warning: None,
            }
        }
    }
}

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

// Tauri 命令：在应用数据目录内复制整个目录
// 用于智能体复制等场景，一次性复制所有资产文件
#[tauri::command]
pub async fn copy_directory_in_app_data(
    app: AppHandle,
    source_relative_path: String,
    target_relative_path: String,
) -> Result<String, String> {
    // 获取应用数据目录
    let app_data_dir = crate::get_app_data_dir(app.config());

    // 构建完整路径
    let source_path = app_data_dir.join(&source_relative_path);
    let target_path = app_data_dir.join(&target_relative_path);

    // 安全性检查：确保路径仍在 app_data_dir 内
    if !source_path.starts_with(&app_data_dir) {
        return Err("源路径不在应用数据目录内".to_string());
    }
    if !target_path.starts_with(&app_data_dir) {
        return Err("目标路径不在应用数据目录内".to_string());
    }

    // 检查源目录是否存在
    if !source_path.exists() {
        return Err(format!("源目录不存在: {}", source_path.display()));
    }
    if !source_path.is_dir() {
        return Err(format!("源路径不是目录: {}", source_path.display()));
    }

    // 确保目标目录存在
    if !target_path.exists() {
        fs::create_dir_all(&target_path).map_err(|e| format!("创建目标目录失败: {}", e))?;
    }

    // 使用 fs_extra 进行目录内容复制
    let mut options = fs_extra::dir::CopyOptions::new();
    options.content_only = true; // 只复制目录下的内容
    options.overwrite = true; // 允许覆盖（虽然目标目录应该是新的）

    // 执行复制：将 source_path 下的所有内容复制到 target_path 中
    fs_extra::dir::copy(&source_path, &target_path, &options)
        .map_err(|e| format!("复制目录内容失败: {}", e))?;

    Ok(format!(
        "目录已复制: {} -> {}",
        source_relative_path, target_relative_path
    ))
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

// Tauri 命令：强制追加内容到文件（绕过前端路径检查，自动创建父目录）
#[tauri::command]
pub async fn append_file_force(
    path: String,
    content: Vec<u8>,
    security: Option<AgentFileSecurity>,
) -> Result<(), String> {
    let file_path = PathBuf::from(&path);

    if let Some(ref scope) = security {
        scope.ensure_path(&file_path)?;
        scope.ensure_size(content.len() as u64)?;
        std::str::from_utf8(&content).map_err(|_| "追加内容必须是 UTF-8 文本".to_string())?;
    } else {
        // 通用调用方沿用原扩展名限制；Agent 调用使用显式路径安全配置。
        let allowed_extensions = ["log", "txt", "json", "jsonl"];
        let ext = file_path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_lowercase())
            .unwrap_or_default();

        if !allowed_extensions.contains(&ext.as_str()) {
            return Err(format!("安全限制：不允许追加到扩展名为 .{} 的文件", ext));
        }
    }

    // 确保父目录存在
    if let Some(parent) = file_path.parent() {
        if !parent.exists() {
            fs::create_dir_all(parent).map_err(|e| format!("创建父目录失败: {}", e))?;
        }
    }

    // 以追加模式打开文件
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&file_path)
        .map_err(|e| format!("打开文件失败: {}", e))?;

    if let Some(ref scope) = security {
        let size = file
            .metadata()
            .map_err(|e| format!("读取文件信息失败: {e}"))?
            .len();
        let final_size = size
            .checked_add(content.len() as u64)
            .ok_or("文件大小溢出")?;
        scope.ensure_size(final_size)?;
    }
    file.write_all(&content)
        .map_err(|e| format!("写入文件失败: {}", e))?;

    Ok(())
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

// ==================== aio-file-operator 文件流转与搜索 ====================

/// 递归复制目录内容
fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    fs::create_dir_all(dst).map_err(|e| format!("创建目录 {}: {}", dst.display(), e))?;
    for entry in fs::read_dir(src).map_err(|e| format!("读取目录 {}: {}", src.display(), e))? {
        let entry = entry.map_err(|e| format!("遍历目录项失败: {}", e))?;
        let entry_path = entry.path();
        let target_path = dst.join(entry.file_name());
        if entry
            .file_type()
            .map_err(|error| format!("读取目录项失败: {error}"))?
            .is_symlink()
        {
            return Err(format!(
                "目录复制包含符号链接，请单独处理该链接: {}",
                entry_path.display()
            ));
        }
        if entry_path.is_dir() {
            copy_dir_recursive(&entry_path, &target_path)?;
        } else {
            fs::copy(&entry_path, &target_path)
                .map_err(|e| format!("复制文件 {}: {}", entry_path.display(), e))?;
        }
    }
    Ok(())
}

/// 校验复制/移动的源与目标，确保目标父目录存在。
/// 返回 (source, target, 是否需要删除已存在的目标)。
fn prepare_transfer_paths(
    source_path: &str,
    target_path: &str,
    overwrite: bool,
) -> Result<(PathBuf, PathBuf, bool), String> {
    let source = PathBuf::from(source_path);
    let target = PathBuf::from(target_path);

    if !source.exists() {
        return Err(format!("源路径不存在: {}", source_path));
    }
    let resolved_source = resolve_path_for_security_impl(&source)?;
    let resolved_target = resolve_path_for_security_impl(&target)?;
    if resolved_source == resolved_target {
        return Err("源路径与目标路径相同，拒绝操作".to_string());
    }
    if source.is_dir() && path_is_within(&resolved_target, &resolved_source) {
        return Err("不能将目录移动/复制到其自身内部".to_string());
    }

    if target.is_dir() && path_is_within(&resolved_source, &resolved_target) {
        return Err("目标目录包含源路径，拒绝覆盖该目录".into());
    }

    let mut remove_existing = false;
    if target.exists() {
        if !overwrite {
            return Err(format!("目标路径已存在: {}", target_path));
        }
        remove_existing = true;
    }

    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() && !parent.exists() {
            fs::create_dir_all(parent).map_err(|e| format!("创建父目录失败: {}", e))?;
        }
    }

    Ok((source, target, remove_existing))
}

fn remove_path(path: &Path, label: &str) -> Result<(), String> {
    if path.is_dir() {
        fs::remove_dir_all(path).map_err(|e| format!("删除{}目录失败: {}", label, e))
    } else {
        fs::remove_file(path).map_err(|e| format!("删除{}文件失败: {}", label, e))
    }
}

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

/// Tauri 命令：复制文件或目录（供 aio-file-operator 使用，前端已完成沙箱校验）
#[tauri::command]
pub async fn copy_path_force(
    source_path: String,
    target_path: String,
    overwrite: Option<bool>,
    security: Option<AgentFileSecurity>,
) -> Result<(), String> {
    if let Some(ref scope) = security {
        scope.ensure_operation(
            "copy_file",
            None,
            Some(Path::new(&source_path)),
            Some(Path::new(&target_path)),
        )?;
    }
    let (source, target, remove_existing) =
        prepare_transfer_paths(&source_path, &target_path, overwrite.unwrap_or(false))?;

    if remove_existing {
        remove_path(&target, "已存在的目标")?;
    }

    if source.is_dir() {
        copy_dir_recursive(&source, &target)
    } else {
        fs::copy(&source, &target)
            .map_err(|e| format!("复制文件失败: {}", e))
            .map(|_| ())
    }
}

/// Tauri 命令：移动或重命名文件/目录（供 aio-file-operator 使用，前端已完成沙箱校验）。
/// rename 失败（如跨盘符）时自动回退为复制 + 删除源。
#[tauri::command]
pub async fn move_path_force(
    source_path: String,
    target_path: String,
    overwrite: Option<bool>,
    security: Option<AgentFileSecurity>,
) -> Result<(), String> {
    if let Some(ref scope) = security {
        scope.ensure_operation(
            "move_file",
            None,
            Some(Path::new(&source_path)),
            Some(Path::new(&target_path)),
        )?;
    }
    let (source, target, remove_existing) =
        prepare_transfer_paths(&source_path, &target_path, overwrite.unwrap_or(false))?;

    if remove_existing {
        remove_path(&target, "已存在的目标")?;
    }

    match fs::rename(&source, &target) {
        Ok(()) => Ok(()),
        Err(rename_err) => {
            // 跨盘符等场景 rename 会失败，回退为复制 + 删除源
            let is_dir = source.is_dir();
            if is_dir {
                copy_dir_recursive(&source, &target)?;
            } else {
                fs::copy(&source, &target)
                    .map_err(|e| format!("跨盘移动复制失败: {}", e))
                    .map(|_| ())?;
            }
            remove_path(&source, "源").map_err(|remove_err| {
                format!(
                    "内容已复制到目标但删除源失败（rename 错误: {}，删除错误: {}）",
                    rename_err, remove_err
                )
            })
        }
    }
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
