// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import type { ChatSettings } from "@/shared/chat/types/settings";
import type { SettingsSection } from "./settings-types";

export const pageId = (section: SettingsSection) => section.id ?? section.title;
const categories = [
  {
    title: "聊天体验",
    pages: [
      "消息外观",
      "聊天外观",
      "工具与记录展示",
      "界面偏好",
      "聊天工作区",
      "会话管理",
      "话题命名",
      "快捷键",
      "快捷操作",
    ],
  },
  {
    title: "模型与请求",
    pages: [
      "默认模型",
      "请求设置",
      "附件发送",
      "附件转写",
      "翻译助手",
      "续写设置",
    ],
  },
  {
    title: "进阶",
    pages: [
      "渲染设置",
      "样式设置",
      "文本处理",
      "思绪设置",
      "世界书",
      "上下文管道",
      "开发者选项",
    ],
  },
];
export function groupPages(
  builtIn: SettingsSection[],
  plugins: SettingsSection[]
) {
  const remaining = new Map(builtIn.map((page) => [page.title, page]));
  const groups = categories.map(({ title, pages }) => ({
    title,
    pages: pages.flatMap((name) => {
      const page = remaining.get(name);
      remaining.delete(name);
      return page ? [page] : [];
    }),
  }));
  groups[2].pages.push(...remaining.values());
  if (plugins.length) groups.push({ title: "插件", pages: plugins });
  return groups.filter((group) => group.pages.length);
}

export function searchSettings(
  groups: ReturnType<typeof groupPages>,
  settings: ChatSettings,
  text: string
) {
  const compact = (value: string) => value.toLowerCase().replace(/\s/g, "");
  const query = compact(text);
  if (!query) return [];
  const entries = groups.flatMap((group) =>
    group.pages.flatMap((page) =>
      page.items.map((item) => ({ group: group.title, page, item }))
    )
  );
  const byId = new Map(entries.map((entry) => [entry.item.id, entry]));
  return entries
    .flatMap((entry) => {
      const { item, page, group } = entry;
      const label = item.plainText
        ? item.label
        : item.label.replace(/\s*[(（]?\{\{.*?\}\}[^)）]*[)）]?/g, "").trim();
      const path = [group, page.title, item.groupCollapsible?.title]
        .filter(Boolean)
        .join(" / ");
      const options =
        typeof item.options === "function"
          ? item.options(settings)
          : item.options;
      const direct =
        compact(label).includes(query) ||
        !!options?.some((option) => compact(option.label).includes(query));
      if (
        !direct &&
        ![path, item.keywords, item.hint].some((field) =>
          compact(field).includes(query)
        )
      )
        return [];
      let target = entry;
      const hints = new Map<string, string>();
      const visited = new Set<string>();
      while (target.item.visible && !target.item.visible(settings)) {
        if (visited.has(target.item.id)) return [];
        visited.add(target.item.id);
        const missing = target.item.prerequisites?.(settings) ?? [];
        for (const condition of missing)
          hints.set(condition.id, condition.hint);
        const next = byId.get(missing[0]?.id);
        if (!next) return [];
        target = next;
      }
      return [
        {
          label,
          path,
          hint: [...hints.values()].join("，"),
          page: pageId(target.page),
          id: target.item.id,
          direct,
        },
      ];
    })
    .sort((a, b) => Number(b.direct) - Number(a.direct));
}
