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

import type {
  MarkdownStyleOption,
  RichTextRendererStyleOptions,
} from "../../../shared/rich-text/types";

export type MarkdownElement = Exclude<
  keyof RichTextRendererStyleOptions,
  "globalEnabled"
>;
export type StyleField = Exclude<
  keyof MarkdownStyleOption,
  "enabled" | "inherit"
>;
export const fields = {
  color: ["文字颜色", "color"],
  markerColor: ["引号颜色", "marker-color"],
  markerWeight: ["引号字重", "marker-weight"],
  backgroundColor: ["背景颜色", "bg-color"],
  borderColor: ["边框颜色", "border-color"],
  hoverColor: ["悬停颜色", "hover-color"],
  headerBackground: ["表头底色", "header-bg"],
  fontFamily: ["字体", "font-family"],
  fontSize: ["字号", "font-size"],
  fontWeight: ["字重", "font-weight"],
  fontStyle: ["字形", "font-style"],
  textDecoration: ["文本装饰", "text-decoration"],
  paddingInlineStart: ["列表缩进", "indent"],
  marginBlock: ["上下间距", "margin-block"],
  borderRadius: ["圆角", "border-radius"],
  textShadow: ["文字阴影", "text-shadow"],
  boxShadow: ["外框阴影", "box-shadow"],
} as const satisfies Record<StyleField, [string, string]>;

// 属性顺序同时决定面板布局，先展示每类元素最常调的几项。
const text: StyleField[] = ["fontWeight", "fontStyle", "textDecoration"];
const paint: StyleField[] = ["backgroundColor", "borderColor", "borderRadius"];
const effects: StyleField[] = ["textShadow", "boxShadow"];
const inline: StyleField[] = ["color", ...text, ...paint, ...effects];
const block: StyleField[] = [...paint, "marginBlock", "boxShadow"];
const heading: StyleField[] = [
  "fontSize",
  "fontWeight",
  "color",
  "fontFamily",
  "marginBlock",
  "fontStyle",
  "textDecoration",
  "backgroundColor",
  "borderRadius",
  ...effects,
];
const headingLine: StyleField[] = [...heading, "borderColor"];
export const elements: Record<
  MarkdownElement,
  { label: string; fields: StyleField[] }
> = {
  paragraph: {
    label: "正文",
    fields: ["color", "marginBlock", ...text, ...paint, ...effects],
  },
  strong: { label: "粗体", fields: inline },
  em: {
    label: "斜体",
    fields: [
      "fontStyle",
      "color",
      "fontWeight",
      "textDecoration",
      ...paint,
      ...effects,
    ],
  },
  strikethrough: { label: "删除线", fields: inline },
  quote: {
    label: "对白",
    fields: [
      "color",
      "markerColor",
      "markerWeight",
      ...text,
      ...paint,
      ...effects,
    ],
  },
  link: {
    label: "链接",
    fields: [
      "color",
      "hoverColor",
      "textDecoration",
      "fontWeight",
      "fontStyle",
      ...paint,
      ...effects,
    ],
  },
  inlineCode: {
    label: "行内代码",
    fields: ["color", ...paint, ...text, ...effects],
  },
  blockquote: {
    label: "引用块",
    fields: [...paint, "color", "marginBlock", ...text, ...effects],
  },
  alert: { label: "提示块", fields: ["color", ...block] },
  list: { label: "列表", fields: ["paddingInlineStart", "marginBlock"] },
  table: { label: "表格", fields: ["headerBackground", ...block] },
  codeBlock: { label: "代码块", fields: block },
  h1: { label: "一级标题", fields: headingLine },
  h2: { label: "二级标题", fields: headingLine },
  h3: { label: "三级标题", fields: heading },
  h4: { label: "四级标题", fields: heading },
  h5: { label: "五级标题", fields: heading },
  h6: { label: "六级标题", fields: heading },
};
export const elementKeys = Object.keys(elements) as MarkdownElement[];
export function variableName(key: MarkdownElement, field: StyleField) {
  const prefix = key.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());
  return `--md-${prefix}-${fields[field][1]}`;
}

export function styleVariables(options?: RichTextRendererStyleOptions) {
  const variables: Record<string, string> = {};
  if (!options || options.globalEnabled === false) return variables;
  for (const key of elementKeys) {
    const item = options[key];
    if (!item || item.enabled === false) continue;
    for (const field of elements[key].fields) {
      const value = item[field];
      if (
        (typeof value === "string" && value.trim()) ||
        typeof value === "number"
      )
        variables[variableName(key, field)] = String(value);
    }
  }
  return variables;
}

/** 每层总开关只暂停这一层。旧角色的单项禁用继续屏蔽全局，回到主题。 */
export function mergeStyleOptions(
  globalOptions?: RichTextRendererStyleOptions,
  overrideOptions?: RichTextRendererStyleOptions
): RichTextRendererStyleOptions | undefined {
  const base =
    globalOptions?.globalEnabled === false ? undefined : globalOptions;
  const overrides =
    overrideOptions?.globalEnabled === false ? undefined : overrideOptions;
  if (!base && !overrides) return undefined;
  // 消息列表会冻结视口外的配置。逐项拷贝，避免旧快照跟着表单一起变化。
  const result: RichTextRendererStyleOptions = {};
  for (const key of elementKeys) {
    const item = overrides?.[key];
    const parent = base?.[key];
    if (!item) {
      if (parent) result[key] = { ...parent };
    } else if (item.enabled !== false)
      result[key] =
        item.inherit && parent?.enabled !== false
          ? { ...parent, ...item }
          : { ...item };
  }
  return result;
}
