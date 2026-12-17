// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { CanvasFiles } from "./files";
import type { CanvasProjects } from "./projects";
import { canvasProjectMethods } from "./project-tool";
import type { CanvasRuntime } from "./runtime";
import { canvasRuntimeMethods, runtimeContext } from "./runtime-tool";
import { stableJson } from "../../shared/runtime/json";
import {
  assertCanvasId,
  normalizeCanvasRelativePath,
} from "../../shared/canvas/paths";
import { applySearchReplaceDiff } from "../../shared/tools/search-replace-diff";
import {
  ToolRuntimeError,
  type ToolService,
  type ToolMethod,
  type ToolCallContext,
} from "../tools/types";
import type { ToolArguments, JsonValue } from "../../shared/runtime/tools";
import type { CanvasCandidate } from "../../shared/canvas/files";
const wire = <T>(value: T): JsonValue => JSON.parse(JSON.stringify(value));
const text = (value: unknown, name: string): string => {
  if (typeof value !== "string")
    throw new ToolRuntimeError(
      "CANVAS_ARGUMENT_INVALID",
      "请提供有效的" + name
    );
  return value;
};
function identity(
  args: ToolArguments,
  context: Pick<ToolCallContext, "settings">
) {
  const id = args.canvasId ?? context.settings.canvasId;
  try {
    assertCanvasId(id);
    return id;
  } catch {
    throw new ToolRuntimeError(
      "CANVAS_BINDING_REQUIRED",
      "请绑定画布，或在调用时指定画布项目"
    );
  }
}
function draftOwner(settings: Readonly<ToolArguments>) {
  const owner = settings.canvasDraftOwner;
  return typeof owner === "string" && owner.trim() ? owner : "";
}
export function createCanvasFileTool(
  files: CanvasFiles,
  projects?: CanvasProjects,
  runtime?: CanvasRuntime,
  extraMethods: ToolMethod[] = [],
  onDraftEdit?: (runId: string) => void
): ToolService {
  const canvasIdParameter = {
    name: "canvasId",
    type: "string",
    required: false,
    description: "画布项目；省略时使用智能体的显式绑定",
  };
  const pathParameter = {
    name: "path",
    type: "string",
    required: true,
    description: "画布内的相对文件路径",
  };
  const sourceParameter = {
    name: "source",
    type: "string",
    required: false,
    description: "默认读取工作稿，传 project 读取项目原件",
  };
  const draftParameters = [
    { ...canvasIdParameter, required: true },
    { name: "draftId", type: "string", required: true },
  ];
  const expected = {
    name: "expectedRevision",
    type: "string",
    required: false,
    description: "首次修改已有文件必填。将 read_canvas_file 返回的 revision 原样填在这里；继续编辑时可用上次写入返回的 file.revision。",
  };
  const edit = async (
    method: "write_canvas_file" | "apply_canvas_diff" | "restore_candidate",
    args: ToolArguments,
    context: ToolCallContext
  ) => {
    let source: CanvasCandidate | undefined;
    if (method === "restore_candidate") {
      if (context.agent)
        throw new ToolRuntimeError(
          "CANVAS_USER_ACTION_REQUIRED",
          "请在画布恢复面板确认候选内容"
        );
      source = await files.candidate(text(args.candidateId, "候选改动"));
      if (["pending", "applied", "restored"].includes(source.status))
        throw new ToolRuntimeError(
          "CANVAS_CANDIDATE_CLOSED",
          "该候选仍在审批或已完成，请刷新状态"
        );
    }
    const canvasId = source?.canvasId ?? identity(args, context);
    const relative = normalizeCanvasRelativePath(
      source?.path ?? text(args.path, "文件路径")
    );
    if (!context.agent && typeof args.expectedRevision !== "string")
      throw new ToolRuntimeError(
        "CANVAS_REVISION_REQUIRED",
        "请先读取文件，再保存当前编辑版本"
      );
    if (
      args.expectedRevision !== undefined &&
      (typeof args.expectedRevision !== "string" ||
        !/^[a-f0-9]{64}$/.test(args.expectedRevision))
    )
      throw new ToolRuntimeError(
        "CANVAS_REVISION_INVALID",
        "文件版本无效，请重新加载文件"
      );
    const fingerprint = createHash("sha256")
      .update(stableJson({ method, args }))
      .digest("hex");
    let feedback: unknown;
    const transform = (original: string | null) => {
      if (source) return source.after;
      if (method === "write_canvas_file") return text(args.content, "文件内容");
      if (original === null)
        throw new ToolRuntimeError(
          "CANVAS_FILE_MISSING",
          "目标文件不存在，请先创建文件"
        );
      const startLine = args.start_line;
      if (
        startLine !== undefined &&
        (typeof startLine !== "number" ||
          !Number.isSafeInteger(startLine) ||
          startLine < 1)
      )
        throw new ToolRuntimeError(
          "CANVAS_LINE_INVALID",
          "搜索起始行号需要正整数"
        );
      const result = applySearchReplaceDiff(
        original,
        text(args.search, "查找内容"),
        text(args.replace, "替换内容"),
        typeof startLine === "number" ? { startLine } : {}
      );
      const { content, ...details } = result;
      feedback = details;
      return content;
    };
    const owner = draftOwner(context.settings);
    if (context.agent && owner && context.settings.reviewMode !== "step") {
      const receipt = await files.editDraft(
        {
          canvasId,
          owner,
          runId: text(context.settings.visualPreviewRunId, "对话执行标识"),
          path: relative,
          ...(typeof args.expectedRevision === "string"
            ? { expectedRevision: args.expectedRevision }
            : {}),
          ...(args.rebaseRevision !== undefined
            ? { rebaseRevision: text(args.rebaseRevision, "原件版本") }
            : {}),
        },
        transform,
        context.signal
      );
      if (receipt.draftId && context.chatGenerationId)
        onDraftEdit?.(context.chatGenerationId);
      return wire({ ...receipt, ...(feedback ? { diff: feedback } : {}) });
    }
    if (args.rebaseRevision !== undefined)
      throw new ToolRuntimeError(
        "CANVAS_ARGUMENT_INVALID",
        "仅整批审查支持重基，请检查当前审查设置"
      );
    const candidate = await files.prepare(
      {
        id: context.taskId,
        taskId: context.taskId,
        canvasId,
        path: relative,
        fingerprint,
        stepApproval: !!context.agent,
        ...(source ? { restoredFrom: source.id } : {}),
        ...(typeof args.expectedRevision === "string"
          ? { expectedRevision: args.expectedRevision }
          : {}),
      },
      transform
    );
    try {
      if (context.agent && candidate.status === "pending")
        await context.requestApproval(
          {
            kind: "tool",
            title: "写入画布文件：" + relative.slice(-150),
            details: {
              type: "canvasFileEdit",
              toolId: "web-canvas",
              method,
              canvasId,
              path: relative,
              candidateId: candidate.id,
              description:
                "批准后将按当前文件版本保存候选改动，原内容与候选内容均已保留。",
              change: {
                before: candidate.before.content?.slice(0, 2000) ?? null,
                after: candidate.after.slice(0, 2000),
                truncated:
                  (candidate.before.content?.length ?? 0) > 2000 ||
                  candidate.after.length > 2000,
              },
            },
          },
          context.signal
        );
      const receipt = await files.apply(candidate.id, context.signal);
      return wire({ ...receipt, ...(feedback ? { diff: feedback } : {}) });
    } catch (error) {
      const code = (error as { code?: string }).code;
      await files
        .settle(
          candidate.id,
          context.signal.aborted
            ? "cancelled"
            : ["APPROVAL_DENIED", "APPROVAL_TIMEOUT"].includes(code ?? "")
              ? "denied"
              : "conflict",
          error instanceof Error ? error.message : "候选改动未应用"
        )
        .catch(() => {});
      throw error;
    }
  };
  return {
    id: "web-canvas",
    name: "Web Canvas",
    description: "编辑并预览画布工作稿，交付后整批审查，或按设置逐次审批",
    defaultSettings: { canvasId: "", reviewMode: "batch" },
    settingsFields: [
      {
        name: "canvasId",
        type: "string",
        label: "绑定画布 ID",
        defaultValue: "",
      },
      {
        name: "reviewMode",
        type: "string",
        label: "画布改动审查",
        defaultValue: "batch",
        options: [
          { value: "batch", label: "整批审查" },
          { value: "step", label: "逐次审批" },
        ],
      },
      {
        name: "maxRuntimeErrors",
        type: "integer",
        label: "上下文错误数量",
        description: "0–50 条；预览错误统一保留最近记录",
        defaultValue: 10,
      },
      {
        name: "autoIncludeErrors",
        type: "boolean",
        label: "自动包含预览错误",
        defaultValue: true,
      },
    ],
    initialize: async () => {
      await files.initialize();
      await projects?.initialize();
      await runtime?.initialize();
    },
    dispose: async () => {
      try {
        try {
          await runtime?.close();
        } finally {
          await files.close();
        }
      } finally {
        await projects?.close();
      }
    },
    methods: [
      ...extraMethods,
      ...(projects ? canvasProjectMethods(projects) : []),
      ...(runtime ? canvasRuntimeMethods(runtime, identity) : []),
      {
        kind: "query",
        metadata: {
          name: "inspect_canvas_file",
          displayName: "读取编辑快照",
          agentCallable: false,
          parameters: [canvasIdParameter, pathParameter],
          returnType: "CanvasFileSnapshot",
        },
        invoke: async (args, context) =>
          wire(
            await files.read(
              identity(args, context),
              text(args.path, "文件路径")
            )
          ),
      },
      {
        kind: "query",
        metadata: {
          name: "read_canvas_file",
          displayName: "读取画布文件",
          description:
            "读取带行号的文本和 revision。修改此文件时将 revision 传给 expectedRevision。冲突时用 source=project 对照原件",
          agentCallable: true,
          parameters: [canvasIdParameter, pathParameter, sourceParameter],
          returnType: "object",
        },
        invoke: async (args, context) => {
          const canvasId = identity(args, context),
            path = text(args.path, "文件路径");
          const snapshot = context.agent
            ? await files.readForAgent(
                canvasId,
                path,
                draftOwner(context.settings),
                args.source === "project"
              )
            : await files.read(canvasId, path);
          return wire({
            ...snapshot,
            content:
              snapshot.content
                ?.split(/\r?\n/)
                .map((line, index) => `${index + 1} | ${line}`)
                .join("\n") ?? null,
          });
        },
      },
      {
        kind: "query",
        metadata: {
          name: "canvas_file_state",
          displayName: "读取画布文件状态",
          agentCallable: false,
          parameters: [canvasIdParameter, sourceParameter],
          returnType: "CanvasFileState",
        },
        invoke: async (args, context) =>
          wire(
            await files.state(
              identity(args, context),
              args.source === "project" ? "project" : "draft"
            )
          ),
      },
      {
        kind: "query",
        metadata: {
          name: "read_canvas_draft",
          displayName: "查看工作稿差异",
          agentCallable: false,
          parameters: draftParameters,
          returnType: "CanvasDraft",
        },
        invoke: async (args, context) =>
          wire(
            await files.readDraft(
              identity(args, context),
              text(args.draftId, "工作稿")
            )
          ),
      },
      ...["accept_canvas_draft", "discard_canvas_draft"].map(
        (name): ToolMethod => ({
          completionBound: true,
          timeoutPolicy: "domain",
          metadata: {
            name,
            displayName:
              name === "accept_canvas_draft" ? "接受全部改动" : "放弃工作稿",
            agentCallable: false,
            parameters: [
              ...draftParameters,
              {
                ...expected,
                required: true,
                description: "当前审查的工作稿版本",
              },
            ],
            returnType:
              name === "accept_canvas_draft"
                ? "CanvasProjectReceipt"
                : "object",
          },
          summarizeRequest: () => null,
          invoke: async (args, context) => {
            if (context.agent)
              throw new ToolRuntimeError(
                "CANVAS_USER_ACTION_REQUIRED",
                "请在画布中确认工作稿"
              );
            const input = {
              canvasId: identity(args, context),
              draftId: text(args.draftId, "工作稿"),
              expectedRevision: text(args.expectedRevision, "工作稿版本"),
            };
            if (name === "discard_canvas_draft")
              return wire(await files.discardDraft(input));
            if (!projects)
              throw new ToolRuntimeError(
                "CANVAS_PROJECT_UNAVAILABLE",
                "画布项目服务暂时不可用"
              );
            return wire(
              await projects.acceptDraft(context.taskId, input, context.signal)
            );
          },
        })
      ),
      {
        kind: "query",
        metadata: {
          name: "read_candidate",
          displayName: "读取候选差异",
          agentCallable: false,
          parameters: [{ name: "candidateId", type: "string", required: true }],
          returnType: "CanvasCandidate",
        },
        invoke: async (args) =>
          wire(await files.candidate(text(args.candidateId, "候选改动"))),
      },
      {
        kind: "query",
        metadata: {
          name: "list_canvas_files",
          displayName: "列出画布文件",
          agentCallable: true,
          parameters: [canvasIdParameter],
          returnType: "array",
        },
        invoke: async (args, context) =>
          wire(
            (
              await files.state(
                identity(args, context),
                "draft",
                context.agent ? draftOwner(context.settings) : undefined
              )
            ).files
          ),
      },
      ...(["write_canvas_file", "apply_canvas_diff"] as const).map(
        (method) => ({
          completionBound: true,
          timeoutPolicy: "domain" as const,
          metadata: {
            name: method,
            displayName:
              method === "write_canvas_file" ? "写入画布文件" : "应用画布差异",
            description:
              "修改已有文件先读取版本并传 expectedRevision。默认更新工作稿并自动附上审查卡；逐次模式下按文件审批。",
            example: JSON.stringify({
              path: "index.html",
              expectedRevision: "<读取该文件得到的 revision>",
              ...(method === "apply_canvas_diff"
                ? { search: "旧标题", replace: "新标题" }
                : { content: "<完整文件内容>" }),
            }),
            approval: "always" as const,
            agentCallable: true,
            parameters: [
              canvasIdParameter,
              pathParameter,
              expected,
              {
                name: "rebaseRevision",
                type: "string",
                required: false,
                description:
                  "冲突时填写 source=project 读到的原件版本，另传工作稿 expectedRevision。差异会在最新原件上应用；全文写入请合并双方修改。",
              },
              ...(method === "write_canvas_file"
                ? [{ name: "content", type: "string", required: true }]
                : [
                    { name: "search", type: "string", required: true },
                    { name: "replace", type: "string", required: true },
                    { name: "start_line", type: "number", required: false },
                  ]),
            ],
            returnType: "object",
          },
          summarizeRequest: () => null,
          invoke: (args: ToolArguments, context: ToolCallContext) =>
            edit(method, args, context),
        })
      ),
      {
        completionBound: true,
        metadata: {
          name: "restore_candidate",
          displayName: "恢复候选文件",
          agentCallable: false,
          parameters: [
            { name: "candidateId", type: "string", required: true },
            { name: "expectedRevision", type: "string", required: true },
          ],
          returnType: "CanvasFileReceipt",
        },
        summarizeRequest: () => null,
        invoke: (args, context) => edit("restore_candidate", args, context),
      },
    ],
    getExtraPromptContext: async (settings, signal) => {
      if (!settings.canvasId) return "";
      signal.throwIfAborted();
      const owner = draftOwner(settings);
      const state = await files
        .previewState(identity({}, { settings }), owner)
        .catch((error) => {
          if (
            error instanceof ToolRuntimeError &&
            error.code === "CANVAS_DRAFT_BUSY"
          )
            return null;
          throw error;
        });
      if (!state)
        return "This canvas has a draft in another branch. Ask the user to review it first.";
      const lines: string[] = [];
      const visit = (nodes: typeof state.files) => {
        for (const node of nodes) {
          if (lines.length < 500)
            lines.push(node.path + (node.isDirectory ? "/" : ""));
          if (node.children) visit(node.children);
        }
      };
      visit(state.files);
      const errors = runtime
        ? await runtimeContext(
            runtime,
            state.metadata.id,
            settings,
            state.revision
          )
        : "";
      signal.throwIfAborted();
      return (
        errors +
        `Canvas Project: ${state.metadata.name}\nCanvas ID: ${state.metadata.id}\nEntry File: ${state.metadata.entryFile}\nFiles:\n${lines.join("\n")}\nPending file edits: ${state.candidates.filter((candidate) => candidate.status === "pending").length}\nRead each existing file before editing; pass its latest revision as expectedRevision. ` +
        (owner && settings.reviewMode !== "step"
          ? `Edits update the current branch's draft. The app attaches a review card automatically. Summarize edits without workspace embed markers. Continue editing the same draft across turns. Conflicts: ${JSON.stringify(state.draft?.conflicts ?? [])}. For conflicts, compare the draft with source=project, then supply both expectedRevision (draft) and rebaseRevision (project) to apply your changes to the latest project file.`
          : "Proposed edits are previewed before approval; accepted edits are saved by the shared canvas owner.")
      );
    },
  };
}
