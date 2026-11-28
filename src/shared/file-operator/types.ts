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
 * aio-file-operator 类型定义
 */

import type { ToolResultWithLocalMedia } from "@/services/types";

/** 文件条目信息 */
export interface FileEntry {
  name: string;
  path: string;
  size: number;
  isDirectory: boolean;
  modified: number | null;
  created: number | null;
}

/** 读取文件参数 */
export interface ReadFileParams {
  path: string;
  /** 1-based，包含边界。适用于文本和文档提取结果。 */
  startLine?: number;
  endLine?: number;
  offset?: number;
  includeMedia?: boolean;
}

/** 写入文件参数 */
export interface WriteFileParams {
  path: string;
  content: string;
  /** 是否允许覆盖已有文件。若为 false，文件已存在时会自动累加序号（如 report(1).txt） */
  allowOverwrite?: boolean;
}

/** 追加文件参数 */
export interface AppendFileParams {
  path: string;
  content: string;
}

/** 删除文件参数 */
export interface DeleteFileParams {
  path: string;
}

/** 列出目录参数 */
export interface ListDirectoryParams {
  path: string;
}

/** 应用 Diff 参数 */
export interface ApplyDiffParams {
  path: string;
  search: string;
  replace: string;
  startLine?: number;
}

/** 创建目录参数 */
export interface CreateDirectoryParams {
  path: string;
}

/** 复制文件/目录参数 */
export interface CopyFileParams {
  sourcePath: string;
  targetPath: string;
  /** 目标已存在时是否覆盖，默认 false（已存在则报错） */
  allowOverwrite?: boolean;
}

/** 移动/重命名文件/目录参数 */
export interface MoveFileParams {
  sourcePath: string;
  targetPath: string;
  /** 目标已存在时是否覆盖，默认 false（已存在则报错） */
  allowOverwrite?: boolean;
}

/** 文件搜索命中项 */
export interface FileSearchHit {
  name: string;
  relativePath: string;
  absolutePath: string;
  isDir: boolean;
  size: number;
}

export type FileContentMatch = {
  relativePath: string;
  lineNumber: number;
  snippet: string;
};

/** 搜索文件参数 */
export interface SearchFilesParams {
  directoryPath: string;
  /** 文件名匹配模式，支持 * 与 ? 通配符；无通配符时按子串包含匹配 */
  pattern: string;
  /** 是否递归搜索子目录，默认 true */
  recursive?: boolean;
  /** 最大返回结果数（1-1000），默认 100 */
  maxResults?: number;
}

/** 文件操作结果 */
export interface FileOperationResult extends ToolResultWithLocalMedia {
  success: boolean;
  message: string;
  data?: any;
  /** Agent 出口提供可读文本；动作层与审计保留结构化数据。 */
  content?: { type: "text"; text: string }[];
}

/** 操作日志条目 */
export interface OperationLogEntry {
  category?: "security";
  timestamp: number;
  method: string;
  params: Record<string, any>;
  result: FileOperationResult;
}

/** 安全规则条目 */
export interface SecurityRule {
  id: string;
  path: string;
  /** 规则类型：'block' (死区，完全禁止) | 'approve' (审批区，必须审批) */
  type: "block" | "approve";
}

/** 外部文件传输来源，仅用于安全审批与审计。 */
export interface ExternalFileTransferSource {
  type: "vcp";
  serverId: string;
  requestId: string;
}

export interface ExternalFileTransferInspection {
  normalizedPath: string;
  size: number;
  mimeType: string;
  policy: "allow" | "approve";
}

export interface ExternalFileTransferResult {
  normalizedPath: string;
  size: number;
  mimeType: string;
  fileData: string;
}

/** 工具配置 */
export interface AioFileOperatorConfig {
  /** 允许访问的沙箱目录列表（白名单） */
  allowedDirectories: string[];
  /** 黑名单规则列表（包含死区和审批区） */
  blackListRules: SecurityRule[];
  /** 沙箱模式：'whitelist' (白名单模式) | 'blacklist' (黑名单模式) */
  sandboxMode: "whitelist" | "blacklist";
  /** 最大文件大小（字节），默认 10MB */
  maxFileSize: number;
  /** 单次 read_file 返回的正文上限（UTF-8 字节）。 */
  maxReadTextBytes?: number;
  /** 是否启用操作日志 */
  enableAuditLog: boolean;
  /** 文件覆盖策略 */
  overwritePolicy: "follow" | "always" | "never";
  /** 日志面板宽度 */
  logPanelWidth?: number;
  /** 日志面板是否折叠 */
  isLogCollapsed?: boolean;
}
