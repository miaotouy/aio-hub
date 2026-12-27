// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { action, group } from "../../shared/manual/builders";
import type { ManualOperationMap } from "../../shared/manual/types";
import definition from "./llm-call-log.definition";

const root = "src/tools/llm-call-log";
const page = `${root}/LlmCallLog.vue`;
const detail = `${root}/CallLogDetails.vue`;

const logs = group("logs", "查找调用与渠道尝试", "打开「使用日志」。", [
  action(
    "logs.filter",
    "筛选请求记录",
    "先选「时间范围」和「来源类别」，再按「来源工具」「用途」「请求模型」「实际渠道」或「状态」筛选。要查最新请求可点「刷新」。",
    "筛出相关调用。聊天请求的「来源工具」显示为「AI 聊天」。渠道的连通性探测可在「诊断探测」或「全部来源」查找。",
    {
      condition: "需要查看请求发出时已开启采集、且仍在保留期内的记录。",
      sources: [page, `${root}/labels.ts`],
    }
  ),
  action(
    "logs.inspect",
    "查看调用详情和失败原因",
    "点击调用行或行尾的渠道尝试次数，查看「概览」和「渠道尝试」。需要核对请求 ID 或端点时展开「技术详情」。",
    "「请求目标」是原请求选择，「成功目标」或「最后尝试」显示最终线路。「渠道尝试」按顺序给出实际模型、状态、耗时、HTTP 状态和已有的错误或回退原因。",
    { sources: [detail] }
  ),
  action(
    "logs.source",
    "回到来源会话",
    "在调用详情点「回到来源」。",
    "打开 LLM 对话的原会话。消息仍存在时定位对应消息；原会话已删除时会提示。",
    {
      condition: "仅对带来源会话的 LLM 对话记录显示。",
      sources: [page, detail],
    }
  ),
]);

const statistics = group(
  "statistics",
  "调用统计与速度",
  "从顶栏切换统计视图。",
  [
    action(
      "statistics.dashboard",
      "查看调用量和渠道成功率",
      "选「数据看板」，按时间、来源或渠道缩小范围。点击调用状态、趋势时间段或分布中的一项，可查看对应日志。",
      "对照调用结果、Token 用量、缓存覆盖及渠道表现。「实际渠道分布」按尝试次数统计，一次调用经过多个渠道时，每次尝试分别计数。",
      { sources: [`${root}/CallLogDashboard.vue`] }
    ),
    action(
      "statistics.rankings",
      "查看用量排行榜",
      "选「排行榜」，按「请求模型」「来源工具」或「实际渠道」查看已知 Token 或次数。点击名称可切到对应日志。",
      "比较同一筛选范围内的调用或用量。按实际渠道选择次数时统计的是尝试次数。",
      { sources: [`${root}/CallLogRankings.vue`] }
    ),
    action(
      "statistics.speed",
      "查看模型速度与任务时间线",
      "选「速度统计」，用「按模型」比较模型和实际渠道，或切到「按来源」查看智能体和模块，点行看明细。",
      "模型明细可看首输出、生成速度和单次耗时。来源明细可查看最近任务，并对有时间线的任务展开请求及工具步骤。",
      { sources: [`${root}/CallLogSpeed.vue`] }
    ),
  ]
);

const management = group(
  "management",
  "采集、导出和清理",
  "在 AI 调用日志顶部使用管理操作。",
  [
    action(
      "logs.configure",
      "设置调用摘要采集与保留时间",
      "打开「日志管理」，调整「采集调用摘要」和「保留时间」，点击「保存」。",
      "采集从新调用开始生效，关闭后历史仍可查看和导出。保存新保留期会按调用开始时间清理过期记录。",
      {
        inputs: [
          { label: "采集调用摘要", description: "默认开启。" },
          { label: "保留时间", options: ["7 天", "30 天（默认）", "90 天"] },
        ],
        sources: [page, "src/backend/llm-call-log/service.ts"],
      }
    ),
    action(
      "logs.export",
      "导出当前筛选或单条记录",
      "点「导出记录」选「摘要 CSV」或「详细 JSON」，然后选择保存位置。只需要当前调用时，从详情点「导出本条 JSON」。",
      "批量导出当前筛选范围的记录。详细 JSON 带按顺序记录的渠道尝试摘要。",
      { condition: "批量导出入口位于使用日志、数据看板和排行榜。" }
    ),
    action(
      "logs.clear",
      "清理历史记录",
      "在「日志管理」选择「清理当前范围」或「清理全部」。",
      "删除选定时间范围或全部已结束的调用摘要和速度统计任务。「清理当前范围」按时间计算，来源、模型和状态筛选不会缩小清理范围。",
      {
        confirmation: "核对范围后点「清理」。需要留存时先导出。",
        sources: [page, "src/backend/llm-call-log/service.ts"],
      }
    ),
  ]
);

export default {
  summary: "查找模型调用和渠道失败，回到来源会话，查看用量及速度并导出记录。",
  operations: [
    group(
      "call-log",
      "AI 调用日志",
      "从工具导航打开「AI 调用日志」。",
      [logs, statistics, management],
      {
        kind: "workspace",
        location: { path: definition.path },
        sources: [page],
      }
    ),
  ],
  workflows: [
    {
      id: "diagnose-chat-call",
      label: "从调用日志排查一次聊天失败",
      goal: "确认请求是否走了预期的渠道，查看候选渠道和最终错误。",
      steps: [
        {
          operation: "logs.filter",
          instruction:
            "按发送时间、AI 聊天和失败状态查找。排查回退时也查看最终成功的记录。",
        },
        {
          operation: "logs.inspect",
          instruction: "依次查看各次渠道尝试的状态、错误和回退原因。",
        },
        {
          operation: "logs.source",
          instruction: "有来源链接时回到原会话，核对对应消息。",
        },
      ],
    },
    {
      id: "export-call-history",
      label: "保存一段时间内的调用摘要",
      goal: "整理供排错或统计使用的调用记录。",
      steps: [
        { operation: "logs.filter", instruction: "选定所需时间段和筛选条件。" },
        {
          operation: "logs.export",
          instruction: "汇总用摘要 CSV，需要逐次渠道信息时选详细 JSON。",
        },
      ],
    },
  ],
} satisfies ManualOperationMap;
