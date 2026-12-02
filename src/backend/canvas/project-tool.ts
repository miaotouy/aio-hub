// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { CanvasProjects } from "./projects";
import { ToolRuntimeError, type ToolMethod } from "../tools/types";
import type { ToolArguments, JsonValue } from "../../shared/runtime/tools";
const wire = (value: unknown): JsonValue => JSON.parse(JSON.stringify(value));
function text(args: ToolArguments, name: string) {
  const value = args[name];
  if (typeof value !== "string" || !value)
    throw new ToolRuntimeError(
      "CANVAS_ARGUMENT_INVALID",
      "请提供完整的项目操作信息"
    );
  return value;
}
export function canvasProjectMethods(projects: CanvasProjects): ToolMethod[] {
  return [
    {
      kind: "query",
      metadata: {
        name: "canvas_project_recovery_location",
        displayName: "查看项目恢复文件",
        agentCallable: false,
        parameters: [{ name: "taskId", type: "string", required: true }],
        returnType: "string|null",
      },
      invoke: async (args) =>
        wire(await projects.recoveryLocation(text(args, "taskId"))),
    },
    {
      kind: "query",
      metadata: {
        name: "read_canvas_project_receipt",
        displayName: "确认项目操作结果",
        agentCallable: false,
        parameters: [{ name: "taskId", type: "string", required: true }],
        returnType: "CanvasProjectReceipt|null",
      },
      invoke: async (args) =>
        wire(await projects.receipt(text(args, "taskId"))),
    },
    {
      kind: "query",
      metadata: {
        name: "canvas_git_status",
        displayName: "读取画布版本状态",
        agentCallable: false,
        parameters: [{ name: "canvasId", type: "string", required: true }],
        returnType: "array",
      },
      invoke: async (args) =>
        wire(await projects.gitStatus(text(args, "canvasId"))),
    },
    {
      kind: "query",
      metadata: {
        name: "list_canvas_templates",
        displayName: "读取画布模板",
        agentCallable: false,
        parameters: [],
        returnType: "object",
      },
      invoke: async () => wire(await projects.listTemplates()),
    },
    {
      kind: "query",
      metadata: {
        name: "list_canvas_projects",
        displayName: "读取画布项目",
        agentCallable: false,
        parameters: [],
        returnType: "CanvasProjectCatalog",
      },
      invoke: async () => wire(await projects.list()),
    },
    {
      kind: "query",
      metadata: {
        name: "inspect_canvas_project",
        displayName: "读取项目版本",
        agentCallable: false,
        parameters: [{ name: "canvasId", type: "string", required: true }],
        returnType: "CanvasProjectSnapshot",
      },
      invoke: async (args) => wire(await projects.read(text(args, "canvasId"))),
    },
    {
      completionBound: true,
      metadata: {
        name: "empty_canvas_trash",
        displayName: "清空画布回收站",
        agentCallable: false,
        parameters: [{ name: "operationIds", type: "array", required: true }],
        returnType: "number",
      },
      summarizeRequest: () => null,
      invoke: async (args, context) => {
        if (context.agent)
          throw new ToolRuntimeError(
            "CANVAS_USER_ACTION_REQUIRED",
            "请在画布回收站确认清空"
          );
        const ids = args.operationIds;
        if (
          !Array.isArray(ids) ||
          !ids.every((id): id is string => typeof id === "string")
        )
          throw new ToolRuntimeError(
            "CANVAS_ARGUMENT_INVALID",
            "请选择已删除的画布"
          );
        return projects.emptyTrash(ids, context.signal);
      },
    },
    ...[
      "create_canvas_project",
      "change_canvas_project",
      "restore_canvas_project",
      "rebuild_canvas_index",
      "checkpoint_canvas_project",
    ].map((name): ToolMethod => ({
      completionBound: true,
      timeoutPolicy: "domain" as const,
      metadata: {
        name,
        displayName: (
          {
            checkpoint_canvas_project: "保存画布检查点",
            create_canvas_project: "创建画布项目",
            change_canvas_project: "修改画布项目",
            restore_canvas_project: "恢复画布项目",
            rebuild_canvas_index: "重建项目索引",
          } as Record<string, string>
        )[name],
        agentCallable: false,
        parameters: (name === "create_canvas_project"
          ? ["name", "templateKey", "templateRevision"]
          : name === "restore_canvas_project"
            ? ["operationId", "expectedRevision"]
            : name === "rebuild_canvas_index"
              ? ["expectedRevision"]
              : ["canvasId", "expectedRevision", "action"]
        ).map((field) => ({ name: field, type: "string", required: true })),
        returnType: "CanvasProjectReceipt",
      },
      summarizeRequest: () => null,
      invoke: async (args, context) => {
        if (context.agent)
          throw new ToolRuntimeError(
            "CANVAS_USER_ACTION_REQUIRED",
            "请在画布项目面板确认操作"
          );
        if (name === "create_canvas_project")
          return wire(
            await projects.create(
              context.taskId,
              {
                name: text(args, "name"),
                templateKey: text(args, "templateKey"),
                templateRevision: text(args, "templateRevision"),
              },
              context.signal
            )
          );
        if (name === "restore_canvas_project")
          return wire(
            await projects.restore(
              context.taskId,
              {
                operationId: text(args, "operationId"),
                expectedRevision: text(args, "expectedRevision"),
              },
              context.signal
            )
          );
        if (name === "rebuild_canvas_index")
          return wire(
            await projects.rebuild(
              context.taskId,
              text(args, "expectedRevision"),
              context.signal
            )
          );
        if (name === "checkpoint_canvas_project") {
          const action = text(args, "action");
          if (action !== "commit" && action !== "discard")
            throw new ToolRuntimeError(
              "CANVAS_ACTION_INVALID",
              "请选择有效的版本操作"
            );
          return wire(
            await projects.checkpoint(
              context.taskId,
              {
                canvasId: text(args, "canvasId"),
                expectedRevision: text(args, "expectedRevision"),
                action,
                ...(typeof args.message === "string"
                  ? { message: args.message }
                  : {}),
              },
              context.signal
            )
          );
        }
        const action = text(args, "action");
        if (
          !["delete", "remove_index", "reindex", "restore_metadata"].includes(
            action
          )
        )
          throw new ToolRuntimeError(
            "CANVAS_ACTION_INVALID",
            "请选择有效的项目操作"
          );
        return wire(
          await projects.change(
            context.taskId,
            {
              canvasId: text(args, "canvasId"),
              expectedRevision: text(args, "expectedRevision"),
              action: action as
                "delete" | "remove_index" | "reindex" | "restore_metadata",
              ...(args.entryFile !== undefined
                ? { entryFile: text(args, "entryFile") }
                : {}),
            },
            context.signal
          )
        );
      },
    })),
  ];
}
