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

/**
 * 全局资产管理系统类型定义
 *
 * 本文件定义了应用级资产管理系统的核心数据结构。
 * 这些类型可被所有需要文件处理的模块复用。
 */

/**
 * 资产的来源类型
 */
export type AssetOriginType = "local" | "clipboard" | "network" | "generated";

/**
 * 资产的通用类型
 */
export type AssetType = "image" | "audio" | "video" | "document" | "other";

/**
 * 资产来源信息
 */
export interface AssetOrigin {
  /** 来源类型 */
  type: AssetOriginType;
  /** 原始路径或 URL */
  source: string;
  /** 来源模块 (e.g., 'llm-chat', 'smart-ocr') */
  sourceModule: string;
  /** 此来源最近一次生成、弃用的 ISO 时间。 */
  generatedAt?: string;
  discardedAt?: string;
}

/**
 * 衍生数据信息 (例如：转录文本、OCR 结果、翻译等)
 */
export interface DerivedDataInfo {
  /** 衍生数据文件的相对路径 (例如: "transcriptions/uuid.json") */
  path?: string;
  /** 最后更新时间 (ISO 8601) */
  updatedAt: string;
  /** 提供者标识 (例如: "whisper-local", "azure-ocr") */
  provider?: string;
  /** 错误信息 (如果生成失败) */
  error?: string;
  /** 警告信息 (如果生成成功但结果可能有问题，例如内容为空) */
  warning?: string;
}

/** 资产导入耗时分段。 */
export type AssetImportTimingStage =
  | "queue"
  | "selectRoot"
  | "sourceCopy"
  | "detectSource"
  | "hashSource"
  | "deduplicate"
  | "prepareDocument"
  | "detectConverted"
  | "hashConverted"
  | "moveFile"
  | "inspectMedia"
  | "writeThumbnail"
  | "saveCatalog"
  | "syncMonth"
  | "cleanup";

/** 首次入库的预处理样本；完整流程（含索引提交和清理）见 asset-import.log。 */
export interface AssetImportTiming {
  importId: string;
  startedAt: string;
  inputKind: "path" | "bytes" | "restore";
  sourceSize?: number;
  /** 导入开始时的目录条目数，用于观察索引规模的影响。 */
  catalogEntries: number;
  converted: boolean;
  deduplicationEnabled: boolean;
  thumbnailRequested: boolean;
  /** 从导入处理开始到目录提交前，包含缩略图写入，单位毫秒。 */
  prepareMs: number;
  /** 已执行阶段的耗时（毫秒）；重复执行的阶段累加。 */
  stagesMs: Partial<Record<AssetImportTimingStage, number>>;
}

/** 资产元数据。 */
export interface AssetMetadata {
  /** 原图是否为动图，旧资产在首次读取时识别。 */
  animated?: boolean;
  /** 图片宽度（像素） */
  width?: number;
  /** 图片高度（像素） */
  height?: number;
  /** 音视频时长（秒） */
  duration?: number;
  /** 音频波形采样数据 (0-255 的整数数组，长度通常为 100) */
  audioWaveform?: number[];
  /** 文件 SHA-256 哈希值，用于去重 */
  sha256?: string;
  /** 转换前原始文件 SHA-256，用于 DOC 等转换类资产在转换前去重 */
  originalSha256?: string;
  /** 首次入库的处理耗时，重复导入沿用原样。 */
  importTiming?: AssetImportTiming;
  /** 衍生数据映射表，key 为类型 (e.g., "transcription", "ocr") */
  derived?: Record<string, DerivedDataInfo>;
}

/**
 * 资产导入状态
 */
export type AssetImportStatus = "pending" | "importing" | "complete" | "error";

/**
 * 资产导入阶段（细粒度，由后端事件驱动更新）
 *
 * 用于在 UI 上展示当前导入步骤的具体进展。
 * 该字段为纯前端运行时状态，不会持久化到后端。
 */
export type AssetImportPhase =
  | "queued" // 排队等待处理
  | "preparing" // 准备导入源
  | "converting" // 转换文档格式 (如 DOC → DOCX)
  | "hashing" // 计算文件哈希（校验/去重）
  | "copying" // 复制文件到资产库
  | "thumbnailing"; // 生成缩略图

/**
 * 代表一个由应用管理的资产文件
 *
 * 这是核心数据结构，可被应用内任何需要引用本地文件的功能模块复用。
 *
 * 使用示例：
 * - LLM 聊天: `ChatMessage.attachments?: Asset[]`
 * - OCR 记录: `OcrRecord.sourceImage: Asset`
 * - 其他工具: 任何处理输入输出文件的工具
 */
export interface Asset {
  /**
   * 资产的唯一标识符 (UUID)
   */
  id: string;

  /**
   * 临时上传 ID
   * 用于在资产导入/上传期间作为占位符的唯一标识。
   * 即使导入完成后 id 发生了变化（例如后端分配了正式 UUID），此 ID 保持不变，
   * 从而确保输入框中的占位符能够被准确追踪和替换。
   */
  uploadingId?: string;
  /** Attached automatically for a reference in the chat draft. */
  inlineOnly?: boolean;

  /**
   * 文件的通用类型，用于 UI 快速判断如何展示
   */
  type: AssetType;

  /**
   * 资产来源的模块标识 (e.g., 'llm-chat', 'smart-ocr')
   *
   * 为了便于索引和筛选，此字段直接在 Asset 对象上提供，
   * 尽管它也存在于 origin 对象中。
   */
  sourceModule: string;

  /**
   * 文件的 MIME 类型 (例如 'image/jpeg', 'application/pdf')
   */
  mimeType: string;

  /**
   * 文件的原始名称
   */
  name: string;

  /**
   * 文件在资产存储根目录中的相对路径
   * 例如: 'images/2025-10/f81d4fae-7dec-11d0-a765-00a0c91e6bf6.png'
   *
   * 注意：当 importStatus 为 'pending' 或 'importing' 时，
   * 这个字段存储的是原始文件的绝对路径，用于立即预览
   */
  path: string;

  /**
   * 可选的预览图/缩略图的相对路径
   */
  thumbnailPath?: string;

  /**
   * 文件大小 (字节)
   */
  size: number;

  /**
   * 文件被添加到系统时的 ISO 8601 时间戳
   */
  createdAt: string;
  /** 全局收藏时间；即使所有来源已解除，收藏仍保留文件。 */
  favoritedAt?: string;

  /**
   * 资产的来源信息列表（支持多个来源）
   * 当相同内容从不同来源导入时，会合并到同一个资产的来源列表中
   */
  origins: AssetOrigin[];

  /**
   * 可选的、特定于文件类型的元数据
   */
  metadata?: AssetMetadata;

  /**
   * 导入状态（可选，默认为 'complete'）
   * - pending: 待导入（刚拖入，还未开始导入）
   * - importing: 导入中（正在复制文件、生成缩略图等）
   * - complete: 导入完成（已成功导入到资产库）
   * - error: 导入失败
   */
  importStatus?: AssetImportStatus;

  /**
   * 导入错误信息（仅当 importStatus 为 'error' 时）
   */
  importError?: string;

  /**
   * 原始文件路径（仅用于 pending/importing 状态，导入完成后会被清除）
   * 用于在导入前进行即时预览
   */
  originalPath?: string;

  /**
   * 导入阶段（纯前端运行时状态，由后端事件驱动更新，不持久化）
   * 用于在 AttachmentCard 等组件上展示当前处理步骤
   */
  importPhase?: AssetImportPhase;

  /**
   * 导入阶段详情（如 "使用 LibreOffice 转换为 DOCX"）
   * 由后端事件携带，用于更精确的用户提示
   */
  importPhaseDetail?: string;

  /**
   * 内联二进制数据（纯内存使用，不持久化到资产库）
   *
   * 用于 DOCX 插图拆分等场景：将文档内嵌图片提取为临时 Asset，
   * 无需写入磁盘即可参与 Token 计算和发送管道。
   *
   * - Token 计算侧读取 metadata.width/height
   * - 发送侧（asset-resolver）读取 inlineData.base64 生成 ImageContent
   */
  inlineData?: {
    /** base64 编码的二进制数据 */
    base64: string;
    /** MIME 类型，如 'image/png' */
    mimeType: string;
  };
}

/**
 * 资产导入过程中的非阻断提示。
 *
 * 导入成功但后端发现用户需要知情的降级路径时返回，例如旧版 DOC 未配置转换程序。
 */
export interface AssetImportWarning {
  code: string;
  title: string;
  message: string;
  sourcePath?: string;
}

/**
 * 资产导入结果。
 */
export interface AssetImportResult {
  asset: Asset;
  warnings: AssetImportWarning[];
}

/**
 * 资产导入选项
 */
export interface AssetImportOptions {
  /**
   * 是否生成缩略图（默认: true）
   */
  generateThumbnail?: boolean;

  /**
   * 是否计算哈希值进行去重（默认: true）
   */
  enableDeduplication?: boolean;

  /**
   * 自定义来源信息
   */
  origin?: AssetOrigin;

  /**
   * 来源模块 ID (e.g., 'llm-chat')
   *
   * 如果提供了 origin 对象，此字段将被忽略。
   * 如果只提供了 sourceModule，将用于构建一个默认的 origin 对象。
   */
  sourceModule?: string;

  /**
   * 指定一个子目录来存储资产，而不是按类型和日期
   */
  subfolder?: string;
}

/**
 * 资产管理配置
 */
export interface AssetManagerConfig {
  /**
   * 自定义资产存储根目录（可选）
   * 如果未设置，使用默认的 {appDataDir}/assets
   */
  customBasePath?: string;

  /**
   * 缩略图最大尺寸（像素）
   */
  thumbnailMaxSize?: number;
}

/**
 * 重复文件信息
 */
export interface DuplicateFileInfo {
  /** 文件哈希值 */
  hash: string;
  /** 重复文件的相对路径列表 */
  files: string[];
  /** 文件总大小（单个文件大小） */
  size: number;
  /** 重复文件数量 */
  count: number;
}

/**
 * 重复文件检测结果
 */
export interface DuplicateFilesResult {
  /** 重复文件组列表 */
  duplicates: DuplicateFileInfo[];
  /** 总共的重复文件组数 */
  totalGroups: number;
  /** 总共的重复文件数 */
  totalFiles: number;
  /** 可节省的空间（字节） */
  wastedSpace: number;
}

/**
 * 资产分组方式
 */
export type AssetGroupBy =
  "month" | "type" | "origin" | "source-module" | "none";

// --- 懒加载与分页类型 ---

export type AssetSortBy = "date" | "name" | "size";
export type SortOrder = "asc" | "desc";

export interface ListAssetsPaginatedPayload {
  page: number;
  pageSize: number;
  sortBy: AssetSortBy;
  sortOrder: SortOrder;
  filterType?: AssetType | "all";
  filterOrigin?: AssetOriginType | "all";
  filterSourceModule?: string | "all";
  searchQuery?: string;
  showDuplicatesOnly?: boolean;
}

export interface PaginatedAssetsResponse {
  items: Asset[];
  totalItems: number;
  totalPages: number;
  hasMore: boolean;
  page: number;
}

export type GalleryModule = "media-generator" | "comfyui";
export type GalleryView = "active" | "favorites" | "discarded";
export interface GalleryFilters {
  sourceModule?: GalleryModule | "all";
  filterType?: AssetType | "all";
  searchQuery?: string;
}
export interface GalleryQuery extends GalleryFilters {
  page: number;
  pageSize: number;
  view?: GalleryView;
}
export interface GalleryAsset extends Asset {
  /** 弃用页每行一个来源，仅靠收藏保留时为空。 */
  matchedSources: GalleryModule[];
}
export interface GalleryPage extends PaginatedAssetsResponse {
  items: GalleryAsset[];
}
export interface GalleryCleanupTarget {
  assetId: string;
  sourceModule: GalleryModule;
  discardedAt: string;
  /** 预览时该资产是否计入待删除文件。 */
  deleteFile: boolean;
}
export interface GalleryCleanupResult {
  sourceCount: number;
  fileCount: number;
}
export interface GalleryCleanupPreview extends GalleryCleanupResult {
  targets: GalleryCleanupTarget[];
}
export interface GalleryFavoriteResult {
  asset: Asset | null;
  requiresConfirmation: boolean;
}

export interface AssetStats {
  totalAssets: number;
  totalSize: number;
  typeCounts: Record<AssetType, number>;
  sourceModuleCounts: Record<string, number>;
  originCounts: Record<AssetOriginType, number>;
}

/**
 * 资产附属操作接口
 * 用于在资产管理器等地方为资产提供额外的操作菜单
 */
export interface AssetSidecarAction {
  /** 操作唯一标识 */
  id: string;
  /** 显示名称 */
  label: string;
  /** 图标 (Element Plus 图标组件名称或 Lucide 图标名称) */
  icon?: any;
  /** 执行操作的处理函数 */
  handler: (asset: Asset) => void | Promise<void>;
  /** 判断该操作是否对当前资产可见 */
  isVisible: (asset: Asset) => boolean;
  /** 是否在上方显示分割线 */
  divided?: boolean;
  /** 排序权重，越小越靠前 */
  order?: number;
}
