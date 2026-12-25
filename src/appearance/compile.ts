// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import {
  slots,
  type Activity,
  type AppearanceBook,
  type AppearanceProfile,
  type AppearanceWallpaper,
  type Layer,
  type Placement,
  type Condition,
  type LayerPatch,
  type ThemeOption,
} from "@/shared/chat/appearance";
import { shellPalettes, type ShellPalette } from "@/shared/windowShell";
import { styleVariables } from "@/tools/rich-text-renderer/utils/styleUtils";
import type { SidebarPortraitSettings } from "@/shared/chat/types/settings";
import { buildAgentAssetRef } from "@/shared/agents/asset-refs";
import type { ChatAgent } from "@/shared/agents/types";

export const defaults: Placement = {
  visible: true,
  source: "",
  slot: "area.background",
  align: "right",
  vertical: "bottom",
  width: "100%",
  height: "100%",
  insetX: "0px",
  insetY: "0px",
  fit: "contain",
  dx: 0,
  dy: 0,
  rotation: 0,
  scale: 100,
  flip: false,
  opacity: 100,
  fade: 0,
  extent: 48,
};
export const emptyBook = (): AppearanceBook => ({
  activeId: "none",
  profiles: [],
});
export const defaultProfile = (): AppearanceProfile => ({
  id: "default",
  name: "日常",
  base: "follow",
  layers: [],
});
export const current = (book?: AppearanceBook) =>
  book?.profiles?.find((p) => p.id === book.activeId);
export interface LayerIR {
  key: string;
  owner: string;
  inherited: boolean;
  layer: Layer;
  patch?: LayerPatch;
}
export interface AppearanceIR {
  shell?: ShellPalette;
  allowShell: boolean;
  wallpaper: AppearanceWallpaper;
  layers: LayerIR[];
  base?: AppearanceProfile;
  profile?: AppearanceProfile;
  styles: string[];
  variables: Record<string, string>;
  markdownVariables: Record<string, string>;
}
export function optionValue(option: ThemeOption, raw: unknown) {
  const value = raw ?? option.default;
  if (option.type === "toggle") return value ? "1" : "0";
  if (option.type === "range") return `${value}${option.unit ?? ""}`;
  return String(value);
}
export function compileAppearance(
  library: AppearanceBook,
  builtins: AppearanceProfile[],
  book?: AppearanceBook
): AppearanceIR {
  const profile = book?.disabled ? undefined : current(book);
  const id =
    !profile?.base || profile.base === "follow"
      ? library.activeId
      : profile.base;
  const base =
    library.disabled || id === "none"
      ? undefined
      : [...builtins, ...library.profiles].find((p) => p.id === id);
  const changes = base ? profile?.byPreset?.[base.id] : undefined;
  const variables: Record<string, string> = {};
  const layers: LayerIR[] = [];
  for (const source of [base, profile]) {
    if (!source) continue;
    const inherited = source === base;
    for (const option of source.options ?? []) {
      variables["--opt-" + option.id] = optionValue(
        option,
        (inherited ? changes?.values?.[option.id] : undefined) ??
          source.values?.[option.id]
      );
    }
    for (const layer of source.layers) {
      if (!Object.hasOwn(slots, layer.slot)) continue;
      layers.push({
        key: `${inherited ? "preset" : "agent"}:${source.id}:${layer.id}`,
        owner: source.id,
        inherited,
        layer,
        patch: inherited ? changes?.layers?.[layer.id] : undefined,
      });
    }
  }
  const styles = [
    base?.css,
    profile?.css,
    book?.disabled ? "" : book?.commonCss,
  ].filter((css): css is string => typeof css === "string" && !!css.trim());
  const palette = profile?.shell ?? base?.shell;
  const allowShell = library.allowShell !== false;
  const shell =
    allowShell &&
    typeof palette === "string" &&
    palette !== "desktop" &&
    Object.hasOwn(shellPalettes, palette)
      ? palette
      : undefined;
  const wallpaper = profile?.wallpaper ??
    base?.wallpaper ?? { source: "global" };
  return {
    profile,
    base,
    layers,
    styles,
    markdownVariables: {
      ...styleVariables(base?.markdownStyle),
      ...styleVariables(profile?.markdownStyle),
      ...styleVariables(changes?.markdownStyle),
    },
    variables,
    shell,
    allowShell,
    wallpaper,
  };
}
/** 编辑某个变体时，其他条件只改变预览，不参与写回的起始值。 */
export function editablePlacement(
  item: LayerIR,
  variant: Condition | ""
): Placement {
  const base = { ...defaults, ...item.layer, ...item.patch };
  return variant
    ? {
        ...base,
        ...item.layer.variants?.[variant],
        ...item.patch?.variants?.[variant],
      }
    : base;
}
export interface ViewContext {
  activity: Activity;
  dark: boolean;
  detached: boolean;
  width: number;
  railCollapsed?: boolean;
}
// 窗口只重新求值自己的变体，源文档与其他窗口保持独立。
export function resolveLayer(
  item: LayerIR,
  view: ViewContext,
  trace?: Partial<Record<keyof Placement, string>>
): Placement {
  const result = { ...defaults };
  function apply(patch: Partial<Placement> | undefined, origin: string) {
    if (!patch) return;
    for (const k of Object.keys(patch) as (keyof Placement)[]) {
      if (!Object.hasOwn(defaults, k) || patch[k] === undefined) continue;
      Object.assign(result, { [k]: patch[k] });
      if (trace) trace[k] = origin;
    }
  }
  apply(item.layer, item.inherited ? "基础预设" : "方案");
  apply(item.patch, "角色覆盖");
  const active: Condition[] = [view.activity, view.dark ? "dark" : "light"];
  if (view.detached) active.push("detached");
  if (view.width > 0 && view.width <= 600) active.push("narrow");
  if (result.slot === "shell.rail.bottom" && view.railCollapsed)
    active.push("railCollapsed");
  for (const name of active) {
    apply(item.layer.variants?.[name], name);
    apply(item.patch?.variants?.[name], name);
  }
  return result;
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

// 旧版只保存了侧栏的构图；有新方案后，以新方案为准（包括主动清空图层）。
export function agentBook(
  agent: Pick<ChatAgent, "chatAppearance" | "assets" | "assetGroups">,
  legacy?: SidebarPortraitSettings
): AppearanceBook {
  if (agent.chatAppearance)
    return hasAppearanceProfiles(agent.chatAppearance)
      ? agent.chatAppearance
      : emptyBook();
  const profile = defaultProfile();
  const book = { activeId: profile.id, profiles: [profile] };
  if (!legacy) return book;
  const {
    images,
    compositions,
    order,
    height,
    x,
    y,
    scale,
    align,
    vertical,
    opacity,
    fade,
  } = legacy;
  const layer: Layer = {
    id: "sidebar",
    name: "侧栏立绘",
    slot: order === "top" ? "pane.start.top" : "pane.start.bottom",
    extent: height,
    align,
    vertical,
    opacity,
    fade,
    scale,
    insetX: `${x}%`,
    insetY: `${y}%`,
    variants: {},
  };
  for (const [state, key] of Object.entries(images)) {
    const asset = agent.assets?.find(
      (a) => JSON.stringify([a.group ?? "", a.id]) === key
    );
    if (!asset) continue;
    const source = buildAgentAssetRef(asset, agent);
    if (state === "idle") {
      layer.source = source;
      continue;
    }
    const c = compositions?.[state as Exclude<Activity, "idle">];
    layer.variants![state as Activity] = c
      ? {
          source,
          align: c.align,
          vertical: c.vertical,
          scale: c.scale,
          opacity: c.opacity,
          fade: c.fade,
          insetX: `${c.x}%`,
          insetY: `${c.y}%`,
        }
      : { source };
  }
  if (!layer.source) {
    layer.visible = false;
    for (const variant of Object.values(layer.variants!))
      variant.visible = true;
  }
  if (layer.source || Object.keys(layer.variants!).length)
    profile.layers.push(layer);
  return book;
}
