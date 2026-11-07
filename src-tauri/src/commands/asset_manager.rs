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

use crate::utils::mime;
use base64::{engine::general_purpose, Engine as _};
use chrono::Utc;
use content_inspector::{inspect, ContentType};
use lofty::file::TaggedFileExt;
use lofty::probe::Probe;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use uuid::Uuid;

use super::document_converter;

// --- 资产目录内存状态管理 ---

/// 资产目录状态，在内存中维护所有资产索引
pub struct AssetCatalog {
    /// 资产 ID 到条目的映射
    pub entries: Arc<RwLock<HashMap<String, CatalogEntry>>>,
    /// 资产存储根目录
    pub base_dir: Arc<RwLock<Option<PathBuf>>>,
    /// 是否有未保存的更改
    pub is_dirty: Arc<RwLock<bool>>,
    save_lock: Arc<Mutex<()>>,
}

impl AssetCatalog {
    pub fn new() -> Self {
        Self {
            entries: Arc::new(RwLock::new(HashMap::new())),
            base_dir: Arc::new(RwLock::new(None)),
            is_dirty: Arc::new(RwLock::new(false)),
            save_lock: Arc::new(Mutex::new(())),
        }
    }

    /// 初始化目录，从磁盘加载数据
    pub fn initialize(&self, app: &AppHandle) -> Result<(), String> {
        let base_path_str = get_asset_base_path(app.clone())?;
        let base_dir = PathBuf::from(&base_path_str);

        // 设置 base_dir
        {
            let mut base_dir_lock = self.base_dir.write().map_err(|e| e.to_string())?;
            *base_dir_lock = Some(base_dir.clone());
        }

        let catalog_path = get_catalog_path(&base_dir)?;
        if !catalog_path.exists() {
            return Ok(());
        }

        use std::io::{BufRead, BufReader};
        let file =
            fs::File::open(&catalog_path).map_err(|e| format!("无法打开 Catalog 文件: {}", e))?;
        let reader = BufReader::new(file);

        let mut entries = HashMap::new();
        for line in reader.lines() {
            let line_content = line.map_err(|e| format!("读取 Catalog 文件行失败: {}", e))?;
            if line_content.trim().is_empty() {
                continue;
            }
            if let Ok(mut entry) = serde_json::from_str::<CatalogEntry>(&line_content) {
                entry.migrate_if_needed();
                entries.insert(entry.id.clone(), entry);
            }
        }

        {
            let mut entries_lock = self.entries.write().map_err(|e| e.to_string())?;
            *entries_lock = entries;
        }

        log::info!(
            "[AssetCatalog] 内存索引初始化完成，共加载 {} 条资产",
            self.get_count()
        );
        Ok(())
    }

    pub fn get_count(&self) -> usize {
        self.entries.read().map(|e| e.len()).unwrap_or(0)
    }

    /// 标记为脏并调度保存
    pub fn mark_dirty(&self, _app: &AppHandle) {
        {
            if let Ok(mut dirty) = self.is_dirty.write() {
                if *dirty {
                    return; // 已经标记为脏，等待调度
                }
                *dirty = true;
            }
        }

        // 调度异步保存 (Debounced)
        let entries_arc = self.entries.clone();
        let base_dir_arc = self.base_dir.clone();
        let dirty_arc = self.is_dirty.clone();
        let save_lock = self.save_lock.clone();

        tauri::async_runtime::spawn(async move {
            // 等待 2 秒防抖
            tokio::time::sleep(Duration::from_secs(2)).await;

            // 执行保存
            let result =
                Self::save_internal(entries_arc, base_dir_arc, dirty_arc, save_lock, false);
            if let Err(e) = result {
                log::error!("[AssetCatalog] 异步保存失败: {}", e);
            }
        });
    }

    /// Private background publications require the actual catalog write acknowledgement.
    pub(crate) async fn flush(&self) -> Result<(), String> {
        let entries = self.entries.clone();
        let base = self.base_dir.clone();
        let dirty = self.is_dirty.clone();
        let lock = self.save_lock.clone();
        tauri::async_runtime::spawn_blocking(move || {
            Self::save_internal(entries, base, dirty, lock, true)
        })
        .await
        .map_err(|error| error.to_string())?
    }

    fn save_internal(
        entries_arc: Arc<RwLock<HashMap<String, CatalogEntry>>>,
        base_dir_arc: Arc<RwLock<Option<PathBuf>>>,
        dirty_arc: Arc<RwLock<bool>>,
        save_lock: Arc<Mutex<()>>,
        force: bool,
    ) -> Result<(), String> {
        let _save = save_lock.lock().map_err(|error| error.to_string())?;
        // 重置脏标记
        {
            let mut dirty = dirty_arc.write().map_err(|e| e.to_string())?;
            if !*dirty && !force {
                return Ok(());
            }
            *dirty = false;
        }

        let base_dir = {
            let base_dir_lock = base_dir_arc.read().map_err(|e| e.to_string())?;
            base_dir_lock.clone().ok_or("未设置资产根目录")?
        };

        let catalog_path = get_catalog_path(&base_dir)?;
        let temp_catalog_path = catalog_path.with_extension("jsonl.tmp");

        use std::io::{BufWriter, Write};
        let file = fs::File::create(&temp_catalog_path)
            .map_err(|e| format!("无法创建临时 Catalog 文件: {}", e))?;
        let mut writer = BufWriter::new(file);

        let entries = entries_arc.read().map_err(|e| e.to_string())?;

        // 为了保持 jsonl 的稳定性，我们按创建时间排序后写回，或者直接遍历
        // 这里直接遍历，jsonl 本身不保证顺序
        for entry in entries.values() {
            let line = serde_json::to_string(entry)
                .map_err(|e| format!("序列化 Catalog 条目失败: {}", e))?;
            writeln!(writer, "{}", line)
                .map_err(|e| format!("写入临时 Catalog 文件失败: {}", e))?;
        }

        writer
            .flush()
            .map_err(|e| format!("刷新临时 Catalog 文件缓冲区失败: {}", e))?;
        writer
            .get_ref()
            .sync_all()
            .map_err(|e| format!("同步 Catalog 文件失败: {e}"))?;
        drop(writer); // 显式关闭文件以释放句柄

        fs::rename(&temp_catalog_path, &catalog_path)
            .map_err(|e| format!("重命名临时 Catalog 文件失败: {}", e))?;

        log::debug!("[AssetCatalog] 目录索引已同步到磁盘");
        Ok(())
    }
}

impl Default for AssetCatalog {
    fn default() -> Self {
        Self::new()
    }
}

// --- 新增的分页、排序和统计相关结构体 ---

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub enum AssetSortBy {
    Date,
    Name,
    Size,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SortOrder {
    Asc,
    Desc,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListAssetsPaginatedPayload {
    pub page: u32,
    pub page_size: u32,
    pub sort_by: AssetSortBy,
    pub sort_order: SortOrder,
    pub filter_type: Option<AssetType>,
    pub filter_origin: Option<AssetOriginType>,
    pub filter_source_module: Option<String>,
    pub search_query: Option<String>,
    #[serde(default)]
    pub show_duplicates_only: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PaginatedAssetsResponse {
    /// 当前页的资产列表
    pub items: Vec<Asset>,
    /// 符合筛选条件的总资产数
    pub total_items: u64,
    /// 总页数
    pub total_pages: u32,
    /// 是否有下一页
    pub has_more: bool,
    /// 当前页码
    pub page: u32,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AssetStats {
    pub total_assets: u64,
    pub total_size: u64,
    pub type_counts: HashMap<AssetType, u64>,
    pub source_module_counts: HashMap<String, u64>,
    pub origin_counts: HashMap<AssetOriginType, u64>,
}

/// 资产的来源类型
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
pub enum AssetOriginType {
    Local,
    Clipboard,
    Network,
    Generated,
}

/// 资产的通用类型
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
pub enum AssetType {
    Image,
    Audio,
    Video,
    Document,
    Other,
}

/// 资产来源信息
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetOrigin {
    #[serde(rename = "type")]
    pub origin_type: AssetOriginType,
    pub source: String,
    pub source_module: String,
}

/// 衍生数据信息 (例如：转录文本、OCR 结果、翻译等)
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DerivedDataInfo {
    /// 衍生数据文件的相对路径 (例如: "transcriptions/uuid.json")
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    /// 最后更新时间 (ISO 8601)
    pub updated_at: String,
    /// 提供者标识 (例如: "whisper-local", "azure-ocr")
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    /// 错误信息 (如果生成失败)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// 生成结果的部分失败或空内容提示
    #[serde(skip_serializing_if = "Option::is_none")]
    pub warning: Option<String>,
}

/// 资产元数据
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetMetadata {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub audio_waveform: Option<Vec<u8>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sha256: Option<String>,
    /// 入库前原始文件的 SHA-256。用于记录转换类资产（如 DOC -> DOCX）的源文件哈希，
    /// 让后续导入可以在转换前完成去重。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub original_sha256: Option<String>,
    /// 衍生数据映射表，key 为类型 (e.g., "transcription", "ocr")
    #[serde(skip_serializing_if = "Option::is_none")]
    pub derived: Option<HashMap<String, DerivedDataInfo>>,
}
/// 资产对象
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Asset {
    pub id: String,
    #[serde(rename = "type")]
    pub asset_type: AssetType,
    pub mime_type: String,
    pub name: String,
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thumbnail_path: Option<String>,
    pub size: u64,
    pub created_at: String,
    pub source_module: String, // Note: This might become redundant, but keep for now for backwards compat
    pub origins: Vec<AssetOrigin>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub metadata: Option<AssetMetadata>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetImportWarning {
    pub code: String,
    pub title: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetImportResult {
    pub asset: Asset,
    #[serde(default)]
    pub warnings: Vec<AssetImportWarning>,
}

/// 资产导入选项
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetImportOptions {
    #[serde(default = "default_true")]
    pub generate_thumbnail: bool,
    #[serde(default = "default_true")]
    pub enable_deduplication: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub origin: Option<AssetOrigin>,
    /// 指定一个子目录来存储资产，而不是按类型和日期
    #[serde(skip_serializing_if = "Option::is_none")]
    pub subfolder: Option<String>,
    /// 来源模块 ID
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_module: Option<String>,
}

fn default_true() -> bool {
    true
}

impl Default for AssetImportOptions {
    fn default() -> Self {
        Self {
            generate_thumbnail: true,
            enable_deduplication: true,
            origin: None,
            subfolder: None,
            source_module: None,
        }
    }
}

/// 检测文件是否为文本文件
///
/// 使用 content_inspector 库检测文件内容，支持：
/// - UTF-8 文本
/// - 其他常见文本编码
/// - 二进制文件识别
fn is_text_file(path: &Path) -> bool {
    use std::io::Read;

    // 只读取文件的前 8KB 用于检测（避免加载大文件到内存）
    match fs::File::open(path) {
        Ok(mut file) => {
            let mut buffer = vec![0; 8192];
            match file.read(&mut buffer) {
                Ok(n) => {
                    buffer.truncate(n);
                    matches!(
                        inspect(&buffer),
                        ContentType::UTF_8 | ContentType::UTF_8_BOM
                    )
                }
                Err(_) => false,
            }
        }
        Err(_) => false,
    }
}

/// 根据 MIME 类型判断资产类型
///
/// 如果 MIME 类型无法明确分类，会尝试检测文件内容来判断是否为文本文档
fn determine_asset_type(mime: &str, path: Option<&Path>) -> AssetType {
    if mime.starts_with("image/") {
        AssetType::Image
    } else if mime.starts_with("audio/") {
        AssetType::Audio
    } else if mime.starts_with("video/") {
        AssetType::Video
    } else if mime.starts_with("application/pdf")
        || mime.starts_with("application/msword")
        || mime == mime::WPS_MIME
        || mime == "application/rtf"
        || mime.starts_with("application/vnd.oasis.opendocument.text")
        || mime.starts_with("application/vnd.openxmlformats-officedocument")
        || mime.starts_with("text/")
    {
        AssetType::Document
    } else if mime == "application/octet-stream" {
        // 对于未知类型，尝试检测是否为文本文件
        if let Some(file_path) = path {
            if is_text_file(file_path) {
                return AssetType::Document;
            }
        }
        AssetType::Other
    } else {
        AssetType::Other
    }
}

/// 计算文件的 SHA-256 哈希值
fn calculate_file_hash(path: &Path) -> Result<String, String> {
    let bytes = fs::read(path).map_err(|e| format!("读取文件失败: {}", e))?;

    let mut hasher = Sha256::new();
    hasher.update(&bytes);
    let result = hasher.finalize();

    Ok(format!("{:x}", result))
}

fn build_import_origin(
    opts: &AssetImportOptions,
    default_type: AssetOriginType,
    default_source: String,
    default_module: &str,
) -> AssetOrigin {
    opts.origin.clone().unwrap_or_else(|| AssetOrigin {
        origin_type: default_type,
        source: default_source,
        source_module: opts
            .source_module
            .clone()
            .unwrap_or_else(|| default_module.to_string()),
    })
}

fn add_origin_to_existing_asset(
    app: &AppHandle,
    catalog: &AssetCatalog,
    base_dir: &Path,
    mut existing_asset: Asset,
    new_origin: AssetOrigin,
) -> Result<Asset, String> {
    if !existing_asset
        .origins
        .iter()
        .any(|o| o.source_module == new_origin.source_module)
    {
        existing_asset.origins.push(new_origin.clone());

        {
            let mut entries = catalog.entries.write().map_err(|e| e.to_string())?;
            if let Some(entry) = entries.get_mut(&existing_asset.id) {
                entry.origins.push(new_origin);
                existing_asset = convert_entry_to_asset(entry.clone(), base_dir);
            }
        }
        catalog.mark_dirty(app);
    }

    Ok(existing_asset)
}

/// 生成资产的存储路径
/// 格式:
/// - 如果提供了 subfolder: {subfolder}/{UUID}.{扩展名}
/// - 否则: {资产类型}/{年}-{月}/{UUID}.{扩展名}
fn generate_asset_path(
    asset_type: &AssetType,
    original_path: &Path,
    subfolder: Option<&String>,
) -> (String, String) {
    let uuid = Uuid::new_v4().to_string();
    let extension = original_path
        .extension()
        .map(|e| e.to_string_lossy().to_string())
        .unwrap_or_else(|| "bin".to_string());
    let filename = format!("{}.{}", uuid, extension);

    let relative_path = if let Some(folder) = subfolder {
        // 清理 folder 名称，防止路径遍历攻击
        let safe_folder = folder
            .chars()
            .filter(|c| c.is_alphanumeric() || *c == '-' || *c == '_')
            .collect::<String>();
        format!("{}/{}", safe_folder, filename)
    } else {
        let now = Utc::now();
        let year_month = now.format("%Y-%m").to_string();
        let type_dir = match asset_type {
            AssetType::Image => "images",
            AssetType::Audio => "audio",
            AssetType::Video => "videos",
            AssetType::Document => "documents",
            AssetType::Other => "other",
        };
        format!("{}/{}/{}", type_dir, year_month, filename)
    };

    (uuid, relative_path)
}

/// 尝试从配置文件读取自定义资产路径
///
/// 使用 `?` 运算符优雅地处理各种可能失败的步骤，任何一步失败都会返回 None
fn try_get_custom_path_from_config(config_path: &Path) -> Option<String> {
    // 文件不存在就直接返回 None
    if !config_path.exists() {
        return None;
    }

    // 读取配置文件内容，失败则返回 None
    let config_content = fs::read_to_string(config_path).ok()?;

    // 解析 JSON，失败则返回 None
    let config: serde_json::Value = serde_json::from_str(&config_content).ok()?;

    // 链式获取字段值
    let path_str = config
        .get("customAssetPath")? // 获取字段，不存在返回 None
        .as_str()? // 转为字符串，类型不对返回 None
        .to_string();

    // 过滤空字符串
    if path_str.is_empty() {
        None
    } else {
        Some(path_str)
    }
}

/// 获取资产存储根目录
#[tauri::command]
pub fn get_asset_base_path(app: AppHandle) -> Result<String, String> {
    let app_data_dir = crate::get_app_data_dir(app.config());

    let config_path = app_data_dir.join("app-settings").join("settings.json");

    // 尝试从配置文件读取自定义路径
    if let Some(custom_path_str) = try_get_custom_path_from_config(&config_path) {
        let custom_dir = PathBuf::from(&custom_path_str);

        // 如果目录不存在则创建
        if !custom_dir.exists() {
            fs::create_dir_all(&custom_dir)
                .map_err(|e| format!("无法创建自定义资产目录 '{}': {}", custom_path_str, e))?;
        }

        return Ok(custom_path_str);
    }

    // 使用默认路径
    let assets_dir = app_data_dir.join("assets");

    // 确保默认目录存在
    if !assets_dir.exists() {
        fs::create_dir_all(&assets_dir).map_err(|e| format!("无法创建默认资产目录: {}", e))?;
    }

    Ok(assets_dir.to_string_lossy().to_string())
}

/// 从文件路径导入资产
#[tauri::command]
pub async fn import_asset_from_path(
    app: AppHandle,
    catalog: tauri::State<'_, AssetCatalog>,
    original_path: String,
    options: Option<AssetImportOptions>,
) -> Result<AssetImportResult, String> {
    let opts = options.unwrap_or_default();
    let source_path = PathBuf::from(&original_path);

    if !source_path.exists() {
        return Err(format!("文件不存在: {}", original_path));
    }

    if !source_path.is_file() {
        return Err(format!("路径不是文件: {}", original_path));
    }

    let base_path = get_asset_base_path(app.clone())?;
    let base_dir = PathBuf::from(&base_path);

    let original_mime_type = mime::guess_mime_type(&source_path);
    let original_asset_type = determine_asset_type(&original_mime_type, Some(&source_path));

    // 先对原始文件计算哈希。对于需要转换的文档，这一步可以在启动转换器前命中去重。
    let pre_conversion_hash = if opts.enable_deduplication {
        emit_import_progress(
            &app,
            &original_path,
            "hashing",
            Some("计算原始文件哈希".to_string()),
            None,
        );
        let hash = calculate_file_hash(&source_path)?;
        let duplicate = {
            let entries = catalog.entries.read().map_err(|e| e.to_string())?;
            check_duplicate_in_current_month(&base_dir, &original_asset_type, &hash, &entries)?
        };

        if let Some(existing_asset) = duplicate {
            let new_origin = build_import_origin(
                &opts,
                AssetOriginType::Local,
                original_path.clone(),
                "unknown",
            );
            let existing_asset = add_origin_to_existing_asset(
                &app,
                &catalog,
                &base_dir,
                existing_asset,
                new_origin,
            )?;

            if let Err(e) = app.emit("asset-imported", &existing_asset) {
                log::error!("发出 asset-imported 事件失败 (重复资产): {}", e);
            }

            return Ok(AssetImportResult {
                asset: existing_asset,
                warnings: Vec::new(),
            });
        }

        Some(hash)
    } else {
        None
    };

    // 阶段: preparing — 准备导入源（可能触发文档格式转换）
    emit_import_progress(&app, &original_path, "preparing", None, None);
    let prepared_source =
        document_converter::prepare_import_source(&app, &source_path, &original_path, &base_dir)
            .await?;
    let import_warnings: Vec<AssetImportWarning> = prepared_source
        .warnings
        .iter()
        .map(|w| AssetImportWarning {
            code: w.code.clone(),
            title: w.title.clone(),
            message: w.message.clone(),
            source_path: w.source_path.clone(),
        })
        .collect();
    let source_path = prepared_source.path.as_path();

    // 如果发生了转换，通知前端新文件名
    let converted_name = if prepared_source.cleanup_dir.is_some() {
        source_path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
    } else {
        None
    };

    let metadata = source_path
        .metadata()
        .map_err(|e| format!("读取文件元数据失败: {}", e))?;
    let file_size = metadata.len();

    let mime_type = mime::guess_mime_type(source_path);
    let asset_type = determine_asset_type(&mime_type, Some(source_path));

    // 计算入库文件哈希（如果启用去重）并检查转换后的重复项。
    let file_hash = if opts.enable_deduplication {
        let hash = if prepared_source.cleanup_dir.is_some() {
            emit_import_progress(
                &app,
                &original_path,
                "hashing",
                Some("计算转换后文件哈希".to_string()),
                converted_name.clone(),
            );
            calculate_file_hash(source_path)?
        } else {
            pre_conversion_hash
                .clone()
                .ok_or_else(|| "原始文件哈希缺失".to_string())?
        };

        let duplicate = if prepared_source.cleanup_dir.is_some() {
            // 如果是转换后的文件，再用转换后哈希兜底检查一次旧数据或同内容转换结果。
            let entries = catalog.entries.read().map_err(|e| e.to_string())?;
            check_duplicate_in_current_month(&base_dir, &asset_type, &hash, &entries)?
        } else {
            None
        };

        if let Some(existing_asset) = duplicate {
            let new_origin = build_import_origin(
                &opts,
                AssetOriginType::Local,
                original_path.clone(),
                "unknown",
            );
            let existing_asset = add_origin_to_existing_asset(
                &app,
                &catalog,
                &base_dir,
                existing_asset,
                new_origin,
            )?;

            if let Err(e) = app.emit("asset-imported", &existing_asset) {
                log::error!("发出 asset-imported 事件失败 (重复资产): {}", e);
            }

            return Ok(AssetImportResult {
                asset: existing_asset,
                warnings: import_warnings,
            });
        }

        Some(hash)
    } else {
        None
    };

    // 阶段: copying — 复制文件到资产库
    emit_import_progress(
        &app,
        &original_path,
        "copying",
        None,
        converted_name.clone(),
    );

    let (uuid, relative_path) =
        generate_asset_path(&asset_type, source_path, opts.subfolder.as_ref());
    let target_path = base_dir.join(&relative_path);

    if let Some(parent) = target_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目标目录失败: {}", e))?;
    }

    fs::copy(source_path, &target_path).map_err(|e| format!("复制文件失败: {}", e))?;

    let original_name = source_path
        .file_name()
        .ok_or_else(|| "无法获取文件名".to_string())?
        .to_string_lossy()
        .to_string();

    let mut asset_metadata = AssetMetadata {
        width: None,
        height: None,
        duration: None,
        audio_waveform: None,
        sha256: file_hash.clone(),
        original_sha256: if prepared_source.cleanup_dir.is_some() {
            pre_conversion_hash.clone()
        } else {
            None
        },
        derived: None,
    };

    if matches!(asset_type, AssetType::Image) {
        if let Ok(img) = image::open(&target_path) {
            asset_metadata.width = Some(img.width());
            asset_metadata.height = Some(img.height());
        }
    }

    let thumbnail_path = if opts.generate_thumbnail
        && (matches!(asset_type, AssetType::Image) || matches!(asset_type, AssetType::Audio))
    {
        // 阶段: thumbnailing — 生成缩略图
        emit_import_progress(&app, &original_path, "thumbnailing", None, converted_name);
        generate_thumbnail(&target_path, &base_dir, &uuid, &asset_type)?
    } else {
        None
    };

    let source_module = opts
        .source_module
        .clone()
        .unwrap_or_else(|| "unknown".to_string());

    let origin = opts.origin.unwrap_or_else(|| AssetOrigin {
        origin_type: AssetOriginType::Local,
        source: original_path.clone(),
        source_module: source_module.clone(),
    });

    let asset = Asset {
        id: uuid.clone(),
        asset_type: asset_type.clone(),
        mime_type,
        name: original_name,
        path: relative_path.clone(),
        thumbnail_path,
        size: file_size,
        created_at: Utc::now().to_rfc3339(),
        source_module,
        origins: vec![origin],
        metadata: Some(asset_metadata),
    };

    // 更新月度索引
    if let Some(hash) = file_hash {
        let filename = target_path
            .file_name()
            .ok_or("无法获取文件名")?
            .to_string_lossy()
            .to_string();

        if let Err(e) = update_month_index(&base_dir, &asset_type, &hash, &filename) {
            log::error!("更新月度索引失败: {}", e);
        }
    }

    // 更新内存 Catalog
    let catalog_entry = convert_asset_to_catalog_entry(&asset);
    {
        let mut entries = catalog.entries.write().map_err(|e| e.to_string())?;
        entries.insert(catalog_entry.id.clone(), catalog_entry);
    }
    catalog.mark_dirty(&app);

    if let Err(e) = app.emit("asset-imported", &asset) {
        log::error!("发出 asset-imported 事件失败: {}", e);
    }

    Ok(AssetImportResult {
        asset,
        warnings: import_warnings,
    })
}

/// 从字节流导入资产
#[tauri::command]
pub async fn import_asset_from_bytes(
    app: AppHandle,
    catalog: tauri::State<'_, AssetCatalog>,
    bytes: Vec<u8>,
    original_name: String,
    options: Option<AssetImportOptions>,
) -> Result<Asset, String> {
    let opts = options.unwrap_or_default();

    let temp_path = PathBuf::from(&original_name);
    let mime_type = mime::guess_mime_type(&temp_path);
    let asset_type = determine_asset_type(&mime_type, None);

    let base_path = get_asset_base_path(app.clone())?;
    let base_dir = PathBuf::from(&base_path);

    // 计算文件哈希（如果启用去重）并检查是否重复
    let file_hash = if opts.enable_deduplication {
        let mut hasher = Sha256::new();
        hasher.update(&bytes);
        let hash = format!("{:x}", hasher.finalize());

        let duplicate = {
            let entries = catalog.entries.read().map_err(|e| e.to_string())?;
            check_duplicate_in_current_month(&base_dir, &asset_type, &hash, &entries)?
        };

        if let Some(mut existing_asset) = duplicate {
            let new_origin = opts.origin.unwrap_or_else(|| AssetOrigin {
                origin_type: AssetOriginType::Clipboard,
                source: "clipboard".to_string(),
                source_module: opts.source_module.unwrap_or_else(|| "unknown".to_string()),
            });

            if !existing_asset
                .origins
                .iter()
                .any(|o| o.source_module == new_origin.source_module)
            {
                existing_asset.origins.push(new_origin.clone());

                {
                    let mut entries = catalog.entries.write().map_err(|e| e.to_string())?;
                    if let Some(entry) = entries.get_mut(&existing_asset.id) {
                        entry.origins.push(new_origin);
                    }
                }
                catalog.mark_dirty(&app);
            }

            if let Err(e) = app.emit("asset-imported", &existing_asset) {
                log::error!("发出 asset-imported 事件失败 (重复资产): {}", e);
            }

            return Ok(existing_asset);
        }

        Some(hash)
    } else {
        None
    };

    let (uuid, relative_path) =
        generate_asset_path(&asset_type, &temp_path, opts.subfolder.as_ref());
    let target_path = base_dir.join(&relative_path);

    if let Some(parent) = target_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目标目录失败: {}", e))?;
    }

    fs::write(&target_path, &bytes).map_err(|e| format!("写入文件失败: {}", e))?;

    let file_size = bytes.len() as u64;

    let mut asset_metadata = AssetMetadata {
        width: None,
        height: None,
        duration: None,
        audio_waveform: None,
        sha256: file_hash.clone(),
        original_sha256: None,
        derived: None,
    };

    if matches!(asset_type, AssetType::Image) {
        if let Ok(img) = image::load_from_memory(&bytes) {
            asset_metadata.width = Some(img.width());
            asset_metadata.height = Some(img.height());
        }
    }

    let thumbnail_path = if opts.generate_thumbnail
        && (matches!(asset_type, AssetType::Image) || matches!(asset_type, AssetType::Audio))
    {
        generate_thumbnail(&target_path, &base_dir, &uuid, &asset_type)?
    } else {
        None
    };

    let source_module = opts
        .source_module
        .clone()
        .unwrap_or_else(|| "unknown".to_string());

    let origin = opts.origin.unwrap_or_else(|| AssetOrigin {
        origin_type: AssetOriginType::Clipboard,
        source: "clipboard".to_string(),
        source_module: source_module.clone(),
    });

    let asset = Asset {
        id: uuid.clone(),
        asset_type: asset_type.clone(),
        mime_type,
        name: original_name,
        path: relative_path.clone(),
        thumbnail_path,
        size: file_size,
        created_at: Utc::now().to_rfc3339(),
        source_module,
        origins: vec![origin],
        metadata: Some(asset_metadata),
    };

    if let Some(hash) = file_hash {
        let filename = target_path
            .file_name()
            .ok_or("无法获取文件名")?
            .to_string_lossy()
            .to_string();

        if let Err(e) = update_month_index(&base_dir, &asset_type, &hash, &filename) {
            log::error!("更新月度索引失败: {}", e);
        }
    }

    // 更新内存 Catalog
    let catalog_entry = convert_asset_to_catalog_entry(&asset);
    {
        let mut entries = catalog.entries.write().map_err(|e| e.to_string())?;
        entries.insert(catalog_entry.id.clone(), catalog_entry);
    }
    catalog.mark_dirty(&app);

    if let Err(e) = app.emit("asset-imported", &asset) {
        log::error!("发出 asset-imported 事件失败: {}", e);
    }

    Ok(asset)
}

/// 知识库备份导入使用的资产结果。`created` 用于在库提交失败时只清理本次新增资产。
pub(crate) struct BackupAssetImport {
    pub asset: Asset,
    pub created: bool,
}

fn resolve_backup_asset_mime_type(original_name: &str, original_mime_type: &str) -> String {
    if original_mime_type.trim().is_empty() {
        mime::guess_mime_type(Path::new(original_name))
    } else {
        original_mime_type.to_string()
    }
}

/// 按资产 ID 获取可打包的原始文件。路径在这里完成约束，调用方不接触 Catalog 内部结构。
pub(crate) fn get_asset_for_backup(
    app: &AppHandle,
    catalog: &AssetCatalog,
    asset_id: &str,
) -> Result<Option<(Asset, PathBuf)>, String> {
    let base_dir = PathBuf::from(get_asset_base_path(app.clone())?);
    let entry = {
        let entries = catalog.entries.read().map_err(|e| e.to_string())?;
        entries.get(asset_id).cloned()
    };
    let Some(entry) = entry else {
        return Ok(None);
    };

    let relative_path = Path::new(&entry.path);
    if relative_path.is_absolute()
        || relative_path
            .components()
            .any(|component| matches!(component, std::path::Component::ParentDir))
    {
        return Err(format!("资产路径不安全: {}", entry.path));
    }

    let file_path = base_dir.join(relative_path);
    if !file_path.is_file() {
        return Ok(None);
    }
    Ok(Some((convert_entry_to_asset(entry, &base_dir), file_path)))
}

/// 从知识库备份恢复原始资产。这里按整个 Catalog 的 SHA-256 去重，而不是仅检查当月索引。
pub(crate) fn import_backup_asset(
    app: &AppHandle,
    catalog: &AssetCatalog,
    bytes: &[u8],
    original_name: &str,
    original_mime_type: &str,
) -> Result<BackupAssetImport, String> {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let file_hash = format!("{:x}", hasher.finalize());
    let base_dir = PathBuf::from(get_asset_base_path(app.clone())?);
    let origin = AssetOrigin {
        origin_type: AssetOriginType::Local,
        source: "knowledge-library-backup".to_string(),
        source_module: "knowledge-base".to_string(),
    };

    let existing = {
        let entries = catalog.entries.read().map_err(|e| e.to_string())?;
        entries
            .values()
            .find(|entry| entry.sha256.as_deref() == Some(file_hash.as_str()))
            .cloned()
    };
    if let Some(existing) = existing {
        let asset = {
            let mut entries = catalog.entries.write().map_err(|e| e.to_string())?;
            let entry = entries
                .get_mut(&existing.id)
                .ok_or_else(|| "资产 Catalog 在导入期间发生变化".to_string())?;
            if !entry.origins.iter().any(|item| {
                item.source_module == origin.source_module && item.source == origin.source
            }) {
                entry.origins.push(origin);
            }
            convert_entry_to_asset(entry.clone(), &base_dir)
        };
        catalog.mark_dirty(app);
        return Ok(BackupAssetImport {
            asset,
            created: false,
        });
    }

    let source_path = PathBuf::from(original_name);
    let mime_type = resolve_backup_asset_mime_type(original_name, original_mime_type);
    let asset_type = determine_asset_type(&mime_type, None);
    let (uuid, relative_path) = generate_asset_path(&asset_type, &source_path, None);
    let target_path = base_dir.join(&relative_path);
    if let Some(parent) = target_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建资产目录失败: {}", e))?;
    }
    fs::write(&target_path, bytes).map_err(|e| format!("写入恢复资产失败: {}", e))?;

    let mut metadata = AssetMetadata {
        width: None,
        height: None,
        duration: None,
        audio_waveform: None,
        sha256: Some(file_hash.clone()),
        original_sha256: None,
        derived: None,
    };
    if matches!(asset_type, AssetType::Image) {
        if let Ok(image) = image::load_from_memory(bytes) {
            metadata.width = Some(image.width());
            metadata.height = Some(image.height());
        }
    }

    let asset = Asset {
        id: uuid.clone(),
        asset_type: asset_type.clone(),
        mime_type,
        name: original_name.to_string(),
        path: relative_path.clone(),
        thumbnail_path: None,
        size: bytes.len() as u64,
        created_at: Utc::now().to_rfc3339(),
        source_module: "knowledge-base".to_string(),
        origins: vec![origin],
        metadata: Some(metadata),
    };

    if let Some(file_name) = target_path.file_name().and_then(|name| name.to_str()) {
        if let Err(error) = update_month_index(&base_dir, &asset_type, &file_hash, file_name) {
            log::warn!("[KB_BACKUP] 更新资产月度索引失败: {}", error);
        }
    }
    {
        let mut entries = catalog.entries.write().map_err(|e| e.to_string())?;
        entries.insert(uuid, convert_asset_to_catalog_entry(&asset));
    }
    catalog.mark_dirty(app);
    let _ = app.emit("asset-imported", &asset);

    Ok(BackupAssetImport {
        asset,
        created: true,
    })
}

#[cfg(test)]
mod backup_asset_tests {
    use super::{determine_asset_type, resolve_backup_asset_mime_type, AssetType};
    use crate::utils::mime;
    use std::path::Path;

    #[test]
    fn open_document_text_imports_and_restores_as_document() {
        for (name, expected_mime) in [
            ("report.odt", "application/vnd.oasis.opendocument.text"),
            (
                "template.OTT",
                "application/vnd.oasis.opendocument.text-template",
            ),
            (
                "report.fodt",
                "application/vnd.oasis.opendocument.text-flat-xml",
            ),
        ] {
            assert_eq!(mime::guess_mime_type(Path::new(name)), expected_mime);
            let restored_mime = resolve_backup_asset_mime_type(name, "");
            assert_eq!(restored_mime, expected_mime);
            assert_eq!(
                determine_asset_type(&restored_mime, None),
                AssetType::Document
            );
        }
    }

    #[test]
    fn preserves_manifest_mime_type_for_extensionless_assets() {
        assert_eq!(
            resolve_backup_asset_mime_type("diagram", "image/png"),
            "image/png"
        );
    }

    #[test]
    fn falls_back_to_file_name_when_manifest_mime_type_is_empty() {
        assert_eq!(
            resolve_backup_asset_mime_type("notes.pdf", ""),
            "application/pdf"
        );
    }
}

/// 清理由失败的知识库导入新建的资产；已存在并复用的资产不会传入这里。
pub(crate) fn remove_backup_asset(
    app: &AppHandle,
    catalog: &AssetCatalog,
    asset_id: &str,
) -> Result<(), String> {
    let base_dir = PathBuf::from(get_asset_base_path(app.clone())?);
    let entry = {
        let mut entries = catalog.entries.write().map_err(|e| e.to_string())?;
        entries.remove(asset_id)
    };
    if let Some(entry) = entry {
        delete_asset_files(&base_dir, &entry.id, &entry.path)?;
        catalog.mark_dirty(app);
    }
    Ok(())
}

/// 月度哈希索引结构
/// 存储格式: { "sha256_hash": ["uuid1.ext", "uuid2.ext"] }
#[derive(Debug, Clone, Serialize, Deserialize)]
struct MonthHashIndex {
    #[serde(flatten)]
    entries: HashMap<String, Vec<String>>,
}

impl MonthHashIndex {
    fn new() -> Self {
        Self {
            entries: HashMap::new(),
        }
    }

    fn from_file(index_path: &Path) -> Result<Self, String> {
        if !index_path.exists() {
            return Ok(Self::new());
        }

        let content =
            fs::read_to_string(index_path).map_err(|e| format!("读取索引文件失败: {}", e))?;

        serde_json::from_str(&content).map_err(|e| format!("解析索引文件失败: {}", e))
    }

    fn save(&self, index_path: &Path) -> Result<(), String> {
        let content =
            serde_json::to_string_pretty(self).map_err(|e| format!("序列化索引失败: {}", e))?;

        if let Some(parent) = index_path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("创建索引目录失败: {}", e))?;
        }

        fs::write(index_path, content).map_err(|e| format!("写入索引文件失败: {}", e))
    }

    fn get(&self, hash: &str) -> Option<&Vec<String>> {
        self.entries.get(hash)
    }

    fn insert(&mut self, hash: String, filename: String) {
        let filenames = self.entries.entry(hash).or_default();
        if !filenames.iter().any(|existing| existing == &filename) {
            filenames.push(filename);
        }
    }
}

fn catalog_entry_matches_hash(entry: &CatalogEntry, file_hash: &str) -> bool {
    entry.sha256.as_deref() == Some(file_hash)
        || entry.original_sha256.as_deref() == Some(file_hash)
}

/// 检查当月目录中是否已存在相同哈希的文件（使用索引优化）
/// 返回已存在的 Asset 信息（如果找到）
/// `catalog_entries` 为内存中的 Catalog 条目映射，避免文件 IO
fn check_duplicate_in_current_month(
    base_dir: &Path,
    asset_type: &AssetType,
    file_hash: &str,
    catalog_entries: &HashMap<String, CatalogEntry>,
) -> Result<Option<Asset>, String> {
    let now = Utc::now();
    let year_month = now.format("%Y-%m").to_string();

    let type_dir = match asset_type {
        AssetType::Image => "images",
        AssetType::Audio => "audio",
        AssetType::Video => "videos",
        AssetType::Document => "documents",
        AssetType::Other => "other",
    };

    let month_dir = base_dir.join(type_dir).join(&year_month);

    if !month_dir.exists() {
        return Ok(None);
    }

    let index_path = month_dir.join(".index.json");
    let index = MonthHashIndex::from_file(&index_path)?;

    if let Some(filenames) = index.get(file_hash) {
        if let Some(filename) = filenames.first() {
            let file_path = month_dir.join(filename);

            if !file_path.exists() {
                return Ok(None);
            }

            let asset_id = file_path
                .file_stem()
                .and_then(|s| s.to_str())
                .ok_or("无法解析文件名")?;

            // 从内存 Catalog 中查找
            if let Some(entry) = catalog_entries.get(asset_id) {
                return Ok(Some(convert_entry_to_asset(entry.clone(), base_dir)));
            }

            log::warn!(
                "在内存 Catalog 中未找到资产 {}，使用文件系统信息重建",
                asset_id
            );
            return Ok(Some(build_asset_from_path(&file_path, base_dir)?));
        }
    }

    let relative_prefix = format!("{}/{}/", type_dir, year_month);
    if let Some(entry) = catalog_entries.values().find(|entry| {
        entry.asset_type == *asset_type
            && entry.path.starts_with(&relative_prefix)
            && catalog_entry_matches_hash(entry, file_hash)
    }) {
        return Ok(Some(convert_entry_to_asset(entry.clone(), base_dir)));
    }

    Ok(None)
}

/// 更新月度哈希索引
fn update_month_index(
    base_dir: &Path,
    asset_type: &AssetType,
    file_hash: &str,
    filename: &str,
) -> Result<(), String> {
    let now = Utc::now();
    let year_month = now.format("%Y-%m").to_string();

    let type_dir = match asset_type {
        AssetType::Image => "images",
        AssetType::Audio => "audio",
        AssetType::Video => "videos",
        AssetType::Document => "documents",
        AssetType::Other => "other",
    };

    let month_dir = base_dir.join(type_dir).join(&year_month);
    let index_path = month_dir.join(".index.json");

    // 读取现有索引
    let mut index = MonthHashIndex::from_file(&index_path)?;

    // 添加新条目
    index.insert(file_hash.to_string(), filename.to_string());

    // 保存索引
    index.save(&index_path)?;

    Ok(())
}

/// 生成缩略图
fn generate_thumbnail(
    source_path: &Path,
    base_dir: &Path,
    uuid: &str,
    asset_type: &AssetType,
) -> Result<Option<String>, String> {
    match asset_type {
        AssetType::Image => generate_image_thumbnail(source_path, base_dir, uuid),
        AssetType::Audio => generate_audio_thumbnail(source_path, base_dir, uuid),
        _ => Ok(None),
    }
}

/// 生成图片缩略图
fn generate_image_thumbnail(
    source_path: &Path,
    base_dir: &Path,
    uuid: &str,
) -> Result<Option<String>, String> {
    let img = match image::open(source_path) {
        Ok(img) => img,
        Err(_) => return Ok(None),
    };

    if img.width() <= 400 && img.height() <= 400 {
        return Ok(None);
    }

    // 使用 resize_to_fill 替代 thumbnail
    // 它会自动按比例缩放并从中间裁剪，确保输出正好是 400x400
    let thumbnail = img.resize_to_fill(400, 400, image::imageops::FilterType::Lanczos3);

    let thumbnail_relative = format!(".thumbnails/{}.jpg", uuid);
    let thumbnail_path = base_dir.join(&thumbnail_relative);

    if let Some(parent) = thumbnail_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建缩略图目录失败: {}", e))?;
    }

    // 将图像转换为 RGB8 格式以去除 Alpha 通道，因为 JPEG 不支持透明度
    thumbnail
        .to_rgb8()
        .save_with_format(&thumbnail_path, image::ImageFormat::Jpeg)
        .map_err(|e| format!("保存缩略图失败: {}", e))?;

    Ok(Some(thumbnail_relative))
}

/// 保存前端生成的缩略图
#[tauri::command]
pub async fn save_asset_thumbnail(
    app: AppHandle,
    catalog: tauri::State<'_, AssetCatalog>,
    asset_id: String,
    base64_data: String,
) -> Result<Asset, String> {
    let base_path = get_asset_base_path(app.clone())?;
    let base_dir = PathBuf::from(&base_path);

    let base64_str = if let Some(index) = base64_data.find(',') {
        &base64_data[index + 1..]
    } else {
        &base64_data
    };

    let image_data = general_purpose::STANDARD
        .decode(base64_str)
        .map_err(|e| format!("Base64 解码失败: {}", e))?;

    let thumbnail_relative = format!(".thumbnails/{}.jpg", asset_id);
    let thumbnail_path = base_dir.join(&thumbnail_relative);

    if let Some(parent) = thumbnail_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建缩略图目录失败: {}", e))?;
    }

    fs::write(&thumbnail_path, &image_data).map_err(|e| format!("写入缩略图文件失败: {}", e))?;

    // 从内存 Catalog 读取并返回（convert_entry_to_asset 会自动检测缩略图文件）
    let entries = catalog.entries.read().map_err(|e| e.to_string())?;
    let entry = entries
        .get(&asset_id)
        .ok_or_else(|| format!("找不到 ID 为 '{}' 的资产", asset_id))?;
    Ok(convert_entry_to_asset(entry.clone(), &base_dir))
}

/// 生成音频封面缩略图
fn generate_audio_thumbnail(
    source_path: &Path,
    base_dir: &Path,
    uuid: &str,
) -> Result<Option<String>, String> {
    // 使用 Probe 读取文件，这样更健壮
    let tagged_file = match Probe::open(source_path) {
        Ok(probe) => match probe.read() {
            Ok(tf) => tf,
            Err(_) => return Ok(None),
        },
        Err(_) => return Ok(None),
    };

    // 尝试获取标签
    let tag = match tagged_file.primary_tag() {
        Some(tag) => tag,
        None => match tagged_file.first_tag() {
            Some(tag) => tag,
            None => return Ok(None),
        },
    };

    // 获取图片列表
    let pictures = tag.pictures();
    if pictures.is_empty() {
        return Ok(None);
    }

    // 取第一张图片
    let picture = &pictures[0];
    let data = picture.data();

    // 加载图片数据
    let img = match image::load_from_memory(data) {
        Ok(img) => img,
        Err(_) => return Ok(None),
    };

    // 生成缩略图
    // 如果图片已经很小了，没必要生成缩略图
    if img.width() <= 400 && img.height() <= 400 {
        return Ok(None);
    }

    // 使用 resize_to_fill 确保音频封面也是规整的正方形且不模糊
    let thumbnail = img.resize_to_fill(400, 400, image::imageops::FilterType::Lanczos3);

    let thumbnail_relative = format!(".thumbnails/{}.jpg", uuid);
    let thumbnail_path = base_dir.join(&thumbnail_relative);

    if let Some(parent) = thumbnail_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建缩略图目录失败: {}", e))?;
    }

    // 保存
    thumbnail
        .to_rgb8()
        .save_with_format(&thumbnail_path, image::ImageFormat::Jpeg)
        .map_err(|e| format!("保存音频封面失败: {}", e))?;

    Ok(Some(thumbnail_relative))
}

/// 根据相对路径读取资产的二进制数据
/// 注意：该方法返回 Vec<u8>，在 Tauri IPC 传输中会被序列化为 JSON 数字数组，对于大文件非常低效。
#[tauri::command]
pub fn get_asset_binary(app: AppHandle, relative_path: String) -> Result<Vec<u8>, String> {
    let base_path = get_asset_base_path(app)?;
    let base_dir = PathBuf::from(&base_path);
    let file_path = base_dir.join(&relative_path);

    if !file_path.starts_with(&base_dir) {
        return Err("非法的文件路径".to_string());
    }

    if !file_path.exists() {
        return Err(format!("文件不存在: {}", relative_path));
    }

    fs::read(&file_path).map_err(|e| format!("读取文件失败: {}", e))
}

/// 根据相对路径读取资产并转换为 Base64 字符串
/// 该方法在 Rust 侧完成 Base64 转换，避免了前端处理大文件时的阻塞。
#[tauri::command]
pub fn get_asset_base64(app: AppHandle, relative_path: String) -> Result<String, String> {
    let base_path = get_asset_base_path(app)?;
    let base_dir = PathBuf::from(&base_path);
    let file_path = base_dir.join(&relative_path);

    if !file_path.starts_with(&base_dir) {
        return Err("非法的文件路径".to_string());
    }

    if !file_path.exists() {
        return Err(format!("文件不存在: {}", relative_path));
    }

    let bytes = fs::read(&file_path).map_err(|e| format!("读取文件失败: {}", e))?;
    Ok(general_purpose::STANDARD.encode(bytes))
}

/// 列出所有已导入的资产
#[tauri::command]
pub fn list_all_assets(app: AppHandle) -> Result<Vec<Asset>, String> {
    let base_path_str = get_asset_base_path(app)?;
    let base_dir = PathBuf::from(&base_path_str);
    let mut assets = Vec::new();

    let asset_types = ["images", "audio", "videos", "documents", "other"];

    for type_dir_str in &asset_types {
        let type_dir = base_dir.join(type_dir_str);
        if !type_dir.exists() || !type_dir.is_dir() {
            continue;
        }

        for year_month_entry in fs::read_dir(&type_dir)
            .map_err(|e| e.to_string())?
            .flatten()
        {
            let year_month_path = year_month_entry.path();
            if !year_month_path.is_dir() {
                continue;
            }

            for file_entry in fs::read_dir(&year_month_path)
                .map_err(|e| e.to_string())?
                .flatten()
            {
                let file_path = file_entry.path();
                if !file_path.is_file() {
                    continue;
                }

                // 跳过索引文件
                if file_path.file_name() == Some(".index.json".as_ref()) {
                    continue;
                }

                if let Ok(asset) = build_asset_from_path(&file_path, &base_dir) {
                    assets.push(asset);
                }
            }
        }
    }

    Ok(assets)
}

/// 从文件路径构建 Asset 对象
fn build_asset_from_path(file_path: &Path, base_dir: &Path) -> Result<Asset, String> {
    let metadata = file_path.metadata().map_err(|e| e.to_string())?;
    let relative_path = file_path
        .strip_prefix(base_dir)
        .map_err(|e| e.to_string())?;

    let mime_type = mime::guess_mime_type(file_path);
    let asset_type = determine_asset_type(&mime_type, Some(file_path));

    let uuid = file_path
        .file_stem()
        .and_then(|s| s.to_str())
        .ok_or("无法解析文件名")?
        .to_string();

    let file_hash = calculate_file_hash(file_path).ok();

    let asset_metadata = AssetMetadata {
        width: None,
        height: None,
        duration: None,
        audio_waveform: None,
        sha256: file_hash,
        original_sha256: None,
        derived: None,
    };

    Ok(Asset {
        id: uuid,
        asset_type,
        mime_type,
        name: file_path.file_name().unwrap().to_string_lossy().to_string(),
        path: relative_path.to_string_lossy().replace("\\", "/"),
        thumbnail_path: None, // TODO: 检查缩略图是否存在
        size: metadata.len(),
        created_at: metadata
            .created()
            .map(|t| chrono::DateTime::<Utc>::from(t).to_rfc3339())
            .unwrap_or_default(),
        source_module: "unknown".to_string(), // 从文件系统重建时无法确定来源模块
        origins: vec![],                      // 无法从文件系统确定来源
        metadata: Some(asset_metadata),
    })
}
/// 根据相对路径读取文本文件内容
///
/// 该函数会自动检测文件是否为文本文件，并尝试以 UTF-8 编码读取
#[tauri::command]
pub fn read_text_file(app: AppHandle, relative_path: String) -> Result<String, String> {
    let base_path = get_asset_base_path(app)?;
    let base_dir = PathBuf::from(&base_path);
    let file_path = base_dir.join(&relative_path);

    if !file_path.starts_with(&base_dir) {
        return Err("非法的文件路径".to_string());
    }

    if !file_path.exists() {
        return Err(format!("文件不存在: {}", relative_path));
    }

    // 检测是否为文本文件
    if !is_text_file(&file_path) {
        return Err("文件不是有效的文本文件".to_string());
    }

    fs::read_to_string(&file_path).map_err(|e| format!("读取文本文件失败: {}", e))
}

/// 资产导入进度事件 payload
///
/// 在导入过程的各个阶段发出，供前端实时展示当前步骤。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetImportProgress {
    /// 原始文件路径（前端用于匹配对应的 pending asset）
    pub original_path: String,
    /// 当前阶段标识
    pub phase: String,
    /// 可选的阶段详情（如转换器名称）
    pub detail: Option<String>,
    /// 转换后的文件名（如果发生了格式转换）
    pub converted_name: Option<String>,
}

/// 发出资产导入进度事件
pub fn emit_import_progress(
    app: &AppHandle,
    original_path: &str,
    phase: &str,
    detail: Option<String>,
    converted_name: Option<String>,
) {
    let progress = AssetImportProgress {
        original_path: original_path.to_string(),
        phase: phase.to_string(),
        detail,
        converted_name,
    };
    if let Err(e) = app.emit("asset-import-progress", &progress) {
        log::debug!("[AssetImport] 发出 asset-import-progress 事件失败: {}", e);
    }
}

/// 重建索引进度信息
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RebuildIndexProgress {
    pub current: usize,
    pub total: usize,
    pub current_type: String,
}

/// 为所有已存在的资产文件重建哈希索引
///
/// 该函数会扫描所有资产目录，计算每个文件的哈希值，并更新对应月份的索引文件
/// 同时通过事件系统向前端报告进度
#[tauri::command]
pub async fn rebuild_hash_index(app: AppHandle) -> Result<String, String> {
    let base_path = get_asset_base_path(app.clone())?;
    let base_dir = PathBuf::from(&base_path);

    let asset_type_dirs = ["images", "audio", "videos", "documents", "other"];

    // 第一步：统计总文件数
    let mut total_files = 0usize;
    for type_dir_str in &asset_type_dirs {
        let type_dir = base_dir.join(type_dir_str);
        if !type_dir.exists() || !type_dir.is_dir() {
            continue;
        }

        for year_month_entry in fs::read_dir(&type_dir)
            .map_err(|e| e.to_string())?
            .flatten()
        {
            let year_month_path = year_month_entry.path();
            if !year_month_path.is_dir() {
                continue;
            }

            for file_entry in fs::read_dir(&year_month_path)
                .map_err(|e| e.to_string())?
                .flatten()
            {
                let file_path = file_entry.path();
                if file_path.is_file() && file_path.file_name() != Some(".index.json".as_ref()) {
                    total_files += 1;
                }
            }
        }
    }

    // 第二步：处理文件并报告进度
    let mut current_processed = 0usize;
    let mut errors = Vec::new();

    for type_dir_str in &asset_type_dirs {
        let type_dir = base_dir.join(type_dir_str);
        if !type_dir.exists() || !type_dir.is_dir() {
            continue;
        }

        // 遍历年-月目录
        for year_month_entry in fs::read_dir(&type_dir)
            .map_err(|e| e.to_string())?
            .flatten()
        {
            let year_month_path = year_month_entry.path();
            if !year_month_path.is_dir() {
                continue;
            }

            // 为当前月份目录创建全新的索引
            let index_path = year_month_path.join(".index.json");
            let mut new_index = MonthHashIndex::new();

            // 遍历该月份目录下的所有文件
            for file_entry in fs::read_dir(&year_month_path)
                .map_err(|e| e.to_string())?
                .flatten()
            {
                let file_path = file_entry.path();

                // 跳过索引文件本身和非文件项
                if !file_path.is_file() || file_path.file_name() == Some(".index.json".as_ref()) {
                    continue;
                }

                current_processed += 1;

                // 发送进度事件
                let progress = RebuildIndexProgress {
                    current: current_processed,
                    total: total_files,
                    current_type: type_dir_str.to_string(),
                };
                let _ = app.emit("rebuild-index-progress", &progress);

                // 计算文件哈希
                match calculate_file_hash(&file_path) {
                    Ok(hash) => {
                        if let Some(filename) = file_path.file_name() {
                            let filename_str = filename.to_string_lossy().to_string();
                            new_index.insert(hash, filename_str);
                        }
                    }
                    Err(e) => {
                        errors.push(format!(
                            "计算文件 {} 的哈希失败: {}",
                            file_path.display(),
                            e
                        ));
                    }
                }
            }

            // 保存全新的索引
            if let Err(e) = new_index.save(&index_path) {
                errors.push(format!("保存索引文件 {} 失败: {}", index_path.display(), e));
            }
        }
    }

    // 构建结果消息
    let mut result = format!(
        "索引重建完成！共处理和索引了 {} 个文件。",
        current_processed
    );

    if !errors.is_empty() {
        result.push_str(&format!("\n\n遇到 {} 个错误：\n", errors.len()));
        for (i, error) in errors.iter().take(10).enumerate() {
            result.push_str(&format!("{}. {}\n", i + 1, error));
        }
        if errors.len() > 10 {
            result.push_str(&format!("... 以及其他 {} 个错误\n", errors.len() - 10));
        }
    }

    Ok(result)
}

/// 重复文件信息
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateFileInfo {
    /// 文件哈希值
    pub hash: String,
    /// 重复文件的相对路径列表
    pub files: Vec<String>,
    /// 文件总大小（单个文件大小）
    pub size: u64,
    /// 重复文件数量
    pub count: usize,
}

/// 重复文件检测结果
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateFilesResult {
    /// 重复文件组列表
    pub duplicates: Vec<DuplicateFileInfo>,
    /// 总共的重复文件组数
    pub total_groups: usize,
    /// 总共的重复文件数
    pub total_files: usize,
    /// 可节省的空间（字节）
    pub wasted_space: u64,
}

/// 删除资产文件（移动到回收站）
///
/// 该函数会：
/// 1. 将文件移动到系统回收站
/// 2. 删除缩略图（如果存在）
/// 3. 从哈希索引中移除该文件
/// 4. 从内存 Catalog 中移除
///
/// 注意：此函数也被其他命令内部调用，因此物理删除逻辑独立于 Catalog 操作。
/// 调用方负责在调用前从内存 Catalog 中移除条目。
fn delete_asset_files(base_dir: &Path, asset_id: &str, relative_path: &str) -> Result<(), String> {
    let file_path = base_dir.join(relative_path);

    if !file_path.starts_with(base_dir) {
        return Err("非法的文件路径".to_string());
    }

    if !file_path.exists() {
        return Err(format!("文件不存在: {}", relative_path));
    }

    // 1. 移动文件到回收站
    trash::delete(&file_path).map_err(|e| format!("删除文件失败: {}", e))?;

    // 2. 删除缩略图（如果存在）
    let thumbnail_path = base_dir.join(format!(".thumbnails/{}.jpg", asset_id));
    if thumbnail_path.exists() {
        let _ = trash::delete(&thumbnail_path);
    }

    // 3. 从月度哈希索引中移除该文件
    if let Some(parent_dir) = file_path.parent() {
        let index_path = parent_dir.join(".index.json");
        if index_path.exists() {
            if let Ok(mut index) = MonthHashIndex::from_file(&index_path) {
                if let Some(filename) = file_path.file_name() {
                    let filename_str = filename.to_string_lossy().to_string();
                    let mut entries_to_remove = Vec::new();
                    for (hash, filenames) in index.entries.iter_mut() {
                        filenames.retain(|f| f != &filename_str);
                        if filenames.is_empty() {
                            entries_to_remove.push(hash.clone());
                        }
                    }
                    for hash in entries_to_remove {
                        index.entries.remove(&hash);
                    }
                    let _ = index.save(&index_path);
                }
            }
        }
    }

    Ok(())
}

#[tauri::command]
pub async fn delete_asset(
    app: AppHandle,
    catalog: tauri::State<'_, AssetCatalog>,
    asset_id: String,
    relative_path: String,
) -> Result<(), String> {
    let base_path = get_asset_base_path(app.clone())?;
    let base_dir = PathBuf::from(&base_path);

    // 物理删除文件
    delete_asset_files(&base_dir, &asset_id, &relative_path)?;

    // 从内存 Catalog 中移除
    {
        let mut entries = catalog.entries.write().map_err(|e| e.to_string())?;
        entries.remove(&asset_id);
    }
    catalog.mark_dirty(&app);

    Ok(())
}

/// 查找所有重复的文件
///
/// 直接从索引文件读取哈希值，找出具有相同哈希值的文件组
#[tauri::command]
pub async fn find_duplicate_files(app: AppHandle) -> Result<DuplicateFilesResult, String> {
    let base_path = get_asset_base_path(app)?;
    let base_dir = PathBuf::from(&base_path);

    let asset_type_dirs = ["images", "audio", "videos", "documents", "other"];

    // 使用 HashMap 存储哈希值到文件路径列表的映射
    // HashMap<hash, Vec<(relative_path, type_dir, year_month, filename)>>
    let mut hash_map: HashMap<String, Vec<(String, String, String, String)>> = HashMap::new();

    for type_dir_str in &asset_type_dirs {
        let type_dir = base_dir.join(type_dir_str);
        if !type_dir.exists() || !type_dir.is_dir() {
            continue;
        }

        // 遍历年-月目录
        for year_month_entry in fs::read_dir(&type_dir)
            .map_err(|e| e.to_string())?
            .flatten()
        {
            let year_month_path = year_month_entry.path();
            if !year_month_path.is_dir() {
                continue;
            }

            let year_month = year_month_path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("")
                .to_string();

            // 读取该月份的索引文件
            let index_path = year_month_path.join(".index.json");
            if !index_path.exists() {
                continue;
            }

            let index = MonthHashIndex::from_file(&index_path)?;

            // 遍历索引中的每个条目
            for (hash, filenames) in index.entries.iter() {
                for filename in filenames {
                    let relative_path = format!("{}/{}/{}", type_dir_str, year_month, filename);

                    hash_map.entry(hash.clone()).or_default().push((
                        relative_path,
                        type_dir_str.to_string(),
                        year_month.clone(),
                        filename.clone(),
                    ));
                }
            }
        }
    }

    // 筛选出重复的文件组（哈希值对应的文件数 > 1）
    let mut duplicates = Vec::new();
    let mut total_files = 0;
    let mut wasted_space = 0u64;

    for (hash, files_info) in hash_map.iter() {
        if files_info.len() > 1 {
            // 获取第一个文件的大小作为参考
            let first_file = &files_info[0];
            let first_file_path = base_dir
                .join(&first_file.1)
                .join(&first_file.2)
                .join(&first_file.3);

            let file_size = first_file_path.metadata().map(|m| m.len()).unwrap_or(0);

            let count = files_info.len();

            // 计算浪费的空间（重复文件数 - 1）* 文件大小
            wasted_space += file_size * (count as u64 - 1);
            total_files += count;

            duplicates.push(DuplicateFileInfo {
                hash: hash.clone(),
                files: files_info
                    .iter()
                    .map(|(path, _, _, _)| path.clone())
                    .collect(),
                size: file_size,
                count,
            });
        }
    }

    // 按重复文件数量降序排序
    duplicates.sort_by_key(|entry| std::cmp::Reverse(entry.count));

    Ok(DuplicateFilesResult {
        total_groups: duplicates.len(),
        total_files,
        wasted_space,
        duplicates,
    })
}

// --- 新增的懒加载相关命令 ---

/// Catalog 索引中的单个条目结构
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CatalogEntry {
    id: String,
    path: String,
    name: String,
    size: u64,
    mime_type: String,
    asset_type: AssetType,
    created_at: String,
    #[serde(default = "default_origins")]
    origins: Vec<AssetOrigin>,
    sha256: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    original_sha256: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    derived: Option<HashMap<String, DerivedDataInfo>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    audio_waveform: Option<Vec<u8>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    width: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    height: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    duration: Option<f64>,

    // 旧版本字段，仅用于向后兼容
    #[serde(skip_serializing)]
    source_module: Option<String>,
    #[serde(skip_serializing)]
    origin_type: Option<AssetOriginType>,
}

/// 为旧数据提供默认的空 origins 数组
fn default_origins() -> Vec<AssetOrigin> {
    Vec::new()
}

impl CatalogEntry {
    /// 迁移旧格式数据到新格式
    /// 如果 origins 为空但存在旧字段，则从旧字段构建 origins
    fn migrate_if_needed(&mut self) {
        if self.origins.is_empty() {
            // 如果有旧的 source_module 和 origin_type，创建一个 origin
            if let (Some(module), Some(origin_type)) = (&self.source_module, &self.origin_type) {
                self.origins.push(AssetOrigin {
                    origin_type: origin_type.clone(),
                    source: String::new(), // 旧数据没有记录具体 source
                    source_module: module.clone(),
                });
            } else if let Some(module) = &self.source_module {
                // 如果只有 source_module，使用 Local 作为默认类型
                self.origins.push(AssetOrigin {
                    origin_type: AssetOriginType::Local,
                    source: String::new(),
                    source_module: module.clone(),
                });
            }
        }
    }
}

/// 获取 Catalog 索引文件的路径
fn get_catalog_path(base_dir: &Path) -> Result<PathBuf, String> {
    let catalog_dir = base_dir.join(".catalog");
    if !catalog_dir.exists() {
        fs::create_dir_all(&catalog_dir).map_err(|e| format!("无法创建 Catalog 目录: {}", e))?;
    }
    Ok(catalog_dir.join("assets.jsonl"))
}

/// 将 Asset 转换为 CatalogEntry
fn convert_asset_to_catalog_entry(asset: &Asset) -> CatalogEntry {
    CatalogEntry {
        id: asset.id.clone(),
        path: asset.path.clone(),
        name: asset.name.clone(),
        size: asset.size,
        mime_type: asset.mime_type.clone(),
        asset_type: asset.asset_type.clone(),
        created_at: asset.created_at.clone(),
        origins: asset.origins.clone(),
        sha256: asset.metadata.as_ref().and_then(|m| m.sha256.clone()),
        original_sha256: asset
            .metadata
            .as_ref()
            .and_then(|m| m.original_sha256.clone()),
        derived: asset.metadata.as_ref().and_then(|m| m.derived.clone()),
        audio_waveform: asset
            .metadata
            .as_ref()
            .and_then(|m| m.audio_waveform.clone()),
        width: asset.metadata.as_ref().and_then(|m| m.width),
        height: asset.metadata.as_ref().and_then(|m| m.height),
        duration: asset.metadata.as_ref().and_then(|m| m.duration),
        // 旧字段设为 None，仅用于反序列化兼容
        source_module: None,
        origin_type: None,
    }
}

/// 将 CatalogEntry 转换为 Asset
fn convert_entry_to_asset(entry: CatalogEntry, base_dir: &Path) -> Asset {
    let thumbnail_relative = format!(".thumbnails/{}.jpg", entry.id);
    let thumbnail_path = base_dir.join(&thumbnail_relative);

    let source_module = entry
        .origins
        .first()
        .map(|o| o.source_module.clone())
        .unwrap_or_else(|| "unknown".to_string());

    Asset {
        id: entry.id,
        asset_type: entry.asset_type,
        mime_type: entry.mime_type,
        name: entry.name,
        path: entry.path,
        thumbnail_path: if thumbnail_path.exists() {
            Some(thumbnail_relative)
        } else {
            None
        },
        size: entry.size,
        created_at: entry.created_at,
        source_module, // For backward compatibility, use the first one
        origins: entry.origins,
        metadata: Some(AssetMetadata {
            width: entry.width,
            height: entry.height,
            duration: entry.duration,
            audio_waveform: entry.audio_waveform.clone(),
            sha256: entry.sha256,
            original_sha256: entry.original_sha256,
            derived: entry.derived,
        }),
    }
}

#[tauri::command]
pub async fn list_assets_paginated(
    app: AppHandle,
    catalog: tauri::State<'_, AssetCatalog>,
    payload: ListAssetsPaginatedPayload,
) -> Result<PaginatedAssetsResponse, String> {
    let base_path = get_asset_base_path(app)?;
    let base_dir = PathBuf::from(&base_path);

    let entries_lock = catalog.entries.read().map_err(|e| e.to_string())?;
    let all_entries: Vec<&CatalogEntry> = entries_lock.values().collect();

    // --- 筛选 ---
    let duplicate_hashes: HashSet<String> = if payload.show_duplicates_only {
        let mut hash_counts = HashMap::new();
        for entry in &all_entries {
            if let Some(hash) = &entry.sha256 {
                if !hash.is_empty() {
                    *hash_counts.entry(hash.clone()).or_insert(0) += 1;
                }
            }
        }
        hash_counts
            .into_iter()
            .filter(|(_, count)| *count > 1)
            .map(|(hash, _)| hash)
            .collect()
    } else {
        HashSet::new()
    };

    let filtered_entries: Vec<&CatalogEntry> = all_entries
        .into_iter()
        .filter(|entry| {
            let type_match = payload
                .filter_type
                .as_ref()
                .is_none_or(|t| entry.asset_type == *t);

            let origin_match = payload.filter_origin.as_ref().is_none_or(|filter_origin| {
                entry
                    .origins
                    .iter()
                    .any(|o| &o.origin_type == filter_origin)
            });

            let source_module_match =
                payload
                    .filter_source_module
                    .as_ref()
                    .is_none_or(|filter_module| {
                        entry
                            .origins
                            .iter()
                            .any(|o| &o.source_module == filter_module)
                    });

            let search_match = match &payload.search_query {
                Some(query) if !query.is_empty() => {
                    entry.name.to_lowercase().contains(&query.to_lowercase())
                }
                _ => true,
            };

            let duplicates_match = if payload.show_duplicates_only {
                entry
                    .sha256
                    .as_ref()
                    .is_some_and(|hash| !hash.is_empty() && duplicate_hashes.contains(hash))
            } else {
                true
            };

            type_match && origin_match && source_module_match && search_match && duplicates_match
        })
        .collect();

    // --- 排序 ---
    let mut sorted_entries = filtered_entries;
    sorted_entries.sort_by(|a, b| {
        let ordering = match payload.sort_by {
            AssetSortBy::Date => b.created_at.cmp(&a.created_at),
            AssetSortBy::Name => a.name.cmp(&b.name),
            AssetSortBy::Size => b.size.cmp(&a.size),
        };

        if matches!(payload.sort_order, SortOrder::Asc) {
            ordering.reverse()
        } else {
            ordering
        }
    });

    // --- 分页 ---
    let total_items = sorted_entries.len() as u64;
    let page_size = payload.page_size as u64;
    let total_pages = if total_items == 0 {
        0
    } else {
        total_items.div_ceil(page_size)
    } as u32;

    let page_index = payload.page.saturating_sub(1) as u64;
    let start = page_index * page_size;
    let end = (start + page_size).min(total_items);

    let items_for_page = if start < total_items {
        sorted_entries[start as usize..end as usize]
            .iter()
            .map(|entry| convert_entry_to_asset((*entry).clone(), &base_dir))
            .collect()
    } else {
        vec![]
    };

    Ok(PaginatedAssetsResponse {
        items: items_for_page,
        total_items,
        total_pages,
        has_more: payload.page < total_pages,
        page: payload.page,
    })
}

#[tauri::command]
pub async fn get_asset_stats(
    catalog: tauri::State<'_, AssetCatalog>,
) -> Result<AssetStats, String> {
    let entries = catalog.entries.read().map_err(|e| e.to_string())?;
    let mut stats = AssetStats::default();

    for entry in entries.values() {
        stats.total_assets += 1;
        stats.total_size += entry.size;
        *stats
            .type_counts
            .entry(entry.asset_type.clone())
            .or_insert(0) += 1;
        for origin in &entry.origins {
            *stats
                .source_module_counts
                .entry(origin.source_module.clone())
                .or_insert(0) += 1;
            *stats
                .origin_counts
                .entry(origin.origin_type.clone())
                .or_insert(0) += 1;
        }
    }

    Ok(stats)
}

#[tauri::command]
pub async fn rebuild_catalog_index(
    app: AppHandle,
    catalog: tauri::State<'_, AssetCatalog>,
) -> Result<String, String> {
    use std::io::{BufWriter, Write};

    let base_path = get_asset_base_path(app.clone())?;
    let base_dir = PathBuf::from(&base_path);
    let catalog_path = get_catalog_path(&base_dir)?;

    // 第一步：从内存中获取现有元数据以保留 origins 等信息
    let existing_metadata: HashMap<String, CatalogEntry> = {
        let entries = catalog.entries.read().map_err(|e| e.to_string())?;
        entries.clone()
    };

    let asset_type_dirs = ["images", "audio", "videos", "documents", "other"];
    let mut all_file_paths: Vec<(PathBuf, String)> = Vec::new();

    // 第二步：收集所有文件路径并统计总数
    for type_dir_str in &asset_type_dirs {
        let type_dir = base_dir.join(type_dir_str);
        if !type_dir.exists() || !type_dir.is_dir() {
            continue;
        }

        if let Ok(year_month_entries) = fs::read_dir(&type_dir) {
            for year_month_entry in year_month_entries.flatten() {
                let year_month_path = year_month_entry.path();
                if !year_month_path.is_dir() {
                    continue;
                }

                if let Ok(file_entries) = fs::read_dir(&year_month_path) {
                    for file_entry in file_entries.flatten() {
                        let file_path = file_entry.path();
                        if file_path.is_file()
                            && file_path.file_name() != Some(".index.json".as_ref())
                        {
                            all_file_paths.push((file_path, type_dir_str.to_string()));
                        }
                    }
                }
            }
        }
    }

    let total_files = all_file_paths.len();

    // 第三步：处理文件并构建新的内存索引，同时写入磁盘和报告进度
    let file =
        fs::File::create(&catalog_path).map_err(|e| format!("无法创建 Catalog 文件: {}", e))?;
    let mut writer = BufWriter::new(file);
    let mut new_entries: HashMap<String, CatalogEntry> = HashMap::new();

    for (current_processed, (file_path, asset_type_str)) in all_file_paths.iter().enumerate() {
        let current_processed = current_processed + 1;

        if let Ok(mut asset) = build_asset_from_path(file_path, &base_dir) {
            // 尝试从旧数据中恢复元数据
            if let Some(old_entry) = existing_metadata.get(&asset.id) {
                asset.origins = old_entry.origins.clone();
                if let Some(first_origin) = asset.origins.first() {
                    asset.source_module = first_origin.source_module.clone();
                }
                if let Some(metadata) = asset.metadata.as_mut() {
                    metadata.width = old_entry.width;
                    metadata.height = old_entry.height;
                    metadata.duration = old_entry.duration;
                    metadata.audio_waveform = old_entry.audio_waveform.clone();
                    metadata.original_sha256 = old_entry.original_sha256.clone();
                    metadata.derived = old_entry.derived.clone();
                }
            }

            let entry = convert_asset_to_catalog_entry(&asset);
            let line = serde_json::to_string(&entry)
                .map_err(|e| format!("序列化 Catalog 条目失败: {}", e))?;
            if let Err(e) = writeln!(writer, "{}", line) {
                log::error!("写入 Catalog 文件失败 for {}: {}", file_path.display(), e);
            }
            new_entries.insert(entry.id.clone(), entry);
        }

        // 发送进度事件
        let progress = RebuildIndexProgress {
            current: current_processed,
            total: total_files,
            current_type: asset_type_str.clone(),
        };
        app.emit("rebuild-catalog-progress", &progress)
            .unwrap_or_else(|e| {
                log::error!("Failed to emit rebuild-catalog-progress event: {}", e)
            });
    }

    writer
        .flush()
        .map_err(|e| format!("刷新 Catalog 文件缓冲区失败: {}", e))?;

    // 第四步：将重建结果同步到内存（替换整个内存索引）
    {
        let mut entries = catalog.entries.write().map_err(|e| e.to_string())?;
        *entries = new_entries;
    }
    // 磁盘已经直接写入，无需 mark_dirty

    log::info!(
        "[AssetCatalog] 目录索引重建完成，内存已同步，共 {} 条资产",
        total_files
    );
    Ok(format!("目录索引重建完成，共处理 {} 个资产。", total_files))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoveSourceResult {
    deleted: bool,
    asset: Option<Asset>,
}

/// 从资产中移除一个来源。如果这是最后一个来源，资产将被物理删除。
#[tauri::command]
pub async fn remove_asset_source(
    app: AppHandle,
    catalog: tauri::State<'_, AssetCatalog>,
    asset_id: String,
    source_module: String,
) -> Result<RemoveSourceResult, String> {
    let base_path = get_asset_base_path(app.clone())?;
    let base_dir = PathBuf::from(&base_path);

    let mut asset_to_delete: Option<(String, String)> = None;
    let result: RemoveSourceResult;

    {
        let mut entries = catalog.entries.write().map_err(|e| e.to_string())?;
        let entry = entries
            .get_mut(&asset_id)
            .ok_or_else(|| format!("找不到 ID 为 '{}' 的资产", asset_id))?;

        entry.origins.retain(|o| o.source_module != source_module);

        if entry.origins.is_empty() {
            asset_to_delete = Some((entry.id.clone(), entry.path.clone()));
            entries.remove(&asset_id);
            result = RemoveSourceResult {
                deleted: true,
                asset: None,
            };
        } else {
            let updated = convert_entry_to_asset(entry.clone(), &base_dir);
            result = RemoveSourceResult {
                deleted: false,
                asset: Some(updated),
            };
        }
    }
    catalog.mark_dirty(&app);

    if let Some((id, path)) = asset_to_delete {
        if let Err(e) = delete_asset_files(&base_dir, &id, &path) {
            log::error!("在移除来源期间删除资产文件失败: {}", e);
        }
    }

    Ok(result)
}

/// 为现有资产添加一个新来源
#[tauri::command]
pub async fn add_asset_source(
    app: AppHandle,
    catalog: tauri::State<'_, AssetCatalog>,
    asset_id: String,
    origin: AssetOrigin,
) -> Result<Asset, String> {
    let base_path = get_asset_base_path(app.clone())?;
    let base_dir = PathBuf::from(&base_path);

    let mut entries = catalog.entries.write().map_err(|e| e.to_string())?;
    let entry = entries
        .get_mut(&asset_id)
        .ok_or_else(|| format!("找不到 ID 为 '{}' 的资产", asset_id))?;

    if !entry
        .origins
        .iter()
        .any(|o| o.source_module == origin.source_module)
    {
        entry.origins.push(origin);
    }

    let updated = convert_entry_to_asset(entry.clone(), &base_dir);
    drop(entries);
    catalog.mark_dirty(&app);

    Ok(updated)
}

/// 完全删除资产（移除所有来源并删除文件）
#[tauri::command]
pub async fn remove_asset_completely(
    app: AppHandle,
    catalog: tauri::State<'_, AssetCatalog>,
    asset_id: String,
) -> Result<(), String> {
    let base_path = get_asset_base_path(app.clone())?;
    let base_dir = PathBuf::from(&base_path);

    let asset_path = {
        let mut entries = catalog.entries.write().map_err(|e| e.to_string())?;
        let entry = entries
            .remove(&asset_id)
            .ok_or_else(|| format!("找不到 ID 为 '{}' 的资产", asset_id))?;
        entry.path
    };
    catalog.mark_dirty(&app);

    delete_asset_files(&base_dir, &asset_id, &asset_path)?;

    Ok(())
}

/// 批量完全删除资产（移除所有来源并删除文件）
#[tauri::command]
pub async fn remove_assets_completely(
    app: AppHandle,
    catalog: tauri::State<'_, AssetCatalog>,
    asset_ids: Vec<String>,
) -> Result<Vec<String>, String> {
    let base_path = get_asset_base_path(app.clone())?;
    let base_dir = PathBuf::from(&base_path);

    let asset_ids_set: HashSet<String> = asset_ids.into_iter().collect();
    let mut assets_to_delete: Vec<(String, String)> = Vec::new();

    {
        let mut entries = catalog.entries.write().map_err(|e| e.to_string())?;
        for id in &asset_ids_set {
            if let Some(entry) = entries.remove(id) {
                assets_to_delete.push((entry.id.clone(), entry.path.clone()));
            }
        }
    }
    catalog.mark_dirty(&app);

    let mut failed_ids = Vec::new();
    for (id, path) in assets_to_delete {
        if let Err(e) = delete_asset_files(&base_dir, &id, &path) {
            log::error!("删除资产 {} 失败: {}", id, e);
            failed_ids.push(id);
        }
    }

    Ok(failed_ids)
}

/// 根据哈希值在当月索引中查找资产
///
/// 仅在当前月份的目录中查找，以支持按月滚动的清理策略。
/// 如果提供了 source_to_add，且找到了资产，会将该来源添加到资产中。
#[tauri::command]
pub async fn find_asset_by_hash(
    app: AppHandle,
    catalog: tauri::State<'_, AssetCatalog>,
    hash: String,
    source_to_add: Option<AssetOrigin>,
) -> Result<Option<Asset>, String> {
    let base_path = get_asset_base_path(app.clone())?;
    let base_dir = PathBuf::from(&base_path);

    let asset_types = [
        AssetType::Image,
        AssetType::Audio,
        AssetType::Video,
        AssetType::Document,
        AssetType::Other,
    ];

    for asset_type in &asset_types {
        let found = {
            let entries = catalog.entries.read().map_err(|e| e.to_string())?;
            check_duplicate_in_current_month(&base_dir, asset_type, &hash, &entries)?
        };

        if let Some(asset) = found {
            if let Some(origin) = source_to_add {
                let mut entries = catalog.entries.write().map_err(|e| e.to_string())?;
                if let Some(entry) = entries.get_mut(&asset.id) {
                    if !entry
                        .origins
                        .iter()
                        .any(|o| o.source_module == origin.source_module)
                    {
                        entry.origins.push(origin);
                    }
                    let updated = convert_entry_to_asset(entry.clone(), &base_dir);
                    drop(entries);
                    catalog.mark_dirty(&app);
                    return Ok(Some(updated));
                }
            }
            return Ok(Some(asset));
        }
    }

    Ok(None)
}

/// 更新资产的衍生数据信息
#[tauri::command]
pub async fn update_asset_derived_data(
    app: AppHandle,
    catalog: tauri::State<'_, AssetCatalog>,
    asset_id: String,
    key: String,
    data: DerivedDataInfo,
) -> Result<Asset, String> {
    let base_path = get_asset_base_path(app.clone())?;
    let base_dir = PathBuf::from(&base_path);

    let mut entries = catalog.entries.write().map_err(|e| e.to_string())?;
    let entry = entries
        .get_mut(&asset_id)
        .ok_or_else(|| format!("找不到 ID 为 '{}' 的资产", asset_id))?;

    // Delayed outcome replay must preserve a newer explicit transcription.
    if key == "transcription" {
        let current = entry.derived.as_ref().and_then(|map| map.get(&key));
        if current.is_some_and(|current| {
            chrono::DateTime::parse_from_rfc3339(&current.updated_at)
                .ok()
                .zip(chrono::DateTime::parse_from_rfc3339(&data.updated_at).ok())
                .is_some_and(|(existing, incoming)| existing > incoming)
        }) {
            return Ok(convert_entry_to_asset(entry.clone(), &base_dir));
        }
    }
    if entry.derived.is_none() {
        entry.derived = Some(HashMap::new());
    }
    if let Some(derived_map) = &mut entry.derived {
        derived_map.insert(key, data);
    }

    let updated = convert_entry_to_asset(entry.clone(), &base_dir);
    drop(entries);
    catalog.mark_dirty(&app);

    // 广播资产更新事件，让所有模块（如 LLM Chat）同步状态
    if let Err(e) = app.emit("asset-updated", &updated) {
        log::error!("发出 asset-updated 事件失败: {}", e);
    }

    Ok(updated)
}

/// 删除资产的特定衍生数据信息并物理删除对应的衍生数据文件
#[tauri::command]
pub async fn remove_asset_derived_data(
    app: AppHandle,
    catalog: tauri::State<'_, AssetCatalog>,
    asset_id: String,
    key: String,
) -> Result<Asset, String> {
    let base_path = get_asset_base_path(app.clone())?;
    let base_dir = PathBuf::from(&base_path);

    let mut file_to_delete: Option<String> = None;

    let mut entries = catalog.entries.write().map_err(|e| e.to_string())?;
    let entry = entries
        .get_mut(&asset_id)
        .ok_or_else(|| format!("找不到 ID 为 '{}' 的资产", asset_id))?;

    if let Some(derived_map) = &mut entry.derived {
        if let Some(info) = derived_map.remove(&key) {
            file_to_delete = info.path;
        }
        if derived_map.is_empty() {
            entry.derived = None;
        }
    }

    let updated = convert_entry_to_asset(entry.clone(), &base_dir);
    drop(entries);
    catalog.mark_dirty(&app);

    // 物理删除衍生数据文件
    if let Some(rel_path) = file_to_delete {
        let file_path = base_dir.join(&rel_path);
        if file_path.starts_with(&base_dir) && file_path.exists() {
            if let Err(e) = fs::remove_file(&file_path) {
                log::error!("删除衍生数据文件失败: {}", e);
            }
        }
    }

    // 广播资产更新事件，让所有模块（如 LLM Chat）同步状态
    if let Err(e) = app.emit("asset-updated", &updated) {
        log::error!("发出 asset-updated 事件失败: {}", e);
    }

    Ok(updated)
}

/// 根据 ID 获取单个资产
#[tauri::command]
pub async fn get_asset_by_id(
    app: AppHandle,
    catalog: tauri::State<'_, AssetCatalog>,
    asset_id: String,
) -> Result<Option<Asset>, String> {
    let base_path = get_asset_base_path(app)?;
    let base_dir = PathBuf::from(&base_path);

    let entries = catalog.entries.read().map_err(|e| e.to_string())?;
    match entries.get(&asset_id) {
        Some(entry) => Ok(Some(convert_entry_to_asset(entry.clone(), &base_dir))),
        None => Ok(None),
    }
}

/// 更新音频资产的波形采样数据
#[tauri::command]
pub async fn update_audio_waveform(
    app: AppHandle,
    catalog: tauri::State<'_, AssetCatalog>,
    asset_id: String,
    waveform: Vec<u8>,
) -> Result<Asset, String> {
    let base_path = get_asset_base_path(app.clone())?;
    let base_dir = PathBuf::from(&base_path);

    let mut entries = catalog.entries.write().map_err(|e| e.to_string())?;
    let entry = entries
        .get_mut(&asset_id)
        .ok_or_else(|| format!("找不到 ID 为 '{}' 的资产", asset_id))?;

    if entry.asset_type != AssetType::Audio {
        return Err(format!(
            "资产 '{}' 不是音频类型，无法写入波形数据",
            asset_id
        ));
    }
    if waveform.is_empty() || waveform.len() > 1024 {
        return Err("音频波形数据长度必须在 1 到 1024 之间".to_string());
    }

    entry.audio_waveform = Some(waveform);

    let updated = convert_entry_to_asset(entry.clone(), &base_dir);
    drop(entries);
    catalog.mark_dirty(&app);

    // 广播资产更新事件，让所有模块同步状态
    if let Err(e) = app.emit("asset-updated", &updated) {
        log::error!("发出 asset-updated 事件失败: {}", e);
    }

    Ok(updated)
}

#[cfg(test)]
mod transcription_catalog_tests {
    use super::*;
    #[tokio::test]
    async fn forced_publication_flush_retries_a_failed_write_and_persists_without_a_debounce_wait()
    {
        let base = std::env::temp_dir().join(format!("aio-catalog-flush-{}", Uuid::new_v4()));
        fs::create_dir_all(&base).unwrap();
        let catalog = AssetCatalog::new();
        *catalog.base_dir.write().unwrap() = Some(base.clone());
        let path = get_catalog_path(&base).unwrap();
        // A failed background write may have already cleared its dirty flag.
        fs::create_dir(&path).unwrap();
        assert!(catalog.flush().await.is_err());
        fs::remove_dir(&path).unwrap();
        let entry: CatalogEntry = serde_json::from_value(serde_json::json!({
            "id": "asset", "path": "audio/2026/asset.wav", "name": "sample", "size": 3,
            "mimeType": "audio/wav", "assetType": "audio", "createdAt": "2026-11-08T00:00:00Z",
            "derived": {"transcription": {"updatedAt": "2026-11-08T00:00:00Z", "error": "recognition failed"}}
        })).unwrap();
        catalog
            .entries
            .write()
            .unwrap()
            .insert("asset".into(), entry);
        catalog.flush().await.unwrap();
        let saved: CatalogEntry =
            serde_json::from_str(fs::read_to_string(&path).unwrap().trim()).unwrap();
        assert_eq!(
            saved.derived.unwrap()["transcription"].error.as_deref(),
            Some("recognition failed")
        );
        assert_eq!(base.parent(), Some(std::env::temp_dir().as_path()));
        fs::remove_dir_all(&base).unwrap();
    }
}
