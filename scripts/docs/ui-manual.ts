// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolDefinition } from "../../src/presentation/tool-definition";
import type {
  SettingItem,
  SettingOption,
} from "../../src/types/settings-renderer";
import type {
  SettingsGroup,
  SettingsPage,
} from "../../src/config/settings-navigation";
import { settingsLocation } from "../../src/config/settings-navigation";
import { manualLocationHref } from "../../src/shared/manual/types";
import type { ManualOperationMap } from "../../src/shared/manual/types";
import {
  compileOperationMap,
  operationMapHtml,
  operationMapMarkdown,
} from "./operation-map";
import { progressiveManual } from "./progressive-manual";

export interface ToolManualSource {
  definition: ToolDefinition;
  source: string;
  settingsSchema?: SettingItem[];
  operationMap?: ManualOperationMap;
}

/** Read declarations only: dynamic UI callbacks require an actual runtime context. */
export function describeSetting(item: SettingItem) {
  const props = typeof item.props === "object" ? item.props : undefined;
  const options = Array.isArray(item.options)
    ? item.options
    : Array.isArray(props?.options)
      ? (props.options as SettingOption[])
      : undefined;
  return {
    id: item.id,
    label: item.label,
    modelPath: item.modelPath,
    hint: item.hint,
    keywords: item.keywords,
    component: typeof item.component === "string" ? item.component : undefined,
    defaultValue:
      typeof item.defaultValue === "function" ? undefined : item.defaultValue,
    options: options?.map(({ label, value, description }) => ({
      label,
      value,
      description,
    })),
    range: props
      ? Object.fromEntries(
          ["min", "max", "step"].flatMap((key) =>
            typeof props[key] === "number" ? [[key, props[key]]] : []
          )
        )
      : undefined,
    dynamic: {
      visibility: typeof item.visible === "function",
      options: typeof item.options === "function",
      props: typeof item.props === "function",
    },
    manual: item.manual,
  };
}

export function createUiManual(
  appVersion: string,
  sources: ToolManualSource[],
  groups: SettingsGroup[],
  pages: SettingsPage[]
) {
  const tools = [...sources]
    .sort((a, b) => a.definition.id.localeCompare(b.definition.id, "en"))
    .map(({ definition, source, settingsSchema, operationMap }) => ({
      ...definition,
      ...(operationMap
        ? { manual: { ...definition.manual, operationMap } }
        : {}),
      source,
      runMode: definition.runMode ?? "main-only",
      settings: (settingsSchema ?? []).map(describeSetting),
    }));
  const settings = groups.flatMap((group) =>
    group.pageIds.map((id) => {
      const page = pages.find((page) => page.id === id);
      if (!page) throw new Error(`设置分组 ${group.id} 引用了未知页面 ${id}`);
      return {
        ...page,
        group: group.title,
        location: settingsLocation(page.id),
      };
    })
  );
  const sourceCatalog = { schemaVersion: 1, appVersion, tools, settings };
  const artifacts: Record<string, string> = {};
  const preamble = `应用版本：${appVersion}。本资料由当前版本的界面和配置声明生成；实际可用状态随工具启用情况、宿主和当前配置变化。`;
  // Keep text literal when read as Markdown; labels may contain punctuation or HTML hints.
  const text = (value: string) =>
    value.replace(/\r?\n/g, " ").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const documents = (paths?: string[]) =>
    paths?.length
      ? ["", "相关手册：", ...paths.map((path) => `- docs/${path}`)]
      : [];
  const destinations = (guide: ToolDefinition["manual"]) =>
    (guide?.destinations ?? []).flatMap((destination) => [
      "",
      `### ${text(destination.label)}`,
      "",
      `标识：\`${destination.id}\``,
      ...(destination.description ? ["", text(destination.description)] : []),
      ...(destination.location
        ? ["", `跳转地址：\`${manualLocationHref(destination.location)}\``]
        : []),
      ...(destination.entry
        ? ["", `操作入口：${text(destination.entry)}`]
        : []),
      ...(destination.condition
        ? ["", `使用条件：${text(destination.condition)}`]
        : []),
      ...documents(destination.documents),
    ]);
  const index = ["# AIO Hub 界面功能参考", "", preamble, "", "## 工具入口", ""];
  for (const tool of tools) {
    if (!/^[a-z0-9-]+$/.test(tool.id))
      throw new Error(`工具标识无法用作文件名：${tool.id}`);
    const path = `tools/${tool.id}.md`;
    index.push(
      `- [${text(tool.name)}](${path})：${tool.description ? `${text(tool.description)}；` : ""}\`${tool.path}\`${tool.manual?.keywords?.length ? `；关键词：${tool.manual.keywords.map(text).join("、")}` : ""}`
    );
    const lines = [
      `# ${text(tool.name)}`,
      "",
      preamble,
      "",
      `工具标识：\`${tool.id}\``,
      `页面地址：\`${tool.path}\``,
      `窗口范围：${tool.runMode === "any" ? "主窗口与分离窗口" : "主窗口"}`,
      ...(tool.description ? ["", text(tool.description)] : []),
      ...(tool.manual?.keywords?.length
        ? ["", `关键词：${tool.manual.keywords.join("、")}`]
        : []),
      ...documents(tool.manual?.documents),
      ...destinations(tool.manual),
    ];
    if (tool.manual?.operationMap) {
      const map = compileOperationMap(
        tool.id,
        tool.name,
        appVersion,
        tool.manual.operationMap
      );
      const mapPath = `operations/${tool.id}`;
      artifacts[`${mapPath}.json`] = JSON.stringify(map, null, 2) + "\n";
      artifacts[`${mapPath}.md`] = operationMapMarkdown(map);
      artifacts[`${mapPath}.html`] = operationMapHtml(map);
      const readingPath = `manual/${tool.id}`;
      for (const [path, content] of Object.entries(progressiveManual(map)))
        artifacts[`${readingPath}/${path}`] = content;
      lines.push(
        "",
        "## 操作手册",
        "",
        `[模块导航、任务与专题](../${readingPath}/index.md)`,
        "",
        `[操作目录与任务流程](../${mapPath}.md) · [交互预览](../${mapPath}.html) · [结构化数据](../${mapPath}.json)`,
        ""
      );
      index.push(
        `  - [任务与操作专题](${readingPath}/index.md) · [交互预览](${mapPath}.html)`
      );
    }
    if (tool.settings.length)
      lines.push(
        "",
        "## 工具配置",
        "",
        "以下默认值来自表单声明，用于理解界面初始显示。执行行为以领域服务及实际保存配置为准。"
      );
    for (const setting of tool.settings) {
      lines.push(
        "",
        `### ${text(setting.label)}`,
        "",
        `设置标识：\`${setting.id}\``,
        `配置字段：\`${setting.modelPath}\``,
        "",
        text(setting.hint)
      );
      if (setting.defaultValue !== undefined)
        lines.push(
          "",
          `表单默认值：\`${JSON.stringify(setting.defaultValue)}\``
        );
      if (setting.options?.length)
        lines.push(
          "",
          "可选值：",
          ...setting.options.map(
            (option) =>
              `- \`${JSON.stringify(option.value)}\`：${text(option.label)}${option.description ? `；${text(option.description)}` : ""}`
          )
        );
      if (setting.range && Object.keys(setting.range).length)
        lines.push("", `输入范围：\`${JSON.stringify(setting.range)}\``);
      if (setting.manual?.condition)
        lines.push("", `使用条件：${text(setting.manual.condition)}`);
      else if (setting.dynamic.visibility)
        lines.push("", "显示条件：由当前配置决定。");
      if (setting.dynamic.options) lines.push("", "可选值由运行时配置提供。");
      if (setting.dynamic.props)
        lines.push("", "输入控件属性由运行时配置提供。");
      if (setting.manual?.effect)
        lines.push("", `生效方式：${text(setting.manual.effect)}`);
      lines.push(...documents(setting.manual?.documents));
    }
    lines.push("", `定义来源：\`${tool.source}\``, "");
    artifacts[path] = lines.join("\n");
  }
  index.push(
    "",
    "## 应用设置",
    "",
    "[设置页面与跳转](settings.md)",
    "",
    "详细字段与关联手册见 catalog.json。",
    ""
  );
  const settingLines = ["# 应用设置导航", "", preamble];
  for (const page of settings) {
    settingLines.push(
      "",
      `## ${text(page.group)} → ${text(page.title)}`,
      "",
      `页面地址：\`${manualLocationHref(page.location)}\``,
      "",
      text(page.description),
      ...documents(page.manual?.documents),
      ...destinations(page.manual)
    );
  }
  artifacts["settings.md"] = settingLines.join("\n") + "\n";
  artifacts["index.md"] = index.join("\n");
  // Keep the application directory small; full trees remain in module artifacts.
  const catalog = {
    ...sourceCatalog,
    schemaVersion: 2,
    tools: tools.map((tool) => {
      if (!tool.manual?.operationMap) return tool;
      const { operationMap, ...guide } = tool.manual;
      return {
        ...tool,
        manual: {
          ...guide,
          operations: {
            summary: operationMap.summary,
            index: `manual/${tool.id}/index.md`,
            lookup: `manual/${tool.id}/lookup.json`,
            data: `operations/${tool.id}.json`,
          },
        },
      };
    }),
  };
  artifacts["catalog.json"] = JSON.stringify(catalog, null, 2) + "\n";
  return { catalog, sourceCatalog, artifacts };
}
