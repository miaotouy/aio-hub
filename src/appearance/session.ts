// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import {
  computed,
  inject,
  onScopeDispose,
  provide,
  shallowReactive,
  shallowRef,
  watchEffect,
  type ComputedRef,
  type InjectionKey,
} from "vue";
import { useTheme } from "@/composables/useTheme";
import { useLibraryCatalogCache } from "@/tools/agent-manager/composables/useAgentAssetContext";
import {
  resolveAgentAssetRef,
  isAssetReference,
  parseLibraryAssetRef,
} from "@/shared/agents/asset-refs";
import type { ChatAgent } from "@/shared/agents/types";
import {
  buildAgentAssetUrlSync,
  initAgentAssetCache,
  getCachedAppDataDir,
} from "@/tools/agent-manager/utils/agentAssetUtils";
import { convertFileSrc } from "@/platform/native/core";
import type {
  Activity,
  AppearanceWallpaper,
  Interaction,
  Placement,
} from "@/shared/chat/appearance";
import { builtinByUrl } from "@/utils/builtinWallpapers";
import { builtinImages } from "./presets";
import type { AppearanceIR } from "./compile";
import { resolveCssResources } from "./cssResources";

export type AssetOwner = Pick<
  ChatAgent,
  | "id"
  | "assets"
  | "assetGroups"
  | "shortId"
  | "name"
  | "displayName"
  | "icon"
  | "richTextStyleOptions"
  | "userProfileId"
  | "chatAppearance"
>;
export interface AppearanceSession {
  ir: ComputedRef<AppearanceIR>;
  preview?: boolean;
  generationNode?: () => string | undefined;
  previewImages?: Record<string, string>;
  agent: () => AssetOwner | undefined;
  activity: () => Activity;
  interactions?: () => readonly Interaction[];
  detached: boolean;
  dark?: () => boolean;
  edit?: {
    selected: () => string;
    measure: (width: number) => void;
    pick: (key: string) => void;
    adjust: (key: string, patch: Partial<Placement>) => void;
    target: () => string;
    variant: () => import("@/shared/chat/appearance").Condition | "";
  };
}
export const sessionKey: InjectionKey<ReturnType<typeof provideAppearance>> =
  Symbol.for("aiohub.chat-appearance");
export type AppearanceInteractionSources = Partial<
  Record<Interaction, () => boolean>
>;
const interactionAttributes = {
  readingHistory: "data-reading-history",
  inputFocused: "data-input-focused",
  hasDraft: "data-has-draft",
  hasAttachments: "data-has-attachments",
  dragging: "data-dragging",
  waitingApproval: "data-waiting-approval",
} as const satisfies Record<Interaction, string>;
const interactionKeys = Object.keys(interactionAttributes) as Interaction[];

export function useAppearanceInteractions(
  sources: AppearanceInteractionSources
) {
  inject(sessionKey, null)?.bindInteractions(sources);
}

let nextId = 0;
export function provideAppearance(session: AppearanceSession) {
  const id = `appearance-${++nextId}`;
  const { isDark } = useTheme();
  const directory = shallowRef(getCachedAppDataDir());
  if (!directory.value)
    void initAgentAssetCache()
      .then(() => (directory.value = getCachedAppDataDir()))
      .catch(() => {
        /* 资产缓存已记录错误 */
      });
  const catalogs = useLibraryCatalogCache();
  const external = shallowRef(new Map<string, ChatAgent | null>());
  const requested = new Set<string>();
  watchEffect(() => {
    void catalogs.revision.value;
    requested.clear();
    external.value = new Map();
  });
  function externalOwner(code: string, id?: string) {
    const key = id ? "id:" + id : code;
    const owner = external.value.get(key);
    if (owner !== undefined || requested.has(key)) return owner;
    requested.add(key);
    const version = catalogs.revision.value;
    void catalogs.owners().then(async (owners) => {
      const found = owners.filter((o) =>
        id ? o.id === id : o.shortId === code
      );
      const result =
        found.length === 1 ? await catalogs.catalog(found[0].id) : null;
      if (catalogs.revision.value === version)
        external.value = new Map(external.value).set(key, result);
    });
  }
  function resolve(ref: string, binding?: AppearanceWallpaper["binding"]) {
    if (!ref || typeof ref !== "string") return;
    if (Object.hasOwn(builtinImages, ref)) return builtinImages[ref].url;
    // Agent samples can only display the image bytes authorized for this job.
    if (session.previewImages)
      return Object.hasOwn(session.previewImages, ref)
        ? session.previewImages[ref]
        : undefined;
    const filename =
      /^preset:\/\/local\/([\w-]+\.(?:png|jpe?g|avif|webp|gif))$/i.exec(
        ref
      )?.[1];
    if (filename && directory.value)
      return convertFileSrc(`${directory.value}/chat-appearance/${filename}`);
    if (!isAssetReference(ref)) return;
    const code = parseLibraryAssetRef(ref)?.namespace;
    const local = session.agent();
    const agent = binding
      ? externalOwner("", binding.agentId)
      : code && code !== "self" && code !== local?.shortId
        ? externalOwner(code)
        : local;
    if (!agent) return;
    const asset = binding
      ? agent.assets?.find((entry) => entry.entryId === binding.entryId)
      : resolveAgentAssetRef(ref, agent);
    if (asset?.type !== "image") return;
    if (!directory.value && !asset.path.startsWith("/agent-presets/")) return;
    return buildAgentAssetUrlSync(asset, agent) ?? undefined;
  }
  const wallpaper = computed(() => {
    const { source, opacity, binding } = session.ir.value.wallpaper;
    if (source === "global" || source === "solid" || source === "snow")
      return { kind: source } as const;
    const url = builtinByUrl.get(source)?.url ?? resolve(source, binding);
    if (!url) return { kind: "global" } as const;
    return {
      kind: "image",
      url,
      opacity: Math.max(0, Math.min(100, opacity ?? 80)) / 100,
    } as const;
  });
  const context = {
    wallpaper,
    ...session,
    resolve,
    dark: session.dark ?? (() => isDark.value),
  };
  const localInteractions = shallowReactive<AppearanceInteractionSources>({});
  function bindInteractions(sources: AppearanceInteractionSources) {
    const keys = interactionKeys.filter((key) => sources[key]);
    for (const key of keys) localInteractions[key] = sources[key];
    onScopeDispose(() => {
      for (const key of keys) {
        if (localInteractions[key] === sources[key])
          delete localInteractions[key];
      }
    });
  }
  const activeInteractions = computed<Interaction[]>(() => {
    const simulated = session.interactions?.();
    return interactionKeys.filter(
      (key) => simulated?.includes(key) || localInteractions[key]?.()
    );
  });
  const interactionAttrs = computed(() =>
    Object.fromEntries(
      activeInteractions.value.map((key) => [interactionAttributes[key], true])
    )
  );

  // 各份源码独立解析。未闭合的大括号只影响本段；应用和其他预览在作用域外。
  const style = document.createElement("style");
  style.dataset.appearanceStyle = id;
  document.head.appendChild(style);
  onScopeDispose(() => style.remove());
  // 只在源码或素材地址改变时重建样式表。拖动图层、切换状态时复用解析结果。
  const markdownRule = computed(() => {
    const entries = Object.entries(session.ir.value.markdownVariables);
    if (!entries.length) return "";
    const declarations = document.createElement("div").style;
    for (const [name, value] of entries) declarations.setProperty(name, value);
    return `:where(.chat-message-content) { ${declarations.cssText} }`;
  });
  const sources = computed<string[]>((prev) => {
    const next = markdownRule.value
      ? [markdownRule.value, ...session.ir.value.styles]
      : session.ir.value.styles;
    return prev &&
      prev.length === next.length &&
      next.every((css, i) => prev[i] === css)
      ? prev
      : next;
  });
  watchEffect(() => {
    const root = `[data-appearance="${id}"]`;
    const blocks = sources.value.map((css) => {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(resolveCssResources(css, resolve));
      return Array.from(sheet.cssRules, (rule) => rule.cssText).join("\n");
    });
    // @scope 内的普通选择器只匹配作用域后代。将边界放在宿主外一层，
    // 使 .chat-root、分离的 .chat-input 自身也能命中；同级元素和嵌套预览在边界外。
    style.textContent = blocks.length
      ? `@scope (:has(> ${root})) to (:scope > :not(${root}), [data-appearance]:not(${root}), .el-overlay) {\n${blocks.join("\n")}\n}`
      : "";
  });
  const result = {
    ...context,
    bindInteractions,
    interactions: () => activeInteractions.value,
    interactionAttrs,
    get detached() {
      return session.detached;
    },
    attrs: computed(() => ({
      "data-appearance": id,
      "data-chat-wallpaper": wallpaper.value.kind,
      "data-activity": session.activity(),
      ...interactionAttrs.value,
      style: session.ir.value.variables,
    })),
  };
  provide(sessionKey, result);
  return result;
}
