// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import type { RichTextRendererStyleOptions } from "../rich-text/types";
export const snowImages = {
  mountains: "preset://chat-snow/snow-mountains.svg",
  bank: "preset://chat-snow/snowbank.svg",
  owl: "preset://chat-snow/snow-owl.svg",
  man: "preset://chat-snow/snowman.svg",
  hat: "preset://chat-snow/snow-hat.svg",
} as const;

export const slots = {
  "shell.rail.bottom": "模块栏 · 底部",
  "root.background": "工作区 · 背景",
  "root.foreground": "工作区 · 前景",
  "nav.background": "左侧导航 · 背景",
  "nav.top": "左侧导航 · 上沿",
  "nav.bottom": "左侧导航 · 下沿",
  "nav.foreground": "左侧导航 · 前景",
  "area.background": "对话区 · 背景",
  "area.foreground": "对话区 · 前景",
  "topbar.background": "顶栏 · 背景",
  "topbar.foreground": "顶栏 · 前景",
  "transcript.background": "消息视口 · 背景",
  "transcript.foreground": "消息视口 · 前景",
  "input.background": "输入框 · 背景",
  "input.top": "输入框 · 上沿",
  "input.foreground": "输入框 · 前景",
  "pane.background": "右侧功能区 · 背景",
  "pane.top": "右侧功能区 · 上沿",
  "pane.bottom": "右侧功能区 · 下沿",
  "pane.foreground": "右侧功能区 · 前景",
  "pane.start.top": "起始页 · 上方占位",
  "pane.start.bottom": "起始页 · 下方占位",
} as const;
export type SlotId = keyof typeof slots;
export const activities = {
  idle: "待机",
  thinking: "思考",
  tool: "执行工具",
  reply: "回复",
  error: "请求失败",
} as const;
export type Activity = keyof typeof activities;
export const interactions = {
  readingHistory: "翻阅历史",
  inputFocused: "输入区聚焦",
  hasDraft: "有草稿",
  hasAttachments: "有附件",
  dragging: "拖入文件",
  waitingApproval: "等待审批",
} as const;
export type Interaction = keyof typeof interactions;
export const conditions = {
  ...activities,
  light: "浅色",
  dark: "深色",
  narrow: "窄屏",
  detached: "悬浮窗",
  railCollapsed: "模块栏折叠",
  ...interactions,
} as const;
export type Condition = keyof typeof conditions;
export interface Placement {
  visible: boolean;
  source: string;
  slot: SlotId;
  align: "left" | "center" | "right";
  vertical: "top" | "center" | "bottom";
  width: string;
  height: string;
  insetX: string;
  insetY: string;
  fit: "cover" | "contain" | "fill";
  dx: number;
  dy: number;
  scale: number;
  rotation: number;
  flip: boolean;
  opacity: number;
  fade: number;
  // 同一占位区内，多层共用其中最大的占位高度。
  extent: number;
}
export type VariantMap = Partial<Record<Condition, Partial<Placement>>>;
export type LayerPatch = Partial<Placement> & { variants?: VariantMap };
export interface Layer extends LayerPatch {
  id: string;
  name: string;
  slot: SlotId;
}
export type ThemeOption = { id: string; label: string; wallpaper?: string } & (
  | {
      type: "range";
      default: number;
      min: number;
      max: number;
      step?: number;
      unit?: string;
    }
  | { type: "color"; default: string }
  | { type: "toggle"; default: boolean }
  | { type: "select"; default: string; choices: string[] }
);
export interface Overrides {
  markdownStyle?: RichTextRendererStyleOptions;
  layers?: Record<string, LayerPatch>;
  values?: Record<string, string | number | boolean>;
}
export interface AppearanceWallpaper {
  /** global 沿用桌面；snow / solid 为内置布景，图片只保存内置壁纸或现有素材引用。 */
  source: string;
  /** 跨库选图按条目跟随改名、移组与换图。旧设置仍可按 source 读取。 */
  binding?: { agentId: string; entryId: string };
  opacity?: number;
}
export interface AppearanceProfile {
  /** 状态对应的素材地址。历史消息继续显示发送时的头像。 */
  avatars?: Partial<
    Record<
      "topbar" | "message",
      Partial<Record<Activity | Interaction, string>>
    >
  >;
  markdownStyle?: RichTextRendererStyleOptions;
  /** 省略时继承基础预设，显式选择 global 可恢复桌面壁纸。 */
  wallpaper?: AppearanceWallpaper;
  /** 角色省略时继承基础预设，desktop 显式使用桌面配色。 */
  shell?: import("../windowShell").ShellPalette | "desktop";
  id: string;
  name: string;
  /** Agent: follow 跟随全局，独立方案用 none，指定预设用其 ID。 */
  base?: string;
  byPreset?: Record<string, Overrides>;
  layers: Layer[];
  css?: string;
  options?: ThemeOption[];
  values?: Overrides["values"];
}
export interface AppearanceBook {
  activeId: string;
  profiles: AppearanceProfile[];
  /** 聊天设置中的窗口外框总开关。 */
  allowShell?: boolean;
  commonCss?: string;
  disabled?: boolean;
}

// 保留外部包的原始配置。若图层列表损坏，仍可导入角色、编辑其余字段和使用全局外观。
export function hasAppearanceProfiles(book: AppearanceBook) {
  return (
    Array.isArray(book.profiles) &&
    book.profiles.every(
      (p) =>
        p &&
        typeof p.id === "string" &&
        Array.isArray(p.layers) &&
        p.layers.every(
          (l) => l && typeof l.id === "string" && typeof l.slot === "string"
        ) &&
        (p.options === undefined ||
          (Array.isArray(p.options) &&
            p.options.every((o) => o && typeof o.id === "string")))
    )
  );
}
