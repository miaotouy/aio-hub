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

import { computed, type Ref } from "vue";
import { convertFileSrc } from "@/platform/native/core";
import { getAgentPrivateAssetPath } from "../services/agentPrivateAssetClient";
import { getAppConfigDir } from "@/utils/appPath";
import type { ChatAgent, AgentAsset } from "../../../shared/agents/types";
import { createModuleLogger } from "@/utils/logger";
import { resolveResourceLabel } from "@/tools/rich-text-renderer/utils/resourceLabel";

const logger = createModuleLogger("agentAssetUtils");

/** 智能体资产协议前缀 */
const AGENT_ASSET_PROTOCOL = "agent-asset://";

// ============================================================================
// 字符串相似度算法 (Fuzzy Matching)
// ============================================================================

/** 模糊匹配的最低分数阈值 */
const FUZZY_MATCH_THRESHOLD = 0.7;

/**
 * 计算两个字符串的 Levenshtein 编辑距离
 * @returns 编辑距离（越小越相似）
 */
function levenshteinDistance(a: string, b: string): number {
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;

  const matrix: number[][] = [];

  for (let i = 0; i <= b.length; i++) {
    matrix[i] = [i];
  }
  for (let j = 0; j <= a.length; j++) {
    matrix[0][j] = j;
  }

  for (let i = 1; i <= b.length; i++) {
    for (let j = 1; j <= a.length; j++) {
      const cost = a[j - 1] === b[i - 1] ? 0 : 1;
      matrix[i][j] = Math.min(
        matrix[i - 1][j] + 1, // deletion
        matrix[i][j - 1] + 1, // insertion
        matrix[i - 1][j - 1] + cost // substitution
      );
    }
  }

  return matrix[b.length][a.length];
}

/**
 * 计算两个字符串的相似度分数 (0.0 - 1.0)
 *
 * 策略：
 * 1. 完全相等: 1.0
 * 2. A 是 B 的子串，或 B 是 A 的子串: 基于子串长度比例计算高分
 * 3. 否则: 使用基于 Levenshtein 距离的标准化分数
 *
 * @param query 用户查询的字符串 (来自 AI 的输出)
 * @param target 目标字符串 (资产的 id 或 filename)
 */
function calculateSimilarity(query: string, target: string): number {
  const q = query.toLowerCase();
  const t = target.toLowerCase();

  if (q === t) return 1.0;

  // 子串匹配策略：对于 "盯" vs "盯着你" 这类情况非常有效
  if (t.includes(q)) {
    // 目标包含查询，例如资产名是 "盯"，AI 写的是 "盯着你"
    // 分数基于查询在目标中的占比，确保较短的精确匹配能得分
    // 如果查询很短(如单字)，避免误匹配，稍微降低分数
    return 0.7 + 0.3 * (q.length / t.length);
  }
  if (q.includes(t)) {
    // 查询包含目标，例如资产名是 "盯着你"，AI 写的是 "盯"
    return 0.7 + 0.3 * (t.length / q.length);
  }

  // Levenshtein 距离标准化
  const maxLen = Math.max(q.length, t.length);
  if (maxLen === 0) return 1.0;

  const distance = levenshteinDistance(q, t);
  return 1.0 - distance / maxLen;
}

/** 紫黑缺失纹理由元素背景绘制，供 HTML 占位与 Markdown 图片节点共用。 */
export const MISSING_IMAGE_PLACEHOLDER_BACKGROUND =
  "repeating-conic-gradient(var(--rich-text-image-placeholder-checker-purple, #b000c8) 0% 25%, var(--rich-text-image-placeholder-checker-black, #17111c) 25% 50%) 0 0 / 24px 24px";

/** 缺失图片使用可读占位，保留资源来源与原图的布局属性。 */
export function createMissingImagePlaceholder(
  url: string,
  image?: HTMLImageElement
): string {
  const escapeHtml = (value: string) =>
    value.replace(/[&<>"']/g, (char) => {
      const entities: Record<string, string> = {
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      };
      return entities[char];
    });
  // 文件名优先，避免 alt 中的描述掩盖实际请求的资源。
  const filename = resolveResourceLabel(url, "");
  const styles = [
    "min-height: 64px",
    "border-radius: 4px",
    image?.getAttribute("style") || "",
    "display: inline-flex",
    "flex-direction: column",
    "align-items: center",
    "justify-content: center",
    "gap: 4px",
    "box-sizing: border-box",
    "max-width: 100%",
    "padding: 6px",
    "overflow: hidden",
    "vertical-align: middle",
    "white-space: normal",
    `background: ${MISSING_IMAGE_PLACEHOLDER_BACKGROUND}`,
    "border-width: 1px",
    "border-style: solid",
    "border-color: var(--rich-text-image-placeholder-border, var(--border-color))",
    "color: var(--rich-text-image-placeholder-color, var(--text-color-light))",
  ];
  // HTML width/height 属性对 span 无效，转换为 CSS；内联 style 仍拥有优先级。
  for (const dimension of ["width", "height"] as const) {
    const value = image?.getAttribute(dimension);
    if (value && /^\d+(?:\.\d+)?%?$/.test(value)) {
      styles.unshift(
        `${dimension}: ${value.endsWith("%") ? value : `${value}px`}`
      );
    }
  }
  if (image?.hasAttribute("height") || image?.style.height) {
    styles.push("min-height: 0");
  }
  const labelStyle =
    "padding: 2px 4px; border-radius: 2px; background: var(--rich-text-image-placeholder-bg, var(--container-bg))";
  const className = escapeHtml(image?.getAttribute("class") || "");
  const id = image?.getAttribute("id");
  return `<span class="${className}"${id ? ` id="${escapeHtml(id)}"` : ""} data-agent-asset-missing="" role="img" aria-label="${escapeHtml(`资产缺失: ${filename}`)}" title="${escapeHtml(url)}" style="${escapeHtml(styles.join(";"))}"><span style="${labelStyle}; font-size: 11px; line-height: 1.3">资产缺失</span><span style="${labelStyle}; font-size: 12px; line-height: 1.3; overflow-wrap: anywhere; max-width: 100%; box-sizing: border-box">${escapeHtml(filename)}</span></span>`;
}

// ============================================================================
// Agent 资产路径缓存引擎
// ============================================================================

/** 缓存的 appDataDir 基础路径 */
let _cachedAppDataDir: string | null = null;

/** 缓存初始化状态 */
let _cacheInitPromise: Promise<void> | null = null;

/**
 * 初始化 agent 资产缓存
 * 应在应用启动时调用，预热缓存以支持同步路径解析
 */
export async function initAgentAssetCache(): Promise<void> {
  if (_cachedAppDataDir) return;

  if (_cacheInitPromise) {
    await _cacheInitPromise;
    return;
  }

  _cacheInitPromise = (async () => {
    try {
      _cachedAppDataDir = await getAppConfigDir();

      // 在 Windows 上，保持反斜杠以确保 convertFileSrc 能正确处理盘符
      const isWindows =
        _cachedAppDataDir.includes("\\") || _cachedAppDataDir.includes(":");
      if (isWindows) {
        _cachedAppDataDir = _cachedAppDataDir.replace(/\//g, "\\");
        if (_cachedAppDataDir.endsWith("\\")) {
          _cachedAppDataDir = _cachedAppDataDir.slice(0, -1);
        }
      } else {
        if (_cachedAppDataDir.endsWith("/")) {
          _cachedAppDataDir = _cachedAppDataDir.slice(0, -1);
        }
      }

      logger.info("Agent 资产缓存已初始化", {
        appDataDir: _cachedAppDataDir,
        isWindows,
      });
    } catch (error) {
      logger.error("初始化 agent 资产缓存失败", error as Error);
      throw error;
    }
  })();

  await _cacheInitPromise;
}

/**
 * 获取缓存的 appDataDir（同步）
 * 如果缓存未初始化，返回 null
 */
export function getCachedAppDataDir(): string | null {
  return _cachedAppDataDir;
}

/**
 * 重置 agent 资产缓存
 * 当用户更改数据目录时调用
 */
export function resetAgentAssetCache(): void {
  _cachedAppDataDir = null;
  _cacheInitPromise = null;
  logger.info("Agent 资产缓存已重置");
}

/**
 * 同步构建 agent 资产的完整文件路径
 *
 * @param agentId Agent ID
 * @param assetPath 资产相对路径（如 assets/xxx.png）
 * @returns 完整的文件系统路径，如果缓存未初始化则返回 null
 */
export function buildAgentAssetPath(
  agentId: string,
  assetPath: string
): string | null {
  if (!_cachedAppDataDir) {
    return null;
  }

  // 统一使用正斜杠构建路径，Tauri 的 convertFileSrc 在所有平台上都能很好地处理正斜杠
  // 且正斜杠能避免在 Markdown 环境下被误认为转义符
  const normalizedAssetPath = assetPath.replace(/\\/g, "/");
  const normalizedBase = _cachedAppDataDir.replace(/\\/g, "/");

  const separator = normalizedBase.endsWith("/") ? "" : "/";
  return `${normalizedBase}${separator}agent-manager/agents/${agentId}/${normalizedAssetPath}`;
}

/**
 * 同步将 agent 资产路径转换为可用的 URL
 *
 * @param agentId Agent ID
 * @param assetPath 资产相对路径
 * @returns asset:// 协议的 URL，如果缓存未初始化则返回 null
 */
export function convertAgentAssetToUrl(
  agentId: string,
  assetPath: string
): string | null {
  const fullPath = buildAgentAssetPath(agentId, assetPath);
  if (!fullPath) {
    return null;
  }

  return convertFileSrc(fullPath);
}

/**
 * 解析 agent-asset:// URL 的各个部分
 *
 * 支持的格式：
 * - agent-asset://{group}/{id}.{ext}  (新格式，推荐)
 * - agent-asset://{id}                (旧格式，向后兼容)
 *
 * @param assetUrl agent-asset:// 格式的 URL
 * @returns 解析后的 group、id、ext，如果解析失败返回 null
 */
function parseAssetUrl(
  assetUrl: string
): { group: string; id: string; ext: string } | null {
  if (!assetUrl.startsWith(AGENT_ASSET_PROTOCOL)) return null;

  const path = assetUrl.replace(AGENT_ASSET_PROTOCOL, "");

  // 尝试解析新格式: {group}/{id}.{ext}
  const slashIndex = path.indexOf("/");
  if (slashIndex > 0) {
    const group = decodeURIComponent(path.substring(0, slashIndex));
    const rest = path.substring(slashIndex + 1);
    const lastDotIndex = rest.lastIndexOf(".");

    if (lastDotIndex > 0) {
      const id = decodeURIComponent(rest.substring(0, lastDotIndex));
      const ext = rest.substring(lastDotIndex + 1).toLowerCase();
      return { group, id, ext };
    } else {
      // 没有后缀的情况
      const id = decodeURIComponent(rest);
      return { group, id, ext: "" };
    }
  }

  // 旧格式兼容: 只有 id
  return { group: "", id: decodeURIComponent(path), ext: "" };
}

/**
 * 从文件名中提取不带扩展名的部分
 */
function getFilenameWithoutExt(filename: string): string {
  const lastDot = filename.lastIndexOf(".");
  if (lastDot === -1 || lastDot === 0) return filename;
  return filename.substring(0, lastDot);
}

/**
 * 根据解析结果查找匹配的资产
 *
 * 匹配优先级：
 * 1. group + id 精确匹配
 * 2. group + filename（不带扩展名）精确匹配
 * 3. 仅 id 精确匹配（向后兼容）
 * 4. 仅 filename（不带扩展名）精确匹配
 * 5. (Fuzzy) group + filename 模糊匹配
 * 6. (Fuzzy) 仅 filename 模糊匹配
 *
 * @param parsed 解析后的 URL 部分
 * @param assets 资产列表
 * @returns 匹配的资产，如果找不到返回 undefined
 */
function findAsset(
  parsed: { group: string; id: string; ext: string },
  assets: AgentAsset[]
): AgentAsset | undefined {
  // 优先精确匹配：group + id
  if (parsed.group) {
    const exactMatch = assets.find((a) => {
      const assetGroup = a.group || "default";
      return assetGroup === parsed.group && a.id === parsed.id;
    });
    if (exactMatch) return exactMatch;
    // 尝试 group + filename（不带扩展名）匹配
    // 这支持用户使用原始文件名来引用资产，如 agent-asset://biaoqingbao/盯.png
    const filenameMatch = assets.find((a) => {
      const assetGroup = a.group || "default";
      const filenameWithoutExt = getFilenameWithoutExt(a.filename);
      return assetGroup === parsed.group && filenameWithoutExt === parsed.id;
    });
    if (filenameMatch) return filenameMatch;
  }

  // 回退：只匹配 id（向后兼容旧格式）
  const idMatch = assets.find((a) => a.id === parsed.id);
  if (idMatch) return idMatch;

  // 尝试：只匹配 filename（不带扩展名）
  const filenameOnlyMatch = assets.find(
    (a) => getFilenameWithoutExt(a.filename) === parsed.id
  );
  if (filenameOnlyMatch) return filenameOnlyMatch;

  // ============================================================================
  // 模糊匹配阶段 (Fuzzy Matching)
  // ============================================================================

  let bestFuzzyMatch: AgentAsset | undefined;
  let bestScore = FUZZY_MATCH_THRESHOLD;

  // 模糊匹配时，优先限制在同一 group 内
  const targetGroup = parsed.group || null;

  for (const asset of assets) {
    const assetGroup = asset.group || "default";

    // 如果指定了 group，则只在该 group 内进行模糊匹配
    if (targetGroup && assetGroup !== targetGroup) {
      continue;
    }

    // 分别计算与 id 和 filename 的相似度，取较高者
    const filenameWithoutExt = getFilenameWithoutExt(asset.filename);
    const scoreById = calculateSimilarity(parsed.id, asset.id);
    const scoreByFilename = calculateSimilarity(parsed.id, filenameWithoutExt);
    const score = Math.max(scoreById, scoreByFilename);

    if (score > bestScore) {
      bestScore = score;
      bestFuzzyMatch = asset;
    }
  }

  if (bestFuzzyMatch) {
    logger.info("通过模糊匹配找到资产", {
      query: parsed.id,
      matchedAsset: {
        id: bestFuzzyMatch.id,
        filename: bestFuzzyMatch.filename,
        group: bestFuzzyMatch.group,
      },
      score: bestScore.toFixed(2),
    });
  }

  return bestFuzzyMatch;
}

/**
 * 同步版本：将 agent-asset:// 协议的 URL 转换为真实的浏览器可访问 URL
 *
 * 这是推荐使用的版本，利用缓存实现同步解析，避免异步渲染问题。
 * 注意：必须先调用 initAgentAssetCache() 初始化缓存。
 *
 * @param assetUrl 格式如 agent-asset://biaoqingbao/喝茶.png 或 agent-asset://sticker_ok
 * @param agent 当前智能体对象
 * @returns 真实的 URL，如果找不到或缓存未初始化则返回原始 URL
 */
export function resolveAgentAssetUrlSync(
  assetUrl: string,
  agent: ChatAgent
): string {
  if (!assetUrl.startsWith(AGENT_ASSET_PROTOCOL)) return assetUrl;

  const parsed = parseAssetUrl(assetUrl);
  if (!parsed) {
    logger.warn("resolveAgentAssetUrlSync: URL 解析失败", { assetUrl });
    return assetUrl;
  }

  const asset = agent.assets ? findAsset(parsed, agent.assets) : undefined;
  if (!asset) {
    return assetUrl;
  }

  // 模板预览和新建草稿仍指向随包图片，保存后才切换到角色私有目录。
  // 富文本渲染器会把以斜杠开头的路径当成本机文件，先解析到应用地址。
  if (asset.path.startsWith("/agent-presets/"))
    return new URL(asset.path, document.baseURI).href;

  // 检查缓存状态
  if (!_cachedAppDataDir) {
    logger.warn("resolveAgentAssetUrlSync: 缓存未初始化", { assetUrl });
    return assetUrl;
  }

  // 使用缓存同步解析
  const resolvedUrl = convertAgentAssetToUrl(agent.id, asset.path);
  if (!resolvedUrl) {
    return assetUrl;
  }

  return resolvedUrl;
}

/**
 * 异步版本：将 agent-asset:// 协议的 URL 转换为真实的浏览器可访问 URL
 *
 * 支持的格式：
 * - agent-asset://{group}/{id}.{ext}  (新格式，推荐)
 * - agent-asset://{id}                (旧格式，向后兼容)
 *
 * @param assetUrl 格式如 agent-asset://biaoqingbao/喝茶.png 或 agent-asset://sticker_ok
 * @param agent 当前智能体对象
 * @returns 真实的 URL，如果找不到则返回原始 URL
 * @deprecated 推荐使用 resolveAgentAssetUrlSync，它利用缓存实现同步解析
 */
export async function resolveAgentAssetUrl(
  assetUrl: string,
  agent: ChatAgent
): Promise<string> {
  if (!assetUrl.startsWith(AGENT_ASSET_PROTOCOL)) return assetUrl;

  // 优先尝试同步解析
  const syncResult = resolveAgentAssetUrlSync(assetUrl, agent);
  if (syncResult !== assetUrl) {
    return syncResult;
  }

  // 回退到异步解析（缓存未初始化时）
  const parsed = parseAssetUrl(assetUrl);
  if (!parsed) return assetUrl;

  const asset = agent.assets ? findAsset(parsed, agent.assets) : undefined;
  if (!asset) {
    logger.warn("Asset not found", {
      parsed,
      availableAssets: agent.assets?.map((a: AgentAsset) => ({
        id: a.id,
        group: a.group,
      })),
    });
    return assetUrl;
  }

  try {
    const fullPath = await getAgentPrivateAssetPath(agent.id, asset.path);
    return convertFileSrc(fullPath);
  } catch (error) {
    logger.error("Failed to resolve asset path", error as Error);
    return assetUrl;
  }
}

/**
 * 同步版本：处理消息内容中的所有资产引用
 * 支持 HTML src 属性和 Markdown 语法
 *
 * 这是推荐使用的版本，利用缓存实现同步解析。
 *
 * @param content 消息内容
 * @param agent 当前智能体对象
 * @returns 替换后的内容
 */
export function processMessageAssetsSync(
  content: string,
  agent?: ChatAgent
): string {
  const hasAgentAsset = content.includes("agent-asset://");
  const hasFileAsset = content.includes("file://");

  if (!hasAgentAsset && !hasFileAsset) return content;

  if (hasAgentAsset && !agent) {
    logger.warn("processMessageAssetsSync: 发现资产链接但缺失 agent 对象", {
      contentSnippet: content.slice(0, 100),
    });
  }

  let result = content;

  // 使用统一的正则表达式匹配所有 agent-asset:// 链接
  // 改进正则：排除末尾可能存在的标点符号（如 Markdown 链接的闭括号）
  // 匹配规则：以 agent-asset:// 开头，直到遇到引号、空格、尖括号、或者作为结尾的括号
  const assetPattern = /agent-asset:\/\/[^"'\s<>\)]+?(?=[)\]"'\s<>]|$)/g;

  // 一次处理 Markdown 图片、HTML 图片和剩余链接，保留缺失资源的来源。
  if (hasAgentAsset) {
    const mdImagePattern = /!\[(.*?)\]\((agent-asset:\/\/[^)]+)\)/g;
    // 单个 URL 交给节点判断缺失状态，保留原始来源。
    const replaceAssetUrl = (url: string) =>
      agent ? resolveAgentAssetUrlSync(url, agent) : url;
    // 一次扫描图片标签与其他链接，避免再次改写占位元素 title 中的原始 URL。
    const imageOrAssetPattern = new RegExp(
      `${mdImagePattern.source}|<(?:img|span)\\b(?:[^"'<>]|"[^"]*"|'[^']*')*>|${assetPattern.source}`,
      "gi"
    );
    result = result.replace(imageOrAssetPattern, (match, alt, markdownUrl) => {
      if (markdownUrl !== undefined) {
        const resolved = replaceAssetUrl(markdownUrl);
        return resolved.startsWith(AGENT_ASSET_PROTOCOL)
          ? createMissingImagePlaceholder(markdownUrl)
          : `![${alt}](${resolved})`;
      }
      if (!/^<(?:img|span)\b/i.test(match)) return replaceAssetUrl(match);

      const template = document.createElement("template");
      template.innerHTML = match;
      const image = template.content.firstElementChild as HTMLImageElement;
      if (image.hasAttribute("data-agent-asset-missing")) return match;
      if (image.localName !== "img")
        return match.replace(assetPattern, replaceAssetUrl);
      const url = image.getAttribute("src") || "";
      if (
        url.startsWith(AGENT_ASSET_PROTOCOL) &&
        replaceAssetUrl(url).startsWith(AGENT_ASSET_PROTOCOL)
      ) {
        return createMissingImagePlaceholder(url, image);
      }
      return match.replace(assetPattern, replaceAssetUrl);
    });
  }

  // 3. 处理本地文件链接 file:// (常见于从外部软件如 QQ 复制的内容)
  if (hasFileAsset) {
    // 3.1 优先处理 HTML src 属性中的 file 链接，因为它们可能包含反斜杠且被引号包裹
    // 匹配 src="file://..." 或 src='file://...'
    const htmlFilePattern = /src=["'](file:\/\/[^"']+)["']/g;
    result = result.replace(htmlFilePattern, (match, url) => {
      try {
        // 提取路径部分：去掉 file:// 和可能存在的前缀斜杠
        let path = url.replace(/^file:\/{2,3}/, "");
        // 处理 Windows 路径中的反斜杠
        path = decodeURIComponent(path).replace(/\\/g, "/");
        const resolved = convertFileSrc(path);
        const quote = match.includes('"') ? '"' : "'";
        return `src=${quote}${resolved}${quote}`;
      } catch (e) {
        return match;
      }
    });

    // 3.2 处理 Markdown 或孤立的 file 链接
    // 匹配规则：以 file:// 开头，直到遇到引号、空格、尖括号、或者作为结尾的括号
    const filePattern = /file:\/\/\/[^"'\s<>\)]+?(?=[)\]"'\s<>]|$)/g;
    result = result.replace(filePattern, (url) => {
      try {
        // 提取路径部分：支持 file:// 和 file:///
        let path = url.replace(/^file:\/{2,3}/, "");
        path = decodeURIComponent(path).replace(/\\/g, "/");
        return convertFileSrc(path);
      } catch (e) {
        return url;
      }
    });
  }

  return result;
}

/**
 * 异步版本：处理消息内容中的所有资产引用
 * 支持 HTML src 属性和 Markdown 语法
 *
 * @param content 消息内容
 * @param agent 当前智能体对象
 * @returns 替换后的内容
 * @deprecated 推荐使用 processMessageAssetsSync
 */
export async function processMessageAssets(
  content: string,
  agent?: ChatAgent
): Promise<string> {
  const hasAgentAsset = content.includes("agent-asset://");
  const hasFileAsset = content.includes("file://");

  if (!hasAgentAsset && !hasFileAsset) return content;

  // 优先尝试同步处理
  if (_cachedAppDataDir) {
    return processMessageAssetsSync(content, agent);
  }

  if (hasAgentAsset && !agent) return content;

  // 回退到异步处理
  let result = content;

  // 1. 处理 HTML src 属性: src="agent-asset://..." 或 src='agent-asset://...'
  if (hasAgentAsset && agent) {
    const htmlPattern = /src=["'](agent-asset:\/\/[^"']+)["']/g;
    const htmlMatches = Array.from(content.matchAll(htmlPattern));

    for (const match of htmlMatches) {
      const fullMatch = match[0];
      const assetUrl = match[1];
      const resolvedUrl = await resolveAgentAssetUrl(assetUrl, agent);

      if (resolvedUrl !== assetUrl) {
        const quote = fullMatch.includes('"') ? '"' : "'";
        result = result.replace(
          fullMatch,
          `src=${quote}${resolvedUrl}${quote}`
        );
      }
    }

    // 2. 处理 Markdown 语法: ![alt](agent-asset://...) 或 [link](agent-asset://...)
    const mdPattern = /\((agent-asset:\/\/[^)]+)\)/g;
    const mdMatches = Array.from(result.matchAll(mdPattern));

    for (const match of mdMatches) {
      const fullMatch = match[0];
      const assetUrl = match[1];
      const resolvedUrl = await resolveAgentAssetUrl(assetUrl, agent);

      if (resolvedUrl !== assetUrl) {
        result = result.replace(fullMatch, `(${resolvedUrl})`);
      }
    }
  }

  // 3. 处理本地文件链接 file://
  if (hasFileAsset) {
    // 逻辑与同步版本保持一致
    const htmlFilePattern = /src=["'](file:\/\/[^"']+)["']/g;
    result = result.replace(htmlFilePattern, (match, url) => {
      try {
        let path = url.replace(/^file:\/{2,3}/, "");
        path = decodeURIComponent(path).replace(/\\/g, "/");
        const resolved = convertFileSrc(path);
        const quote = match.includes('"') ? '"' : "'";
        return `src=${quote}${resolved}${quote}`;
      } catch (e) {
        return match;
      }
    });

    const filePattern = /file:\/\/[^"'\s<>\)]+?(?=[)\]"'\s<>]|$)/g;
    result = result.replace(filePattern, (url) => {
      try {
        let path = url.replace(/^file:\/{2,3}/, "");
        path = decodeURIComponent(path).replace(/\\/g, "/");
        return convertFileSrc(path);
      } catch (e) {
        return url;
      }
    });
  }

  return result;
}

/**
 * 判断一个图标字符串是否像一个内置的文件名
 * @param icon 图标字符串
 */
function isLikelyFilename(icon: string): boolean {
  if (!icon) return false;
  // 排除 DataURL 和 协议头
  if (icon.startsWith("data:") || icon.includes("://")) return false;
  // 一个简单的检查：包含点（用于扩展名）且不包含路径分隔符
  return (
    icon.includes(".") &&
    !icon.includes("/") &&
    !icon.includes("\\") &&
    !icon.includes(":")
  );
}

/**
 * 获取智能体目录相对于 AppData 的路径。
 *
 * 所有需要直接读写 Agent 私有文件的调用都应通过此函数构造子目录，
 * 避免存储根目录重构后出现局部硬编码遗漏。
 */
export function getAgentStorageSubdirectory(
  agentId: string,
  relativeSubdirectory: string = ""
): string {
  const root = `agent-manager/agents/${agentId}`;
  const normalizedSubdirectory = relativeSubdirectory
    .replace(/\\/g, "/")
    .replace(/^\/+|\/+$/g, "");
  return normalizedSubdirectory ? `${root}/${normalizedSubdirectory}` : root;
}

/**
 * 解析智能体头像路径的纯函数
 */
export function resolveAgentAvatarPath(
  agent: { id: string; icon?: string } | undefined | null
): string | null {
  if (!agent) {
    return null;
  }

  const icon = agent.icon?.trim();
  if (!icon) {
    return null;
  }

  // 历史兼容：如果传入的已经是旧的 appdata 协议路径，动态重定向到新路径
  if (icon.startsWith("appdata://llm-chat/agents/")) {
    return icon.replace(
      "appdata://llm-chat/agents/",
      "appdata://agent-manager/agents/"
    );
  }

  // 自动推断：如果看起来像文件名（包含扩展名且无路径分隔符），
  // 则认为是 AppData 中的资源，自动拼接路径。
  if (isLikelyFilename(icon) || icon.startsWith("assets/")) {
    return `appdata://${getAgentStorageSubdirectory(agent.id)}/${icon}`;
  }

  return icon;
}

/**
 * 一个用于解析智能体最终头像路径的 Composable。
 */
export function useResolvedAgentAvatar(
  agentRef: Ref<{ id: string; icon?: string } | undefined | null>
) {
  return computed(() => {
    return resolveAgentAvatarPath(agentRef.value);
  });
}
