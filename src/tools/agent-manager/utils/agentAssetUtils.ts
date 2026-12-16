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

import {
  AGENT_ASSET_PROTOCOL,
  resolveAgentAssetRef,
} from "@/shared/agents/asset-refs";
import {
  messageAssetPattern,
  resolveMessageAsset,
  type AgentAssetBindings,
} from "@/shared/agents/asset-bindings";
import { computed, type Ref } from "vue";
import { convertFileSrc } from "@/platform/native/core";
import { getAgentPrivateAssetPath } from "../services/agentPrivateAssetClient";
import { getAppConfigDir } from "@/utils/appPath";
import type { ChatAgent, AgentAsset } from "../../../shared/agents/types";
import { createModuleLogger } from "@/utils/logger";
import { resolveResourceLabel } from "@/tools/rich-text-renderer/utils/resourceLabel";

const logger = createModuleLogger("agentAssetUtils");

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

/** 已匹配条目的预览地址；这里仅处理随包资源和当前窗口的路径缓存。 */
export function buildAgentAssetUrlSync(
  asset: AgentAsset,
  agent: Pick<ChatAgent, "id">
): string | null {
  if (!asset.path) return null;
  if (asset.path.startsWith("/agent-presets/"))
    return new URL(asset.path, document.baseURI).href;
  return convertAgentAssetToUrl(agent.id, asset.path);
}

/** 找不到条目或路径缓存尚未就绪时保留原地址，供调用方生成缺失占位。 */
export function resolveAgentAssetUrlSync(
  assetUrl: string,
  agent: ChatAgent,
  bindings?: AgentAssetBindings
): string {
  if (!assetUrl.startsWith(AGENT_ASSET_PROTOCOL)) return assetUrl;
  const asset = resolveMessageAsset(assetUrl, agent, bindings);
  return (asset && buildAgentAssetUrlSync(asset, agent)) ?? assetUrl;
}

/** @deprecated 优先使用 resolveAgentAssetUrlSync。 */
export async function resolveAgentAssetUrl(
  assetUrl: string,
  agent: ChatAgent
): Promise<string> {
  const asset = resolveAgentAssetRef(assetUrl, agent);
  if (!asset) return assetUrl;
  const url = buildAgentAssetUrlSync(asset, agent);
  if (url) return url;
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
  agent?: ChatAgent,
  bindings?: AgentAssetBindings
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

  // 和正文绑定使用相同的地址边界，避免把 Markdown 标点算入绑定键。
  const assetPattern = messageAssetPattern;

  // 一次处理 Markdown 图片、HTML 图片和剩余链接，保留缺失资源的来源。
  if (hasAgentAsset) {
    const mdImagePattern = /!\[(.*?)\]\((agent-asset:\/\/[^)]+)\)/g;
    // 单个 URL 交给节点判断缺失状态，保留原始来源。
    const replaceAssetUrl = (url: string) =>
      agent ? resolveAgentAssetUrlSync(url, agent, bindings) : url;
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
