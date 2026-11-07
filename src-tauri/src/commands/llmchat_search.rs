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

use futures_util::stream::{self, StreamExt};
use regex::{Regex, RegexBuilder};
use rusqlite::{Connection, OpenFlags, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::borrow::Cow;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tauri::ipc::Channel;
use tauri::{AppHandle, State};
use tokio::fs;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;
use unicode_segmentation::UnicodeSegmentation;
use walkdir::WalkDir;

const LLM_CHAT_MODULE_DIR: &str = "llm-chat";
const AGENT_MANAGER_MODULE_DIR: &str = "agent-manager";
const AGENTS_SUBDIR: &str = "agents";

fn llm_chat_data_dir(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join(LLM_CHAT_MODULE_DIR)
}

fn agent_manager_data_dir(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join(AGENT_MANAGER_MODULE_DIR)
}

fn agent_search_result_path(agent_id: &str) -> String {
    format!("{AGENT_MANAGER_MODULE_DIR}/{AGENTS_SUBDIR}/{agent_id}/agent.json")
}

// --- 输出数据结构 ---

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct MatchDetail {
    pub field: String, // "name", "displayName", "description", "presetMessage", "content"
    pub context: String, // 包含匹配项的上下文片段
    pub role: Option<String>, // 如果是消息匹配，记录消息角色
    pub match_offsets: Vec<(usize, usize)>, // 匹配项在 context 中的起止字节偏移 (start, end)
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct SearchResult {
    pub id: String,
    pub kind: String, // "agent" | "session"
    pub title: String,
    pub matches: Vec<MatchDetail>,
    pub updated_at: Option<String>,
    pub path: String, // 文件相对路径，方便前端引用
}

// --- 流式搜索相关数据结构 ---

#[derive(Debug, Serialize, Clone)]
#[serde(tag = "type", content = "data", rename_all = "camelCase")]
pub enum SearchStreamPayload {
    Progress {
        files_scanned: usize,
        files_matched: usize,
    },
    ResultBatch(Vec<SearchResult>),
    Done {
        duration_ms: f64,
    },
}

fn send_search_stream_event(
    on_event: &Channel<SearchStreamPayload>,
    payload: SearchStreamPayload,
    cancel_token: &CancellationToken,
) -> bool {
    if on_event.send(payload).is_err() {
        cancel_token.cancel();
        false
    } else {
        true
    }
}

fn reserve_result_slot(total_results: &AtomicUsize, max_results: usize) -> bool {
    loop {
        let current = total_results.load(Ordering::Relaxed);
        if current >= max_results {
            return false;
        }

        if total_results
            .compare_exchange(current, current + 1, Ordering::AcqRel, Ordering::Relaxed)
            .is_ok()
        {
            return true;
        }
    }
}

// --- 取消机制 ---

pub struct LlmChatSearchCancellation {
    token: Mutex<CancellationToken>,
}

impl LlmChatSearchCancellation {
    pub fn new() -> Self {
        Self {
            token: Mutex::new(CancellationToken::new()),
        }
    }

    fn lock_token(&self) -> MutexGuard<'_, CancellationToken> {
        self.token.lock().unwrap_or_else(|err| err.into_inner())
    }

    pub fn begin_search(&self) -> CancellationToken {
        let mut token = self.lock_token();
        token.cancel();
        *token = CancellationToken::new();
        token.clone()
    }

    pub fn cancel(&self) {
        self.lock_token().cancel();
    }

    #[allow(dead_code)]
    pub fn reset(&self) -> CancellationToken {
        self.begin_search()
    }

    #[allow(dead_code)]
    pub fn is_cancelled(&self) -> bool {
        self.lock_token().is_cancelled()
    }
}

impl Default for LlmChatSearchCancellation {
    fn default() -> Self {
        Self::new()
    }
}

// --- Agent 相关数据结构 ---

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PartialAgent<'a> {
    #[serde(borrow)]
    id: Cow<'a, str>,
    #[serde(borrow)]
    name: Cow<'a, str>,
    #[serde(default, borrow)]
    display_name: Option<Cow<'a, str>>,
    #[serde(default, borrow)]
    description: Option<Cow<'a, str>>,
    #[serde(default, borrow)]
    preset_messages: Option<Vec<PartialMessageNode<'a>>>,
    #[serde(default, borrow)]
    last_used_at: Option<Cow<'a, str>>,
    #[serde(default, borrow)]
    created_at: Option<Cow<'a, str>>,
}

// Agent search consumes committed documents, including durable deletion markers.
#[derive(Deserialize)]
struct AgentRepositorySearchRecord<'a> {
    schema: u32,
    #[serde(borrow)]
    document: Option<PartialAgent<'a>>,
}

fn parse_search_agent(content: &str, authoritative: bool) -> Option<PartialAgent<'_>> {
    if authoritative {
        let record: AgentRepositorySearchRecord<'_> = serde_json::from_str(content).ok()?;
        if record.schema != 1 {
            return None;
        }
        record.document
    } else {
        serde_json::from_str(content).ok()
    }
}

// --- Session 相关数据结构 ---

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PartialSession<'a> {
    #[serde(borrow)]
    id: Cow<'a, str>,
    #[serde(borrow)]
    name: Cow<'a, str>,
    #[serde(default, borrow)]
    updated_at: Option<Cow<'a, str>>,
    #[serde(default, borrow)]
    nodes: HashMap<String, PartialMessageNode<'a>>,
}

// --- 通用消息节点结构 ---

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PartialMessageNode<'a> {
    #[serde(default, borrow)]
    content: Option<Cow<'a, str>>,
    #[serde(default, borrow)]
    role: Option<Cow<'a, str>>,
    #[serde(default, borrow)]
    name: Option<Cow<'a, str>>, // 预设消息的显示名称
    #[serde(default, borrow)]
    metadata: Option<PartialMetadata<'a>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PartialMetadata<'a> {
    #[serde(default, borrow)]
    reasoning_content: Option<Cow<'a, str>>,
}

// --- 搜索匹配器 ---

/// 搜索匹配器，封装三种匹配模式的逻辑
#[derive(Clone)]
enum SearchMatcher {
    /// 单正则匹配（exact 整体匹配 / or 任一关键词匹配）
    Single(Regex),
    /// 多正则全部匹配（and 模式，所有关键词都必须出现）
    All(Vec<Regex>),
}

impl SearchMatcher {
    /// 构建搜索匹配器
    /// query: 原始查询字符串
    /// match_mode: "exact" | "and" | "or"
    fn build(query: &str, match_mode: &str) -> Result<Self, String> {
        match match_mode {
            "and" => {
                let keywords: Vec<&str> = query.split_whitespace().collect();
                if keywords.is_empty() {
                    return Err("查询关键词为空".to_string());
                }
                // 单个关键词退化为 exact 模式
                if keywords.len() == 1 {
                    let re = RegexBuilder::new(&regex::escape(keywords[0]))
                        .case_insensitive(true)
                        .build()
                        .map_err(|e| format!("Invalid regex: {}", e))?;
                    return Ok(SearchMatcher::Single(re));
                }
                let regexes: Result<Vec<Regex>, String> = keywords
                    .iter()
                    .map(|kw| {
                        RegexBuilder::new(&regex::escape(kw))
                            .case_insensitive(true)
                            .build()
                            .map_err(|e| format!("Invalid regex: {}", e))
                    })
                    .collect();
                Ok(SearchMatcher::All(regexes?))
            }
            "or" => {
                let keywords: Vec<&str> = query.split_whitespace().collect();
                if keywords.is_empty() {
                    return Err("查询关键词为空".to_string());
                }
                // 单个关键词退化为 exact 模式
                if keywords.len() == 1 {
                    let re = RegexBuilder::new(&regex::escape(keywords[0]))
                        .case_insensitive(true)
                        .build()
                        .map_err(|e| format!("Invalid regex: {}", e))?;
                    return Ok(SearchMatcher::Single(re));
                }
                // 构建 keyword1|keyword2|keyword3 的正则
                let pattern = keywords
                    .iter()
                    .map(|kw| regex::escape(kw))
                    .collect::<Vec<_>>()
                    .join("|");
                let re = RegexBuilder::new(&pattern)
                    .case_insensitive(true)
                    .build()
                    .map_err(|e| format!("Invalid regex: {}", e))?;
                Ok(SearchMatcher::Single(re))
            }
            // "exact" 或其他值，默认整体匹配
            _ => {
                let re = RegexBuilder::new(&regex::escape(query))
                    .case_insensitive(true)
                    .build()
                    .map_err(|e| format!("Invalid regex: {}", e))?;
                Ok(SearchMatcher::Single(re))
            }
        }
    }

    /// 检查文本是否匹配
    fn is_match(&self, text: &str) -> bool {
        match self {
            SearchMatcher::Single(re) => re.is_match(text),
            SearchMatcher::All(regexes) => regexes.iter().all(|re| re.is_match(text)),
        }
    }

    /// 提取匹配上下文
    /// 对于 Single 模式，直接使用该正则提取
    /// 对于 All 模式，使用第一个匹配到的正则提取上下文
    fn extract_context(
        &self,
        text: &str,
        context_len: usize,
    ) -> Option<(String, Vec<(usize, usize)>)> {
        match self {
            SearchMatcher::Single(re) => {
                extract_context_with_regex(text, std::slice::from_ref(re), context_len)
            }
            SearchMatcher::All(regexes) => {
                // 先确认所有关键词都存在
                if !regexes.iter().all(|re| re.is_match(text)) {
                    return None;
                }
                // 使用所有正则提取上下文并标记
                extract_context_with_regex(text, regexes, context_len)
            }
        }
    }
}

// --- 辅助函数 ---

/// 使用一组 Regex 提取匹配上下文并返回匹配位置
/// text: 原始文本
/// regexes: 预编译的正则表达式列表
/// context_len: 上下文长度（前后保留的字符数）
fn extract_context_with_regex(
    text: &str,
    regexes: &[Regex],
    context_len: usize,
) -> Option<(String, Vec<(usize, usize)>)> {
    // 查找第一个匹配项（任意一个正则匹配到的第一个）
    let mut first_match: Option<regex::Match> = None;
    for re in regexes {
        if let Some(mat) = re.find(text) {
            match first_match {
                Some(ref current) if mat.start() < current.start() => first_match = Some(mat),
                None => first_match = Some(mat),
                _ => {}
            }
        }
    }

    let mat = first_match?;
    let match_start_byte = mat.start();
    let match_end_byte = mat.end();

    // --- 向前查找上下文起始字节位置 ---
    let mut context_start_byte = match_start_byte;
    let mut chars_before = 0;
    for (byte_idx, _) in text[..match_start_byte].char_indices().rev() {
        context_start_byte = byte_idx;
        chars_before += 1;
        if chars_before >= context_len {
            break;
        }
    }

    // --- 向后查找上下文结束字节位置 ---
    let mut context_end_byte = match_end_byte;
    let mut chars_after = 0;
    for (byte_offset, c) in text[match_end_byte..].char_indices() {
        context_end_byte = match_end_byte + byte_offset + c.len_utf8();
        chars_after += 1;
        if chars_after >= context_len {
            break;
        }
    }

    // --- 构建结果字符串和偏移量 ---
    let slice = &text[context_start_byte..context_end_byte];
    let mut context = String::with_capacity(slice.len());
    // 收集在此上下文范围内的所有匹配项
    // 注意：我们将字节偏移转换为字符索引，以适配前端 JS 字符串操作
    let mut match_offsets = Vec::new();
    for re in regexes {
        for mat in re.find_iter(slice) {
            let start_char = slice[..mat.start()].graphemes(true).count();
            let end_char = start_char + slice[mat.start()..mat.end()].graphemes(true).count();
            match_offsets.push((start_char, end_char));
        }
    }

    // 排序并合并重叠的偏移量（如果有）
    match_offsets.sort_by_key(|m| m.0);
    let mut merged_offsets = Vec::new();
    if !match_offsets.is_empty() {
        let mut current = match_offsets[0];
        for next in match_offsets.into_iter().skip(1) {
            if next.0 <= current.1 {
                current.1 = current.1.max(next.1);
            } else {
                merged_offsets.push(current);
                current = next;
            }
        }
        merged_offsets.push(current);
    }

    // 替换换行符，同时保持偏移量有效（换行符替换为单空格，长度不变）
    for c in slice.chars() {
        match c {
            '\n' | '\r' => context.push(' '),
            _ => context.push(c),
        }
    }

    Some((context, merged_offsets))
}

// --- 核心命令 ---

// Read-only search consumes accepted session rows after migration; legacy files
// remain available for installations whose Bun repository has not initialized.
fn session_repository_ids(root: &Path) -> Result<Option<(PathBuf, Vec<String>)>, String> {
    let database = root.join("session-repository.sqlite");
    if !database.exists() {
        return Ok(None);
    }
    let expected_root = root
        .parent()
        .ok_or("会话目录无效")?
        .canonicalize()
        .map_err(|e| e.to_string())?
        .join(LLM_CHAT_MODULE_DIR);
    if root.canonicalize().map_err(|e| e.to_string())? != expected_root {
        return Err("会话目录包含重定向链接".into());
    }
    for suffix in ["", "-wal", "-shm", "-journal"] {
        let file = root.join(format!("session-repository.sqlite{suffix}"));
        if let Ok(meta) = std::fs::symlink_metadata(&file) {
            if meta.file_type().is_symlink()
                || file.canonicalize().map_err(|e| e.to_string())?
                    != expected_root.join(file.file_name().ok_or("会话文件名无效")?)
            {
                return Err("会话仓储包含重定向链接".into());
            }
        }
    }
    let connection = Connection::open_with_flags(&database, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|e| e.to_string())?;
    let schema: Option<String> = connection
        .query_row(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='metadata'",
            [],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    if schema.is_none() {
        return Ok(None);
    }
    let migrated: Option<String> = connection
        .query_row(
            "SELECT value_json FROM metadata WHERE id='migrationComplete'",
            [],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    if migrated.as_deref() != Some("true") {
        return Ok(None);
    }
    let mut statement = connection
        .prepare("SELECT id FROM sessions WHERE document_json IS NOT NULL")
        .map_err(|e| e.to_string())?;
    let ids = statement
        .query_map([], |row| row.get(0))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<String>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(Some((database, ids)))
}
fn read_repository_session(database: &Path, id: &str) -> Option<String> {
    let connection =
        Connection::open_with_flags(database, OpenFlags::SQLITE_OPEN_READ_ONLY).ok()?;
    connection
        .query_row(
            "SELECT document_json FROM sessions WHERE id=? AND document_json IS NOT NULL",
            [id],
            |row| row.get(0),
        )
        .optional()
        .ok()
        .flatten()
}

#[tauri::command]
pub async fn search_llm_data_stream(
    app: AppHandle,
    query: String,
    limit: Option<usize>,
    scope: Option<String>,
    match_mode: Option<String>,
    cancellation: State<'_, LlmChatSearchCancellation>,
    on_event: Channel<SearchStreamPayload>,
) -> Result<(), String> {
    let start_time = Instant::now();
    let query = query.trim().to_string();

    if query.is_empty() {
        cancellation.cancel();
        let _ = on_event.send(SearchStreamPayload::Done { duration_ms: 0.0 });
        return Ok(());
    }

    let scope_str = scope.unwrap_or_else(|| "all".to_string());
    let match_mode_str = match_mode.unwrap_or_else(|| "exact".to_string());
    let max_results = limit.unwrap_or(500);

    let app_data_dir = crate::get_app_data_dir(app.config());
    let llm_chat_dir = llm_chat_data_dir(&app_data_dir);
    let agent_manager_dir = agent_manager_data_dir(&app_data_dir);

    let files_scanned = Arc::new(AtomicUsize::new(0));
    let files_matched = Arc::new(AtomicUsize::new(0));
    let total_results = Arc::new(AtomicUsize::new(0));

    let cancel_token = cancellation.begin_search();

    // 创建 mpsc channel 收集单个结果
    let (tx, mut rx) = mpsc::channel::<SearchResult>(500);

    let files_scanned_agent = files_scanned.clone();
    let files_scanned_session = files_scanned.clone();
    let files_matched_agent = files_matched.clone();
    let files_matched_session = files_matched.clone();
    let total_results_agent = total_results.clone();
    let total_results_session = total_results.clone();
    let cancel_agent = cancel_token.clone();
    let cancel_session = cancel_token.clone();

    let tx_agent = tx.clone();
    let tx_session = tx.clone();

    let agent_dir = agent_manager_dir.clone();
    let session_dir = llm_chat_dir.clone();
    let query_agent = query.clone();
    let query_session = query.clone();
    let match_mode_agent = match_mode_str.clone();
    let match_mode_session = match_mode_str.clone();
    let scope_agent = scope_str.clone();
    let scope_session = scope_str;
    let max_results_agent = max_results;
    let max_results_session = max_results;

    // 启动搜索任务
    let agent_handle = tokio::spawn(async move {
        if scope_agent == "session" {
            return;
        }
        let repository_dir = agent_dir.join("repository");
        let authoritative = repository_dir.is_dir();
        let agents_dir = if authoritative {
            repository_dir
        } else {
            agent_dir.join(AGENTS_SUBDIR)
        };
        if !agents_dir.exists() {
            return;
        }

        let paths: Vec<PathBuf> = WalkDir::new(&agents_dir)
            .min_depth(1)
            .max_depth(2)
            .into_iter()
            .filter_map(|e| e.ok())
            .filter(|e| {
                e.file_type().is_file()
                    && if authoritative {
                        e.path().extension().is_some_and(|ext| ext == "json")
                    } else {
                        e.file_name() == "agent.json"
                    }
            })
            .map(|e| e.path().to_owned())
            .collect();

        let matcher = match SearchMatcher::build(&query_agent, &match_mode_agent) {
            Ok(m) => m,
            Err(_) => return,
        };

        stream::iter(paths)
            .map(|path| {
                let cancel = cancel_agent.clone();
                let files_scanned = files_scanned_agent.clone();
                let files_matched = files_matched_agent.clone();
                let total_results = total_results_agent.clone();
                let matcher = matcher.clone();
                let tx = tx_agent.clone();
                async move {
                    if cancel.is_cancelled() {
                        return None;
                    }

                    let content = fs::read_to_string(&path).await.ok()?;
                    files_scanned.fetch_add(1, Ordering::Relaxed);

                    if cancel.is_cancelled() {
                        return None;
                    }

                    if !matcher.is_match(&content) {
                        return None;
                    }

                    let agent = parse_search_agent(&content, authoritative)?;
                    let mut matches = Vec::new();

                    if let Some((ctx, offsets)) = matcher.extract_context(&agent.name, 100) {
                        matches.push(MatchDetail {
                            field: "name".to_string(),
                            context: ctx,
                            role: None,
                            match_offsets: offsets,
                        });
                    }

                    if let Some(display_name) = &agent.display_name {
                        if let Some((ctx, offsets)) = matcher.extract_context(display_name, 100) {
                            matches.push(MatchDetail {
                                field: "displayName".to_string(),
                                context: ctx,
                                role: None,
                                match_offsets: offsets,
                            });
                        }
                    }

                    if let Some(desc) = &agent.description {
                        if let Some((ctx, offsets)) = matcher.extract_context(desc, 60) {
                            matches.push(MatchDetail {
                                field: "description".to_string(),
                                context: ctx,
                                role: None,
                                match_offsets: offsets,
                            });
                        }
                    }

                    if let Some(preset_messages) = &agent.preset_messages {
                        let mut matched_count = 0;
                        for msg in preset_messages {
                            if cancel.is_cancelled() || matched_count >= 3 {
                                break;
                            }

                            if let Some(name) = &msg.name {
                                if let Some((ctx, offsets)) = matcher.extract_context(name, 100) {
                                    matches.push(MatchDetail {
                                        field: "presetMessageName".to_string(),
                                        context: ctx,
                                        role: msg.role.as_ref().map(|r| r.to_string()),
                                        match_offsets: offsets,
                                    });
                                    matched_count += 1;
                                    continue;
                                }
                            }

                            if let Some(content) = &msg.content {
                                if let Some((ctx, offsets)) = matcher.extract_context(content, 60) {
                                    matches.push(MatchDetail {
                                        field: "presetMessage".to_string(),
                                        context: ctx,
                                        role: msg.role.as_ref().map(|r| r.to_string()),
                                        match_offsets: offsets,
                                    });
                                    matched_count += 1;
                                }
                            }
                        }
                    }

                    if matches.is_empty() {
                        return None;
                    }

                    if !reserve_result_slot(&total_results, max_results_agent) {
                        cancel.cancel();
                        return None;
                    }

                    files_matched.fetch_add(1, Ordering::Relaxed);

                    let title = agent
                        .display_name
                        .as_ref()
                        .unwrap_or(&agent.name)
                        .to_string();

                    let result = SearchResult {
                        id: agent.id.to_string(),
                        kind: "agent".to_string(),
                        title,
                        matches,
                        updated_at: agent
                            .last_used_at
                            .or(agent.created_at)
                            .map(|s| s.to_string()),
                        path: agent_search_result_path(&agent.id),
                    };

                    let sent = tokio::select! {
                        _ = cancel.cancelled() => false,
                        send_result = tx.send(result) => send_result.is_ok(),
                    };

                    if !sent {
                        cancel.cancel();
                        return None;
                    }

                    Some(())
                }
            })
            .buffer_unordered(50)
            .collect::<Vec<_>>()
            .await;
    });

    let session_handle = tokio::spawn(async move {
        if scope_session == "agent" {
            return;
        }
        let sessions_dir = session_dir.join("sessions");
        let (repository_path, paths) = match session_repository_ids(&session_dir) {
            Ok(Some((database, ids))) => (
                Some(database),
                ids.into_iter()
                    .map(|id| sessions_dir.join(format!("{id}.json")))
                    .collect::<Vec<_>>(),
            ),
            Ok(None) => {
                if !sessions_dir.exists() {
                    return;
                }
                (
                    None,
                    WalkDir::new(&sessions_dir)
                        .min_depth(1)
                        .max_depth(1)
                        .into_iter()
                        .filter_map(|entry| entry.ok())
                        .filter(|entry| {
                            entry.file_type().is_file()
                                && entry.path().extension().is_some_and(|ext| ext == "json")
                        })
                        .map(|entry| entry.path().to_owned())
                        .collect::<Vec<_>>(),
                )
            }
            Err(error) => {
                log::warn!("会话搜索无法读取权威仓储: {error}");
                return;
            }
        };

        let matcher = match SearchMatcher::build(&query_session, &match_mode_session) {
            Ok(m) => m,
            Err(_) => return,
        };

        stream::iter(paths)
            .map(|path| {
                let cancel = cancel_session.clone();
                let files_scanned = files_scanned_session.clone();
                let files_matched = files_matched_session.clone();
                let total_results = total_results_session.clone();
                let matcher = matcher.clone();
                let tx = tx_session.clone();
                let repository_path = repository_path.clone();
                async move {
                    if cancel.is_cancelled() {
                        return None;
                    }

                    let content = if let Some(database) = repository_path {
                        let id = path.file_stem()?.to_str()?.to_owned();
                        tokio::task::spawn_blocking(move || read_repository_session(&database, &id))
                            .await
                            .ok()??
                    } else {
                        fs::read_to_string(&path).await.ok()?
                    };
                    files_scanned.fetch_add(1, Ordering::Relaxed);

                    if cancel.is_cancelled() {
                        return None;
                    }

                    if !matcher.is_match(&content) {
                        return None;
                    }

                    let session = serde_json::from_str::<PartialSession>(&content).ok()?;
                    let mut matches = Vec::new();

                    if let Some((ctx, offsets)) = matcher.extract_context(&session.name, 100) {
                        matches.push(MatchDetail {
                            field: "name".to_string(),
                            context: ctx,
                            role: None,
                            match_offsets: offsets,
                        });
                    }

                    let mut matched_nodes_count = 0;
                    for node in session.nodes.values() {
                        if cancel.is_cancelled() || matched_nodes_count >= 5 {
                            break;
                        }

                        if let Some(content) = &node.content {
                            if let Some((ctx, offsets)) = matcher.extract_context(content, 60) {
                                matches.push(MatchDetail {
                                    field: "content".to_string(),
                                    context: ctx,
                                    role: node.role.as_ref().map(|r| r.to_string()),
                                    match_offsets: offsets,
                                });
                                matched_nodes_count += 1;
                            }
                        }

                        if let Some(metadata) = &node.metadata {
                            if let Some(reasoning) = &metadata.reasoning_content {
                                if let Some((ctx, offsets)) = matcher.extract_context(reasoning, 60)
                                {
                                    matches.push(MatchDetail {
                                        field: "reasoningContent".to_string(),
                                        context: ctx,
                                        role: node.role.as_ref().map(|r| r.to_string()),
                                        match_offsets: offsets,
                                    });
                                    matched_nodes_count += 1;
                                }
                            }
                        }
                    }

                    if matches.is_empty() {
                        return None;
                    }

                    if !reserve_result_slot(&total_results, max_results_session) {
                        cancel.cancel();
                        return None;
                    }

                    files_matched.fetch_add(1, Ordering::Relaxed);

                    let filename = path.file_name()?.to_string_lossy().to_string();

                    let result = SearchResult {
                        id: session.id.to_string(),
                        kind: "session".to_string(),
                        title: session.name.to_string(),
                        matches,
                        updated_at: session.updated_at.map(|s| s.to_string()),
                        path: format!("llm-chat/sessions/{}", filename),
                    };

                    let sent = tokio::select! {
                        _ = cancel.cancelled() => false,
                        send_result = tx.send(result) => send_result.is_ok(),
                    };

                    if !sent {
                        cancel.cancel();
                        return None;
                    }

                    Some(())
                }
            })
            .buffer_unordered(50)
            .collect::<Vec<_>>()
            .await;
    });
    drop(tx);

    // 主消费循环：从 rx 读取结果并批量发送
    let mut batch: Vec<SearchResult> = Vec::with_capacity(10);
    let mut last_emit = Instant::now();
    let batch_interval = Duration::from_millis(100);
    let batch_size = 10;

    let mut agent_done = false;
    let mut session_done = false;
    let mut events_open = true;

    loop {
        if cancel_token.is_cancelled() {
            break;
        }

        let total = total_results.load(Ordering::Relaxed);
        if total >= max_results {
            // 达到上限，flush batch 后退出
            if !batch.is_empty() {
                events_open = send_search_stream_event(
                    &on_event,
                    SearchStreamPayload::ResultBatch(std::mem::take(&mut batch)),
                    &cancel_token,
                );
            }
            cancel_token.cancel();
            break;
        }

        match tokio::time::timeout(Duration::from_millis(50), rx.recv()).await {
            Ok(Some(result)) => {
                batch.push(result);

                if batch.len() >= batch_size || last_emit.elapsed() >= batch_interval {
                    events_open = send_search_stream_event(
                        &on_event,
                        SearchStreamPayload::ResultBatch(std::mem::take(&mut batch)),
                        &cancel_token,
                    );
                    last_emit = Instant::now();
                    if !events_open {
                        break;
                    }
                }

                // 发送进度
                events_open = send_search_stream_event(
                    &on_event,
                    SearchStreamPayload::Progress {
                        files_scanned: files_scanned.load(Ordering::Relaxed),
                        files_matched: files_matched.load(Ordering::Relaxed),
                    },
                    &cancel_token,
                );
                if !events_open {
                    break;
                }
            }
            Ok(None) => {
                // channel 关闭
                if !agent_done && agent_handle.is_finished() {
                    agent_done = true;
                }
                if !session_done && session_handle.is_finished() {
                    session_done = true;
                }
                if agent_done && session_done {
                    break;
                }
                // 继续等待另一个任务完成
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            Err(_) => {
                // 超时
                if !batch.is_empty() {
                    events_open = send_search_stream_event(
                        &on_event,
                        SearchStreamPayload::ResultBatch(std::mem::take(&mut batch)),
                        &cancel_token,
                    );
                    if !events_open {
                        break;
                    }
                }

                if !agent_done && agent_handle.is_finished() {
                    agent_done = true;
                }
                if !session_done && session_handle.is_finished() {
                    session_done = true;
                }
                if agent_done && session_done {
                    break;
                }
            }
        }
    }

    rx.close();
    while rx.try_recv().is_ok() {}

    // 发送剩余的 batch
    if events_open && !cancel_token.is_cancelled() && !batch.is_empty() {
        events_open = send_search_stream_event(
            &on_event,
            SearchStreamPayload::ResultBatch(std::mem::take(&mut batch)),
            &cancel_token,
        );
    }

    // 等待任务结束
    let _ = tokio::join!(agent_handle, session_handle);

    // 发送 Done
    let duration = start_time.elapsed();
    if events_open {
        let _ = send_search_stream_event(
            &on_event,
            SearchStreamPayload::Done {
                duration_ms: duration.as_secs_f64() * 1000.0,
            },
            &cancel_token,
        );
    }

    Ok(())
}

#[tauri::command]
pub async fn cancel_llm_chat_search(
    cancellation: State<'_, LlmChatSearchCancellation>,
) -> Result<(), String> {
    cancellation.cancel();
    log::info!("[LLM_CHAT_SEARCH] 搜索已取消");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{
        agent_manager_data_dir, agent_search_result_path, llm_chat_data_dir, parse_search_agent,
    };
    use std::path::Path;

    #[test]
    fn separates_agent_and_session_storage_roots() {
        let app_data_dir = Path::new("app-data");

        assert_eq!(
            agent_manager_data_dir(app_data_dir),
            app_data_dir.join("agent-manager")
        );
        assert_eq!(
            llm_chat_data_dir(app_data_dir),
            app_data_dir.join("llm-chat")
        );
        assert_eq!(
            agent_search_result_path("agent-1"),
            "agent-manager/agents/agent-1/agent.json"
        );
    }
    #[test]
    fn searches_accepted_agent_documents_and_honors_deletion() {
        let active = r#"{"schema":1,"document":{"id":"a","name":"accepted"},"revision":2}"#;
        assert_eq!(parse_search_agent(active, true).unwrap().name, "accepted");
        let deleted = r#"{"schema":1,"document":null,"revision":3}"#;
        assert!(parse_search_agent(deleted, true).is_none());
        assert!(parse_search_agent(r#"{"id":"a","name":"legacy"}"#, true).is_none());
        assert_eq!(
            parse_search_agent(r#"{"id":"a","name":"legacy"}"#, false)
                .unwrap()
                .name,
            "legacy"
        );
    }
    #[test]
    fn searches_accepted_session_rows_and_honors_tombstones() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("llm-chat");
        std::fs::create_dir_all(&root).unwrap();
        let database = root.join("session-repository.sqlite");
        let connection = rusqlite::Connection::open(&database).unwrap();
        connection.execute_batch("CREATE TABLE metadata(id TEXT PRIMARY KEY,value_json TEXT); CREATE TABLE sessions(id TEXT PRIMARY KEY,document_json TEXT); INSERT INTO metadata VALUES('migrationComplete','true'); INSERT INTO sessions VALUES('live','{\"name\":\"accepted\"}'); INSERT INTO sessions VALUES('deleted',NULL);").unwrap();
        let (filename, ids) = super::session_repository_ids(&root).unwrap().unwrap();
        assert_eq!(ids, vec!["live"]);
        assert_eq!(
            super::read_repository_session(&filename, "live").unwrap(),
            r#"{"name":"accepted"}"#
        );
        assert!(super::read_repository_session(&filename, "deleted").is_none());
        connection.execute("DELETE FROM metadata", []).unwrap();
        assert!(super::session_repository_ids(&root).unwrap().is_none());
    }
}
