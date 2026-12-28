// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolCallContext, ToolService } from "../tools/types";
import { isExternalAgentId } from "./external-runtime";
import { subAgentTerminal } from "./journal";
import type { SubAgentRuntime } from "./runtime";
const task = {
  name: "taskId",
  type: "string",
  required: true,
  description: "派发返回的任务 ID",
};

async function readTask(
  runtime: SubAgentRuntime,
  taskId: string,
  context: ToolCallContext
) {
  const external = await runtime.external?.ownedTask(taskId, context);
  if (external) {
    return {
      taskId: external.receipt.taskId,
      state: external.receipt.status,
      status: external.receipt,
      summary: external.outcome,
      recentActivity: external.activities ?? [],
    };
  }
  const { recentActivity, ...status } = await runtime.get(taskId, context);
  return { taskId: status.taskId, state: status.state, status, recentActivity };
}

function activityResult(recentActivity: readonly unknown[], requested: unknown) {
  const limit =
    typeof requested === "number" && Number.isFinite(requested)
      ? Math.max(1, Math.min(8, Math.floor(requested)))
      : 5;
  const activities = recentActivity.slice(-limit);
  return { count: activities.length, activities };
}

export function createSubAgentTool(owner: () => SubAgentRuntime): ToolService {
  return {
    id: "sub-agent",
    name: "子智能体交互",
    description: "派发子任务、继续子对话和观察任务进展",
    methods: [
      {
        metadata: {
          name: "list_available_agents",
          displayName: "列出可调用智能体",
          agentCallable: true,
          parameters: [],
          returnType: "Promise<string>",
        },
        async invoke(_args, context) {
          return JSON.stringify(await owner().listAgents(context));
        },
      },
      {
        timeoutPolicy: "domain" as const,
        metadata: {
          name: "ask",
          displayName: "询问子智能体",
          description:
            "派发任务。foreground 等待内置智能体回复；background 返回任务句柄。外部执行者使用 background 模式。conversationId 可继续所选会话。",
          agentCallable: true,
          returnType: "Promise<string>",
          parameters: [
            { name: "agentId", type: "string", required: true },
            { name: "message", type: "string", required: true },
            { name: "conversationId", type: "string" },
            {
              name: "mode",
              type: "string",
              description: "foreground（默认）或 background",
            },
          ],
        },
        invoke: (args, context) => {
          const runtime = owner();
          return runtime.external && isExternalAgentId(args.agentId)
            ? runtime.external.ask(args, context)
            : runtime.ask(args, context);
        },
      },
      {
        metadata: {
          name: "get_task_status",
          nativeDirectory: {
            group: "tasks",
            delivery: "deferred",
            keywords: [
              "子任务进度",
              "子智能体进度",
              "子智能体干完",
              "子任务完成",
            ],
          },
          displayName: "查询子任务状态",
          agentCallable: true,
          parameters: [
            task,
            {
              name: "activity",
              type: "number",
              description: "同时返回最近的活动条数（1–8），省略时仅查询状态",
            },
          ],
          returnType: "Promise<string>",
        },
        async invoke(args, context) {
          const { status, summary, recentActivity } = await readTask(
            owner(),
            String(args.taskId ?? ""),
            context
          );
          return JSON.stringify({
            status,
            summary,
            ...(args.activity === undefined
              ? {}
              : activityResult(recentActivity, args.activity)),
          });
        },
      },
      {
        metadata: {
          name: "get_task_activity",
          nativeDirectory: { group: "tasks", delivery: "deferred" },
          displayName: "查询子任务活动",
          agentCallable: true,
          parameters: [task, { name: "limit", type: "number" }],
          returnType: "Promise<string>",
        },
        async invoke(args, context) {
          const { taskId, state, summary, recentActivity } = await readTask(
            owner(),
            String(args.taskId ?? ""),
            context
          );
          return JSON.stringify({
            taskId,
            state,
            summary,
            ...activityResult(recentActivity, args.limit),
          });
        },
      },
      {
        timeoutPolicy: "domain" as const,
        metadata: {
          name: "send_task_message",
          nativeDirectory: { group: "tasks", delivery: "deferred" },
          displayName: "追加指导",
          description:
            "内置子智能体等当前轮次完成后保存指导，下次 ask 使用。外部执行者把消息加入下轮队列并返回新任务句柄。",
          agentCallable: true,
          parameters: [
            task,
            { name: "message", type: "string", required: true },
          ],
          returnType: "Promise<string>",
        },
        async invoke(args, context) {
          const runtime = owner().external;
          const external = await runtime?.ownedTask(
            String(args.taskId ?? ""),
            context
          );
          if (external)
            return runtime!.ask(
              {
                agentId: `${external.runtime ?? (external.managed ? "claude-managed" : "codex")}-${external.linkId}`,
                message: args.message,
                mode: "background",
              },
              context
            );
          return JSON.stringify(
            await owner().sendMessage(
              {
                operationId: `sub-guidance-${context.taskId}`,
                taskId: String(args.taskId ?? ""),
                message: args.message as string,
              },
              context
            )
          );
        },
      },
      {
        metadata: {
          name: "cancel_task",
          nativeDirectory: { group: "tasks", delivery: "deferred" },
          displayName: "取消子任务",
          agentCallable: true,
          parameters: [task, { name: "reason", type: "string" }],
          returnType: "Promise<string>",
        },
        async invoke(args, context) {
          const taskId = String(args.taskId ?? "");
          const external = await owner().external?.cancel(taskId, context);
          if (external) return JSON.stringify(external);
          const before = await owner().get(taskId, context);
          const after = await owner().cancel(taskId, context);
          return JSON.stringify({
            taskId,
            cancelled:
              !subAgentTerminal(before.state) && after.state === "cancelled",
            state: after.state,
          });
        },
      },
    ],
  };
}
