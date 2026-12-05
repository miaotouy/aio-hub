// Copyright 2026 miaotouy(Github@miaotouy) · SPDX-License-Identifier: Apache-2.0
import type {
  ApprovalPanelRequest,
  QueuePanelRun,
} from "@/tools/llm-chat/components/message-input/chatPanelTypes";
import type { ArbitrationPresentation } from "@/services/decision-arbiter/presentation";

export const approvalScenarios = {
  mixed: "多项与外部请求",
  single: "单项审批",
  invalid: "参数校验失败",
  arbitration: "审核建议",
  degraded: "审核服务降级",
  failed: "读取失败",
};
export type ApprovalScenario = keyof typeof approvalScenarios;
export const queueScenarios = {
  combined: "合并排队与附件",
  interject: "工具后插话",
  manual: "等待手动启动",
  claimed: "正在接续",
  error: "发送失败",
  interrupted: "发送中断",
};
export type QueueScenario = keyof typeof queueScenarios;

export function createApprovalFixture(scenario: ApprovalScenario, now: number) {
  const requests: ApprovalPanelRequest[] = [
    {
      id: "preview-shell",
      expiresAt: now + 45000,
      request: {
        requestId: "preview-shell",
        toolId: "shell",
        methodName: "execute",
        toolName: "Shell",
        methodDisplayName: "执行脚本 · 检查项目文件",
        rawBlock: "",
        args: {},
        nativeArgs: {
          shell: "PowerShell",
          cwd: "C:/Projects/demo",
          script: 'Get-ChildItem -File\nGet-Content -Encoding utf8 "README.md"',
        },
      },
    },
  ];
  if (scenario === "mixed") {
    requests.push(
      {
        id: "preview-write",
        expiresAt: null,
        request: {
          requestId: "preview-write",
          toolId: "file",
          methodName: "write",
          toolName: "文件写入",
          methodDisplayName: "写入文件 · notes/meeting.md",
          rawBlock: "",
          args: {
            path: "notes/meeting.md",
            content: "会议记录\n\n整理讨论要点与下一步安排。",
          },
        },
      },
      {
        id: "preview-external",
        externalId: "preview-vcp",
        expiresAt: null,
        request: {
          requestId: "preview-external",
          toolId: "external-search",
          methodName: "search",
          toolName: "VCP 搜索",
          rawBlock: "",
          args: { query: "桌面应用交互设计参考", limit: "5" },
        },
      }
    );
  }
  if (scenario === "invalid") {
    requests[0].request.validation = {
      isValid: false,
      reason: "工作目录无法解析，请核对路径后再执行。",
    };
  }
  const presentations: Record<string, ArbitrationPresentation> = {};
  if (scenario === "arbitration" || scenario === "degraded") {
    presentations[requests[0].id] = {
      kind: "llm",
      action: "escalate",
      degraded: scenario === "degraded",
      riskLabel: "中风险",
      riskPercent: 38,
      intentPercent: 92,
      reason:
        scenario === "degraded"
          ? "审核服务暂时无法连接，请人工核对命令与工作目录。"
          : "操作将访问本地项目目录，需要确认目标范围。",
      model: "示例审核模型",
      durationMs: 1280,
    };
  }
  return { requests: scenario === "failed" ? [] : requests, presentations };
}

export function createQueueFixture(scenario: QueueScenario): QueuePanelRun[] {
  return [
    {
      id: "preview-queue",
      status:
        scenario === "error"
          ? "error"
          : scenario === "interrupted"
            ? "interrupted"
            : "queued",
      awaitingStart: scenario === "manual",
      error:
        scenario === "error" ? "连接已断开，请检查网络后重新发送。" : undefined,
      pendingBranch: {
        localHandoff: true,
        interject: scenario === "interject",
        claimed: scenario === "claimed",
        stopUnconfirmed: scenario === "manual",
        entries: [
          {
            preview: "请把上面的方案整理成步骤，并补充每一步的注意事项。",
            user: { id: "preview-input-1" },
          },
          ...(scenario === "combined"
            ? [
                {
                  preview:
                    "再结合这份需求记录，重点检查审批流程、排队操作和长文本在窄窗口下的展示。",
                  user: {
                    id: "preview-input-2",
                    virtualAttachments: [
                      {
                        id: "preview-text",
                        kind: "text" as const,
                        title: "需求记录.md",
                        text: "审批支持逐项与批量操作。\n排队消息可以调整发送时机、撤回修改或删除。",
                      },
                    ],
                  },
                },
              ]
            : []),
        ],
      },
    },
  ];
}
