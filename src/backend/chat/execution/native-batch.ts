// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolCallConfig } from "../../../shared/agents/types";
import type { ToolArguments, JsonValue } from "../../../shared/runtime/tools";
import type {
  ParsedToolRequest,
  ToolExecutionResult,
} from "../../../shared/tool-calling/types";
import {
  PATCH,
  ORCHESTRATE,
  fileActions,
} from "../../../shared/tool-calling/native-directory";
import type { NativeToolPlan } from "./native-tools";

type Dispatch = (
  request: ParsedToolRequest,
  signal: AbortSignal
) => Promise<ToolExecutionResult>;
type Change = {
  action: keyof typeof fileActions;
  path: string;
  args: ToolArguments;
  expectedPath?: string;
};
// NativeToolPlan lives for one chat generation. A newer preview supersedes the previous one.
const previews = new WeakMap<
  NativeToolPlan,
  { id: string; expires: number; changes: Change[] }
>();
type Step = {
  toolId: string;
  method: string;
  status: string;
  taskId?: unknown;
  approvalOrigin?: unknown;
};

export function isNativeBatch(request: ParsedToolRequest) {
  return (
    (request.toolId === "chat-runtime" &&
      [PATCH, ORCHESTRATE].includes(request.methodName)) ||
    request.resolveUniqueWorkflow === true
  );
}

function parseChange(input: JsonValue, index: number): Change {
  const invalid = () =>
    new Error("补丁第 " + (index + 1) + " 项格式错误，请检查动作、路径与参数");
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw invalid();
  const { action, path, ...rest } = input;
  if (typeof path !== "string" || !path.trim()) throw invalid();
  const only = (...names: string[]) =>
    Object.keys(rest).every((key) => names.includes(key));
  switch (action) {
    case "add":
      if (only("content") && typeof rest.content === "string")
        return { path, action, args: { path, content: rest.content } };
      break;
    case "update":
      if (
        only("edits", "expectedContentHash") &&
        Array.isArray(rest.edits) &&
        rest.edits.length
      )
        return { path, action, args: { path, ...rest } };
      break;
    case "move":
      if (
        only("targetPath") &&
        typeof rest.targetPath === "string" &&
        rest.targetPath.trim()
      )
        return {
          path,
          action,
          args: { mode: "move", sourcePath: path, targetPath: rest.targetPath },
        };
      break;
    case "delete":
      if (only()) return { path, action, args: { path } };
  }
  throw invalid();
}

export async function runNativeBatch(
  request: ParsedToolRequest,
  plan: NativeToolPlan,
  dispatch: Dispatch,
  parent: AbortSignal,
  config: Pick<ToolCallConfig, "parallelExecution" | "nativeOrchestration">,
  timeoutMs = 120000
): Promise<ToolExecutionResult> {
  const started = Date.now();
  const steps: Step[] = [];
  let denied = false;
  const receipt = (
    status: ToolExecutionResult["status"],
    result: string
  ): ToolExecutionResult => ({
    requestId: request.requestId,
    toolName: request.toolName,
    status,
    result,
    durationMs: Date.now() - started,
    metadata: { steps },
  });
  async function invoke(
    child: ParsedToolRequest,
    signal: AbortSignal
  ): Promise<ToolExecutionResult> {
    signal.throwIfAborted();
    if (steps.length >= 64) throw new Error("单次编排最多调用 64 次工具");
    const step: Step = {
      toolId: child.toolId,
      method: child.methodName,
      status: "executing",
    };
    steps.push(step);
    let outcome: ToolExecutionResult;
    try {
      outcome = await dispatch(child, signal);
    } catch (error) {
      step.status = "error";
      throw error;
    }
    step.status = outcome.status;
    step.taskId = outcome.metadata?.taskId;
    step.approvalOrigin = outcome.metadata?.approvalOrigin;
    if (outcome.status === "denied") denied = true;
    if (child.resolveUniqueWorkflow && outcome.status === "success") {
      const value = outcome.structuredResult as
        { workflows?: { workflow?: string }[] } | undefined;
      const workflow =
        value?.workflows?.length === 1 && value.workflows[0].workflow;
      if (workflow) {
        // The detail lookup has its own saved permission, approval and receipt.
        const details = await plan.bindChild!("comfyui:inspect_workflows", {
          workflow,
        });
        return invoke(details, signal);
      }
    }
    return outcome;
  }
  try {
    if (
      !plan.bindChild ||
      !request.nativeArgs ||
      request.validation?.isValid === false
    )
      throw new Error(request.validation?.reason || "请检查编排参数");
    parent.throwIfAborted();
    if (request.resolveUniqueWorkflow) {
      const outcome = await invoke(request, parent);
      return {
        ...receipt(outcome.status, outcome.result),
        metadata: { ...outcome.metadata, steps },
      };
    }
    if (request.methodName === PATCH) {
      const { files, preflight, planId } = request.nativeArgs;
      if (preflight !== undefined && typeof preflight !== "boolean")
        throw new Error("preflight 请选择 true 或 false");
      let changes: Change[];
      if (planId !== undefined) {
        if (files !== undefined || preflight !== undefined)
          throw new Error("提交预览请只传 planId");
        const saved = previews.get(plan);
        if (!saved || saved.id !== planId || Date.now() >= saved.expires)
          throw new Error("预览已失效，请重新预检");
        previews.delete(plan);
        changes = saved.changes;
      } else {
        if (!Array.isArray(files) || !files.length || files.length > 64)
          throw new Error("files 需要 1 至 64 个文件操作");
        changes = files.map(parseChange);
        if (
          preflight &&
          (changes.length > 32 ||
            changes.some((c) => c.action !== "update") ||
            Buffer.byteLength(request.rawBlock) > 4 * 1024 * 1024)
        )
          throw new Error(
            "预检仅接受 1 至 32 个已有文本文件的 update，参数上限 4 MiB"
          );
      }
      async function executeFiles(check: boolean) {
        const children = await Promise.all(
          changes.map(async ({ action, args, expectedPath }) => {
            const child = await plan.bindChild!(
              "aio-file-operator:" + fileActions[action],
              args
            );
            if (action !== "update") child.nativeArgs!.patchFile = true;
            if (check) child.nativeArgs!.previewOnly = true;
            if (expectedPath) child.nativeArgs!.expectedPath = expectedPath;
            return child;
          })
        );
        const results = changes.map(({ action, path, args }) => ({
          path,
          action,
          ...(action === "move" ? { targetPath: args.targetPath } : {}),
          status: "skipped",
          message: "",
        }));
        for (const [i, child] of children.entries()) {
          const item = results[i];
          try {
            const outcome = await invoke(child, parent);
            item.status =
              outcome.status === "success"
                ? check
                  ? "checked"
                  : "applied"
                : outcome.status;
            const value = outcome.structuredResult as
              | {
                  message?: string;
                  data?: {
                    contentHash?: string;
                    path?: string;
                    edits?: { matchRange: number[]; matchCount: number }[];
                  };
                }
              | undefined;
            item.message =
              outcome.status === "success" && value?.message
                ? value.message
                : outcome.result;
            const data = value?.data;
            if (check && outcome.status === "success") {
              if (!data?.path || !data.contentHash || !data.edits)
                throw new Error("缺少文件版本，请重新预检");
              if (preflight) {
                if (changes.some((change) => change.expectedPath === data.path))
                  throw new Error("同一文件请合并到一组 edits");
                changes[i].expectedPath = data.path;
                changes[i].args.expectedContentHash = data.contentHash;
                const edits = changes[i].args.edits as ToolArguments[];
                const excerpt = (text: string) =>
                  text.length > 160 ? text.slice(0, 160) + "…" : text;
                Object.assign(item, {
                  preview: data.edits.map(({ matchRange, matchCount }, j) => ({
                    matchRange,
                    matchCount,
                    ...(typeof edits[j].search === "string" && {
                      search: excerpt(edits[j].search as string),
                    }),
                    replace: excerpt(edits[j].replace as string),
                  })),
                });
              }
            } else if (data?.contentHash)
              Object.assign(item, { contentHash: data.contentHash });
          } catch (error) {
            item.status = "error";
            item.message =
              error instanceof Error ? error.message : String(error);
          }
          if (item.status !== (check ? "checked" : "applied"))
            return receipt(
              denied ? "denied" : "error",
              JSON.stringify(results)
            );
        }
        if (preflight) {
          const id = crypto.randomUUID();
          previews.set(plan, {
            id,
            changes,
            expires: Date.now() + 10 * 60 * 1000,
          });
          return receipt(
            "success",
            JSON.stringify({ planId: id, files: results })
          );
        }
        return receipt("success", JSON.stringify(results));
      }
      if (preflight) return await executeFiles(true);
      if (planId !== undefined) {
        const checked = await executeFiles(true);
        if (checked.status !== "success") return checked;
      }
      return await executeFiles(false);
    }
    if (config.nativeOrchestration !== true)
      throw new Error("角色已关闭工具编排，请重新选择工具");
    const { code } = request.nativeArgs;
    if (typeof code !== "string" || !code.trim())
      throw new Error("请提供 JavaScript 函数体 code");
    const timer = AbortSignal.timeout(timeoutMs);
    const signal = AbortSignal.any([parent, timer]);
    const { runToolScript } = await import("./tool-script");
    const result = await runToolScript(
      code,
      async (name, args) => {
        signal.throwIfAborted();
        const child = await plan.bindChild!(name, args);
        const outcome = await invoke(child, signal);
        if (outcome.status !== "success")
          throw new Error(child.toolName + "：" + outcome.result);
        return "structuredResult" in outcome
          ? outcome.structuredResult
          : outcome.result;
      },
      signal,
      config.parallelExecution
    );
    return receipt("success", result);
  } catch (error) {
    return receipt(
      denied ? "denied" : "error",
      error instanceof Error ? error.message : String(error)
    );
  }
}
