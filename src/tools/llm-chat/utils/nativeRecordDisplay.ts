// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { parseNativeArguments } from "@/shared/chat/native-tool-history";
import { resolveDailyNoteDisplay } from "@/tools/rich-text-renderer/utils/vcpDailyNote";

export { nativeRecordKind } from "@/shared/chat/tool-display";

interface ArgumentsPreview {
  fields: Record<string, unknown>;
  complete: boolean;
  partialField?: string;
}

function visiblePrefix(value: string) {
  return value.replace(/[\uD800-\uDBFF]$/, "");
}

// Decode only whole JSON escapes. A closing quote, even before the object
// closes, distinguishes an intentional empty replacement from the next chunk.
function readString(raw: string, start: number) {
  const part = /[^"\\\x00-\x1f]+|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4})/gy;
  part.lastIndex = start + 1;
  let end = part.lastIndex;
  while (part.test(raw)) end = part.lastIndex;
  const closed = raw[end] === '"';
  const value: string = JSON.parse(raw.slice(start, end) + '"');
  return {
    value: closed ? value : visiblePrefix(value),
    end: closed ? end + 1 : end,
    closed,
  };
}

function endOfValue(raw: string, start: number) {
  // Skip nested values as a unit so their keys can never become record fields.
  let depth = 0;
  for (let i = start; i < raw.length; i++) {
    const c = raw[i];
    if (c === '"') {
      const token = readString(raw, i);
      if (!token.closed) return raw.length;
      i = token.end - 1;
    } else if (c === "[" || c === "{") depth++;
    else if (c === "]" || c === "}") {
      if (!depth) return i;
      if (!--depth) return i + 1;
    } else if (!depth && (c === "," || /\s/.test(c))) return i;
  }
  return raw.length;
}

export function readRecordArguments(
  raw: string,
  pathBased = false,
  fields?: Record<string, unknown>,
  activeField?: string
): ArgumentsPreview {
  if (pathBased) {
    // Gemini also uses argumentPreview for one-shot calls containing full JSON.
    if (!activeField && raw.trimStart().startsWith("{")) {
      const parsed = parseNativeArguments(raw);
      if (parsed) return { fields: parsed, complete: true };
    }
    const value = activeField && fields?.[activeField];
    const visible = typeof value === "string" ? visiblePrefix(value) : value;
    return {
      fields:
        activeField && value !== visible
          ? { ...fields, [activeField]: visible }
          : (fields ?? {}),
      complete:
        fields !== undefined && !activeField && Object.keys(fields).length > 0,
      partialField: activeField,
    };
  }
  const parsed = parseNativeArguments(raw);
  if (parsed) return { fields: parsed, complete: true };
  const result: ArgumentsPreview = {
    fields: Object.create(null),
    complete: false,
  };
  const spaces = /[ \n\r\t]*/y;
  const skip = (i: number) => {
    spaces.lastIndex = i;
    spaces.test(raw);
    return spaces.lastIndex;
  };
  let i = skip(0);
  if (raw[i++] !== "{") return result;
  i = skip(i);
  while (raw[i] === '"') {
    const key = readString(raw, i);
    const colon = skip(key.end);
    if (!key.closed || raw[colon] !== ":") break;
    i = skip(colon + 1);
    if (raw[i] === '"') {
      const token = readString(raw, i);
      result.fields[key.value] = token.value;
      if (!token.closed) {
        result.partialField = key.value;
        break;
      }
      i = token.end;
    } else {
      const end = endOfValue(raw, i);
      try {
        result.fields[key.value] = JSON.parse(raw.slice(i, end));
      } catch {
        // Tags are the only list fields in these methods. Preserve each
        // readable tag while its list is open, including a partial last tag.
        if (raw[i] === "[" && ["tags", "replaceTags"].includes(key.value)) {
          const tags: string[] = [];
          let item = skip(i + 1);
          while (raw[item] === '"') {
            const token = readString(raw, item);
            if (token.value || token.closed) tags.push(token.value);
            if (!token.closed) {
              result.partialField = key.value;
              break;
            }
            const comma = skip(token.end);
            if (raw[comma] !== ",") break;
            item = skip(comma + 1);
          }
          if (tags.length) result.fields[key.value] = tags;
        }
        break;
      }
      i = end;
    }
    i = skip(i);
    if (raw[i++] !== ",") break;
    i = skip(i);
  }
  return result;
}

export interface RecordField {
  key: string;
  text: string;
  label?: string;
  empty?: string;
}

export function projectRecordFields(
  kind: "diary" | "recall",
  method: string,
  preview: ArgumentsPreview
) {
  const { fields } = preview;
  const body: RecordField[] = [];
  const meta: RecordField[] = [];
  let title: RecordField | undefined;
  let date: RecordField | undefined;
  let tag: RecordField | undefined;
  let fileName: string | undefined;
  const addBody = (
    key: string,
    value: unknown,
    label?: string,
    empty?: string
  ) => {
    if (typeof value === "string")
      body.push({ key, text: value, label, empty });
  };
  if (kind === "diary") {
    const strings = Object.fromEntries(
      Object.entries(fields)
        .filter((pair): pair is [string, string] => typeof pair[1] === "string")
        .map(([key, value]) => [key.toLowerCase(), value])
    );
    const note = resolveDailyNoteDisplay({
      tool_name: "DailyNote",
      command: method,
      args: strings,
    })!;
    if (method === "update") {
      // DailyNote 自动命名的文件把日期放到卡头，悬停仍可查看完整文件名。
      const stamped = /^(\d{4}-\d\d-\d\d)-\d\d_\d\d_\d\d-(.+)\.txt$/i.exec(
        note.title
      );
      if (stamped) {
        fileName = note.title;
        date = { key: "date", text: stamped[1] };
      }
      const name = stamped?.[2] || note.title || note.folder || note.author;
      title = {
        key: "filename",
        text: name ? `更新日记 · ${name}` : "更新日记",
      };
    } else if (note.title) title = { key: "filename", text: note.title };
    if (note.date) date = { key: "date", text: note.date };
    if (note.author) {
      const key = ["valet", "valetname", "maid", "maidname"].find(
        (key) => strings[key] === note.author
      )!;
      meta.push({ key, text: note.author, label: "署名" });
    }
    if (note.folder)
      meta.push({ key: "folder", text: note.folder, label: "目录" });
    if (note.tag) tag = { key: "tag", text: note.tag, label: "标签" };
    if (method === "create") addBody("content", strings.content);
    else {
      addBody("target", strings.target, "原文", "原文为空");
      addBody("replace", strings.replace, "替换为", "删除这段内容");
    }
  } else {
    if (typeof fields.key === "string" && fields.key)
      title = { key: "key", text: fields.key };
    const addMeta = (key: string, label: string) => {
      const value = fields[key];
      let text: string;
      if (
        Array.isArray(value) &&
        value.every((item) => typeof item === "string")
      )
        text = value.join("、") || "无";
      else if (typeof value === "boolean") text = value ? "是" : "否";
      else if (typeof value === "number" || typeof value === "string")
        text = String(value);
      else return;
      meta.push({ key, label, text });
    };
    addMeta("recallName", "思绪集");
    if (!fields.recallName) addMeta("recallId", "思绪集");
    if (!title) addMeta("entryId", "条目");
    if (method === "upsertEntry") {
      addBody("content", fields.content);
      addMeta("tags", "标签");
      addMeta("priority", "优先级");
      addMeta("enabled", "启用");
    } else {
      addBody("targetContent", fields.targetContent, "原文");
      addBody("replaceWith", fields.replaceWith, "替换为", "删除这段内容");
      addBody("replaceContent", fields.replaceContent, "替换全文", "清空正文");
      addMeta("replaceKey", "新标题");
      addMeta("replaceTags", "新标签");
      addMeta("replacePriority", "新优先级");
    }
  }
  return { title, fileName, date, meta, body, tag };
}
