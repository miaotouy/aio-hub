// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { JsonValue, ToolArguments } from "../../shared/runtime/tools";
import {
  applyExactSearchReplaceEdits,
  SearchReplaceError,
  type SearchReplaceEdit,
} from "../../shared/tools/search-replace-diff";
import { ToolRuntimeError, type ToolCallContext } from "../tools/types";

function invalid(message: string): never {
  throw new ToolRuntimeError("INVALID_ARGUMENTS", message);
}
function positive(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export function fileDiffEdits(args: ToolArguments): SearchReplaceEdit[] {
  const { edits, search, replace, startLine, replaceAll } = args;
  if (args.endLine !== undefined) invalid("行范围请填入 edits");
  if (edits !== undefined) {
    if (!Array.isArray(edits) || !edits.length)
      invalid("edits 需要至少一组替换");
    if ([search, replace, startLine, replaceAll].some((v) => v !== undefined))
      invalid("使用 edits 时请将搜索和替换参数填在各组内");
  }
  const items = edits ?? [{ search, replace, startLine, replaceAll }];
  return items.map((item, index) => {
    const fail = (message: string): never => {
      throw new ToolRuntimeError(
        "INVALID_ARGUMENTS",
        "第 " + (index + 1) + " 组：" + message,
        { editIndex: index + 1 }
      );
    };
    if (!item || typeof item !== "object" || Array.isArray(item))
      return fail("请填写替换对象");
    const { search, replace, startLine, endLine, replaceAll, occurrence } =
      item as ToolArguments;
    if (typeof replace !== "string" || /[\uD800-\uDFFF]/u.test(replace))
      return fail("replace 需要完整的 Unicode 字符串");
    if (startLine !== undefined && !positive(startLine))
      return fail("startLine 需要正整数");
    if (endLine !== undefined) {
      if (
        !positive(endLine) ||
        !startLine ||
        search !== undefined ||
        replaceAll !== undefined ||
        occurrence !== undefined
      )
        return fail("行范围请只填 startLine、endLine 和 replace");
      if (!args.expectedContentHash)
        return fail("按行编辑需先读取原文件，再传 expectedContentHash");
      return { startLine, endLine, replace };
    }
    if (typeof search !== "string" || /[\uD800-\uDFFF]/u.test(search))
      return fail("search 需要完整的 Unicode 字符串");
    if (replaceAll !== undefined && typeof replaceAll !== "boolean")
      return fail("replaceAll 需要布尔值");
    if (
      occurrence !== undefined &&
      (!positive(occurrence) || replaceAll || !args.expectedContentHash)
    )
      return fail("选择候选需指定版本和有效编号");
    return {
      search,
      replace,
      ...(startLine && { startLine }),
      ...(replaceAll && { replaceAll }),
      ...(occurrence && { occurrence }),
    };
  });
}

type Draft = {
  agentId: string;
  sessionId: string;
  method: string;
  expires: number;
  args: ToolArguments;
  choices: Map<number, number>;
  size: number;
};
const capacity = 4 * 1024 * 1024;
const lifetime = 10 * 60 * 1000;

function correctBody(body: string, edits: JsonValue) {
  if (!Array.isArray(edits) || !edits.length)
    invalid("请按草稿行号填写 draftEdits");
  const ranges = edits.map((item) => {
    if (
      !item ||
      typeof item !== "object" ||
      Array.isArray(item) ||
      !positive(item.startLine) ||
      !positive(item.endLine) ||
      typeof item.replace !== "string" ||
      /[\uD800-\uDFFF]/u.test(item.replace)
    )
      return invalid("草稿按行修正需要 startLine、endLine 和 replace");
    return {
      startLine: item.startLine,
      endLine: item.endLine,
      replace: item.replace,
    };
  });
  try {
    return applyExactSearchReplaceEdits(body, ranges).content;
  } catch (error) {
    if (error instanceof SearchReplaceError)
      invalid("草稿行号有误：" + error.message);
    throw error;
  }
}

/** Owned by one running file service. Only requests known to have failed before publishing are retained. */
export class EditDrafts {
  private entries = new Map<string, Draft>();
  private timer?: ReturnType<typeof setTimeout>;
  clear() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.entries.clear();
  }
  private prune() {
    clearTimeout(this.timer);
    const now = Date.now();
    for (const [id, draft] of this.entries) {
      if (draft.expires > now) {
        this.timer = setTimeout(() => this.prune(), draft.expires - now);
        this.timer.unref?.();
        break;
      }
      this.entries.delete(id);
    }
  }
  failure(
    context: ToolCallContext,
    method: string,
    args: ToolArguments,
    cause: SearchReplaceError | ToolRuntimeError
  ) {
    const issue = cause instanceof SearchReplaceError ? cause : undefined;
    const error = new ToolRuntimeError(
      cause.code,
      cause.message,
      cause.details
    );
    if (!context.agent || !context.chatSessionId || args.previewOnly)
      return error;
    const size = Buffer.byteLength(JSON.stringify(args));
    if (size > capacity) return error;
    this.prune();
    let total = size;
    for (const draft of this.entries.values()) total += draft.size;
    for (const [key, draft] of this.entries) {
      if (total <= capacity && this.entries.size < 32) break;
      this.entries.delete(key);
      total -= draft.size;
    }
    const ticket = crypto.randomUUID();
    const choices = new Map(
      issue?.details.ambiguities?.map((g) => [g.editIndex, g.candidates.length])
    );
    this.entries.set(ticket, {
      agentId: context.agent.id,
      sessionId: context.chatSessionId,
      method,
      args: structuredClone(args),
      choices,
      expires: Date.now() + lifetime,
      size,
    });
    this.prune();
    const hint = choices.size
      ? "每个歧义组选择一个候选，如 {editIndex:1,candidate:2}"
      : method === "apply_diff"
        ? '改原文定位用 {editIndex:1,search:"正确原文"} 或 {editIndex:1,startLine:2,endLine:3}'
        : "全文草稿为第 1 组";
    const instructions =
      "尚未写入。10 分钟内用原方法只传 ticket 和 fixes 数组。ticket=" +
      ticket +
      "。" +
      hint +
      '。改草稿用 {editIndex:1,draftEdits:[{startLine:1,endLine:1,replace:"新内容"}]}，每组新正文从第 1 行计。';
    return new ToolRuntimeError(
      error.code,
      instructions + "\n" + cause.message,
      { ...issue?.details, ticket }
    );
  }

  resolve(
    method: string,
    args: ToolArguments,
    context: ToolCallContext
  ): ToolArguments {
    const { ticket, fixes } = args;
    if (ticket === undefined && fixes === undefined) return args;
    this.prune();
    if (typeof ticket !== "string") invalid("请填写 ticket");
    const draft = this.entries.get(ticket);
    if (
      !draft ||
      draft.method !== method ||
      draft.sessionId !== context.chatSessionId ||
      draft.agentId !== context.agent?.id
    )
      throw new ToolRuntimeError(
        "EDIT_TICKET_INVALID",
        "编辑票据无效或已过期，请重新读取文件"
      );
    if (
      Object.keys(args).some((key) => key !== "ticket" && key !== "fixes") ||
      !Array.isArray(fixes) ||
      !fixes.length
    )
      invalid("重试仅传 ticket 和非空 fixes 数组");
    const resolved = structuredClone(draft.args);
    const pending = new Set(draft.choices.keys());
    const seen = new Set<number>();
    for (const fix of fixes) {
      if (
        !fix ||
        typeof fix !== "object" ||
        Array.isArray(fix) ||
        !positive(fix.editIndex) ||
        seen.has(fix.editIndex)
      )
        invalid("每组修正请填写唯一的 editIndex");
      const { editIndex, candidate, draftEdits, ...location } = fix;
      seen.add(editIndex);
      const edit =
        method === "write"
          ? editIndex === 1
            ? resolved
            : undefined
          : (resolved.edits as ToolArguments[])[editIndex - 1];
      if (!edit) invalid("草稿组号超出范围");
      const body = method === "write" ? "content" : "replace";
      if (draftEdits !== undefined)
        edit[body] = correctBody(edit[body] as string, draftEdits);
      const keys = Object.keys(location);
      if (candidate !== undefined) {
        if (
          keys.length ||
          !positive(candidate) ||
          candidate > (draft.choices.get(editIndex) ?? 0)
        )
          invalid("请按对应组的候选编号选择");
        edit.occurrence = candidate;
        pending.delete(editIndex);
      } else if (keys.length) {
        if (
          method !== "apply_diff" ||
          keys.some((key) => !["search", "startLine", "endLine"].includes(key))
        )
          invalid("只能修正原文定位或草稿行");
        if (location.endLine !== undefined || location.search !== undefined) {
          for (const key of ["search", "startLine", "endLine", "replaceAll"])
            delete edit[key];
        }
        delete edit.occurrence;
        Object.assign(edit, location);
        pending.delete(editIndex);
      } else if (draftEdits === undefined)
        invalid("请填写候选编号、原文定位或草稿行");
    }
    if (pending.size)
      invalid("请同时选择第 " + [...pending].join("、") + " 组的候选");
    if (method === "apply_diff") fileDiffEdits(resolved);
    this.entries.delete(ticket);
    return resolved;
  }
}
