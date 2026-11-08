// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { JsonValue } from "./tools";

export type PluginChatSettingComponent =
  | "ElInput"
  | "ElInputNumber"
  | "ElSwitch"
  | "ElSlider"
  | "ElSelect"
  | "ElRadioGroup"
  | "SliderWithInput";
export interface PluginChatSettingItem {
  id: string;
  label: string;
  component: PluginChatSettingComponent;
  /** Relative field path, or the full plugins.<context.pluginId> path. */
  modelPath: string;
  hint?: string;
  keywords?: string;
  layout?: "inline" | "block";
  defaultValue?: JsonValue;
  props?: Record<string, JsonValue>;
  options?: Array<{
    label: string;
    value: string | number | boolean;
    description?: string;
    tags?: string[];
  }>;
  visibleWhen?: { path: string; equals: JsonValue };
  groupCollapsible?: { name: string; title: string };
}
export interface PluginChatSettingsSection {
  title: string;
  /** Window-resolved icon name; unknown names use the standard settings icon. */
  icon?: string;
  items: PluginChatSettingItem[];
}
export interface PluginChatSettingsContribution {
  pluginId: string;
  pluginName: string;
  sections: PluginChatSettingsSection[];
}
export class PluginChatSettingsError extends Error {
  readonly code = "PLUGIN_CHAT_SETTINGS_INVALID";
}
function invalid(
  message = "聊天设置需使用内置控件与 JSON 数据，请更新插件声明"
): never {
  throw new PluginChatSettingsError(message);
}
const text = (value: unknown, max: number, required = false): value is string =>
  typeof value === "string" &&
  value.length <= max &&
  (!required || !!value.trim()) &&
  !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value);
const key = (value: unknown): value is string =>
  text(value, 160, true) && /^[a-zA-Z0-9_.:-]+$/.test(value);
function data(value: unknown, depth = 0): void {
  if (depth > 32) invalid();
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  )
    return;
  if (Array.isArray(value)) {
    for (const item of value) data(item, depth + 1);
    return;
  }
  if (
    !value ||
    typeof value !== "object" ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  )
    invalid();
  for (const [k, v] of Object.entries(value)) {
    if (["__proto__", "prototype", "constructor"].includes(k)) invalid();
    data(v, depth + 1);
  }
}
function object(
  value: unknown,
  allowed: string[]
): asserts value is Record<string, any> {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
    Object.keys(value).some((k) => !allowed.includes(k))
  )
    invalid();
}
export function pluginChatSettingPath(pluginId: string, value: unknown) {
  if (!text(value, 512, true))
    invalid("聊天设置字段路径无效，请使用插件自己的字段路径");
  const prefix = "plugins[" + JSON.stringify(pluginId) + "].";
  const dotPrefix = "plugins." + pluginId + ".";
  const relative = value.startsWith(prefix)
    ? value.slice(prefix.length)
    : value.startsWith("plugins.")
      ? value.startsWith(dotPrefix)
        ? value.slice(dotPrefix.length)
        : ""
      : value.startsWith("plugins[")
        ? ""
        : value;
  if (
    !relative ||
    relative
      .split(".")
      .some(
        (part) =>
          !/^[a-zA-Z0-9_-]+$/.test(part) ||
          ["__proto__", "prototype", "constructor"].includes(part)
      )
  )
    invalid("聊天设置字段需位于当前插件的配置命名空间");
  return prefix + relative;
}
export function normalizePluginChatSetting(
  pluginId: string,
  value: unknown
): PluginChatSettingItem {
  object(value, [
    "id",
    "label",
    "component",
    "modelPath",
    "hint",
    "keywords",
    "layout",
    "defaultValue",
    "props",
    "options",
    "visibleWhen",
    "groupCollapsible",
  ]);
  if (
    !key(value.id) ||
    !text(value.label, 256, true) ||
    ![
      "ElInput",
      "ElInputNumber",
      "ElSwitch",
      "ElSlider",
      "ElSelect",
      "ElRadioGroup",
      "SliderWithInput",
    ].includes(value.component)
  )
    invalid();
  for (const field of ["hint", "keywords"])
    if (value[field] !== undefined && !text(value[field], 4096)) invalid();
  if (value.layout !== undefined && !["inline", "block"].includes(value.layout))
    invalid();
  if (value.props !== undefined) {
    if (
      !value.props ||
      typeof value.props !== "object" ||
      Array.isArray(value.props)
    )
      invalid();
    const reserved = new Set([
      "innerhtml",
      "textcontent",
      "modelvalue",
      "model-value",
      "ref",
      "is",
      "key",
      "style",
      "class",
    ]);
    for (const name of Object.keys(value.props))
      if (/^on/i.test(name) || reserved.has(name.toLowerCase()))
        invalid("聊天设置控件属性含回调或渲染入口，请使用静态数据属性");
  }
  if (value.options !== undefined) {
    if (!Array.isArray(value.options) || value.options.length > 256) invalid();
    for (const option of value.options) {
      object(option, ["label", "value", "description", "tags"]);
      if (
        !text(option.label, 256, true) ||
        !["string", "number", "boolean"].includes(typeof option.value) ||
        (option.description !== undefined && !text(option.description, 4096)) ||
        (option.tags !== undefined &&
          (!Array.isArray(option.tags) ||
            option.tags.length > 16 ||
            option.tags.some((v: unknown) => !text(v, 128))))
      )
        invalid();
    }
  }
  if (value.visibleWhen !== undefined) {
    object(value.visibleWhen, ["path", "equals"]);
    if (!Object.prototype.hasOwnProperty.call(value.visibleWhen, "equals"))
      invalid();
    pluginChatSettingPath(pluginId, value.visibleWhen.path);
  }
  if (value.groupCollapsible !== undefined) {
    object(value.groupCollapsible, ["name", "title"]);
    if (
      !key(value.groupCollapsible.name) ||
      !text(value.groupCollapsible.title, 256, true)
    )
      invalid();
  }
  data(value);
  const result = structuredClone(value) as PluginChatSettingItem;
  // These controls need the block renderer to create options / paired inputs.
  if (
    ["ElSelect", "ElRadioGroup", "SliderWithInput"].includes(result.component)
  )
    result.layout = "block";
  result.modelPath = pluginChatSettingPath(pluginId, result.modelPath);
  if (result.visibleWhen)
    result.visibleWhen.path = pluginChatSettingPath(
      pluginId,
      result.visibleWhen.path
    );
  return result;
}
export function normalizePluginChatSettings(
  pluginId: string,
  value: unknown
): PluginChatSettingsSection[] {
  if (!Array.isArray(value) || value.length > 16)
    invalid("聊天设置分区数量超过限制，请精简声明");
  const titles = new Set(),
    ids = new Set();
  const sections = value.map((section) => {
    object(section, ["title", "icon", "items"]);
    if (
      !text(section.title, 256, true) ||
      titles.has(section.title) ||
      !Array.isArray(section.items) ||
      (section.icon !== undefined && !text(section.icon, 128))
    )
      invalid();
    titles.add(section.title);
    const items = section.items.map((item: unknown) => {
      const parsed = normalizePluginChatSetting(pluginId, item);
      if (ids.has(parsed.id))
        invalid("同一插件的聊天设置项标识重复，请使用唯一标识");
      ids.add(parsed.id);
      return parsed;
    });
    return {
      title: section.title,
      ...(section.icon === undefined ? {} : { icon: section.icon }),
      items,
    };
  });
  if (
    ids.size > 128 ||
    new TextEncoder().encode(JSON.stringify(sections)).byteLength > 256 * 1024
  )
    invalid("聊天设置声明过大，请精简分区与字段");
  return sections;
}
/** One registry per plugin generation; declarations update atomically before publication. */
export class PluginChatSettingsRegistry {
  private sections: PluginChatSettingsSection[] = [];
  constructor(
    private pluginId: string,
    private changed: () => void
  ) {}
  snapshot() {
    return structuredClone(this.sections);
  }
  private commit(sections: unknown) {
    this.sections = normalizePluginChatSettings(this.pluginId, sections);
    this.changed();
  }
  registerSection(section: PluginChatSettingsSection) {
    const next = this.snapshot(),
      at = next.findIndex((s) => s.title === section?.title);
    if (at < 0) next.push(section);
    else next[at] = section;
    this.commit(next);
  }
  registerItem(title: string, item: PluginChatSettingItem) {
    const next = this.snapshot();
    let section = next.find((s) => s.title === title);
    if (!section) next.push((section = { title, items: [] }));
    const at = section.items.findIndex((i) => i.id === item?.id);
    if (at < 0) section.items.push(item);
    else section.items[at] = item;
    this.commit(next);
  }
  unregisterSection(title: string) {
    this.commit(this.sections.filter((s) => s.title !== title));
  }
  unregisterItem(title: string, id: string) {
    this.commit(
      this.sections.map((s) =>
        s.title === title
          ? { ...s, items: s.items.filter((i) => i.id !== id) }
          : s
      )
    );
  }
}

/** Defaults are request snapshots; persisted values and unrelated plugin namespaces remain intact. */
export function applyPluginChatDefaults<
  T extends { plugins?: Record<string, any> },
>(
  settings: T,
  contributions: Array<{
    pluginId: string;
    sections: PluginChatSettingsSection[];
  }>
): T {
  const result = structuredClone(settings);
  for (const contribution of contributions)
    for (const section of contribution.sections)
      for (const item of section.items) {
        if (item.defaultValue === undefined) continue;
        const prefix =
          "plugins[" + JSON.stringify(contribution.pluginId) + "].";
        const fields = pluginChatSettingPath(
          contribution.pluginId,
          item.modelPath
        )
          .slice(prefix.length)
          .split(".");
        const plain = (value: unknown): value is Record<string, any> =>
          !!value &&
          typeof value === "object" &&
          !Array.isArray(value) &&
          [Object.prototype, null].includes(Object.getPrototypeOf(value));
        result.plugins ??= {};
        if (!plain(result.plugins))
          invalid("插件聊天配置结构无效，请重新保存聊天设置");
        let target = result.plugins;
        for (const field of [contribution.pluginId, ...fields.slice(0, -1)]) {
          if (
            !Object.prototype.hasOwnProperty.call(target, field) ||
            target[field] === undefined
          )
            Object.defineProperty(target, field, {
              value: {},
              writable: true,
              enumerable: true,
              configurable: true,
            });
          if (!plain(target[field]))
            invalid("插件聊天配置结构无效，请重新保存聊天设置");
          target = target[field];
        }
        const field = fields[fields.length - 1];
        if (
          !Object.prototype.hasOwnProperty.call(target, field) ||
          target[field] === undefined
        )
          target[field] = structuredClone(item.defaultValue);
      }
  return result;
}
