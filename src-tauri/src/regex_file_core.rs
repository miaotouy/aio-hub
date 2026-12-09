// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs,
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
    time::Instant,
};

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
pub fn process_files_with_regex(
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
            Ok((matches, output_file)) => {
                success_count += 1;
                total_matches += matches;
                add_log(
                    format!(
                        "[{}/{}] {} -> {}: 成功 (匹配 {} 次)",
                        idx + 1,
                        all_files.len(),
                        file_name,
                        output_file.display(),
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
) -> Result<(usize, PathBuf), String> {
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

    let stem = format!("{}{}", original_name, filename_suffix);
    let mut sequence = 0u64;
    let output_file = loop {
        let name = if sequence == 0 {
            format!("{}.{}", stem, extension)
        } else {
            format!("{}_{}.{}", stem, sequence, extension)
        };
        let target = output_dir.join(name);
        // Reserve the name at creation time so concurrent jobs also retain each output.
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&target)
        {
            Ok(mut file) => {
                if let Err(error) = file.write_all(processed.as_bytes()) {
                    drop(file);
                    let _ = fs::remove_file(&target);
                    return Err(format!("写入文件失败 {}: {}", target.display(), error));
                }
                break target;
            }
            Err(error) if error.kind() == ErrorKind::AlreadyExists => sequence += 1,
            Err(error) => return Err(format!("创建输出文件失败 {}: {}", target.display(), error)),
        }
    };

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

    Ok((total_matches, output_file))
}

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
