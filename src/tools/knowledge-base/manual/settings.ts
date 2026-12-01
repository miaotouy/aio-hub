// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { action, field, group } from "../../../shared/manual/builders";

const source = "src/tools/knowledge-base/views/SettingsView.vue";
export const runtime = group(
  "runtime",
  "运行设置",
  "切换顶部「设置」，查看「运行设置」。",
  [
    action(
      "runtime.edit",
      "调整并发、批次与资源上限",
      "修改运行设置中的参数。",
      "设置新任务的并发、重试和文件上限。",
      {
        inputs: [
          field("默认 Embedding route"),
          field("Embedding 并发", undefined, { range: "1–8" }),
          field("Embedding 批次", undefined, { range: "1–256" }),
          field("摄取 worker", undefined, { range: "1–8" }),
          field("Lease 秒数", undefined, { range: "30–3600 秒" }),
          field("摄取最大尝试", undefined, { range: "1–10" }),
          field("单文件上限 MiB", undefined, { range: "1–1024" }),
          field("单批文件数", undefined, { range: "1–10000" }),
        ],
      }
    ),
    action(
      "runtime.reset",
      "重置运行设置",
      "点击「运行设置」右侧「重置」。",
      "恢复默认运行设置。",
      { confirmation: "确认「恢复运行设置默认值？」提示。" }
    ),
  ],
  { sources: [source], persistence: "运行设置修改后防抖自动保存，用于新任务。" }
);

export const configuration = group(
  "configuration",
  "资料库配置与重建",
  "切换顶部「设置」，在「资料库设置」选择目标库。",
  [
    action(
      "configuration.select",
      "选择要配置的资料库",
      "使用「选择资料库」下拉框。",
      "加载该库配置快照、来源与摄取任务。",
      { persistence: "切换会加载目标库已保存值，当前草稿按需先保存。" }
    ),
    action(
      "configuration.metadata",
      "保存名称与说明",
      "填写名称与说明，点击「保存名称与说明」。",
      "更新库的展示信息。",
      {
        inputs: [
          field("名称", undefined, { range: "最多 64 字符" }),
          field("说明", undefined, { range: "最多 160 字符" }),
        ],
        persistence: "显式保存名称与说明。",
      }
    ),
    action(
      "configuration.apply",
      "应用配置并重建",
      "调整分块、重叠字符数、语义索引、Embedding route 或请求维度，点击「应用配置并重建」。",
      "按新配置重新分块并重建基础索引，清除现有活动向量；后续按需构建语义索引。",
      {
        inputs: [
          field("分块字符数", undefined, { range: "200–8000" }),
          field("重叠字符数", undefined, {
            range: "0–2000，需通过资料库配置校验",
          }),
          field("语义索引"),
          field("Embedding route", undefined, {
            condition: "语义索引已开启。",
          }),
          field("请求维度", "可留空使用默认值。", {
            range: "1–65536",
            condition: "语义索引已开启。",
          }),
        ],
        confirmation: "核对清除活动向量的提示，点击「应用并重建」。",
        persistence: "配置先校验，确认后按单库事务应用并重建。",
      }
    ),
  ],
  { condition: "已存在可配置资料库。", sources: [source] }
);

export const ingestion = group(
  "ingestion",
  "来源与摄取任务",
  "切换顶部「设置」，选择资料库后查看「来源与摄取」。",
  [
    action(
      "ingestion.add",
      "添加目录来源",
      "点击「添加目录」，在系统选择器选择目录。",
      "递归扫描目录并处理摄取队列，显示成功、失败和警告；默认忽略 .git/ 与 node_modules/。",
      {
        inputs: [field("持续同步目录")],
        persistence: "保存目录来源和摄取结果；内容变化后通过「重新扫描」更新。",
      }
    ),
    action(
      "ingestion.scan",
      "重新扫描目录",
      "点击目录来源行的「重新扫描目录」。",
      "重新扫描目录来源并处理队列，刷新文档与任务状态。",
      {
        condition: "来源类型为目录，且当前队列未在处理。",
        persistence: "扫描与摄取结果保存到所选资料库。",
      }
    ),
    action(
      "ingestion.open",
      "打开来源位置",
      "点击来源行的「打开来源位置」。",
      "在系统文件管理器中定位来源文件或目录。"
    ),
    action(
      "ingestion.remove",
      "移除来源",
      "点击来源行的「移除来源」。",
      "移除来源及其已导入文档。",
      {
        confirmation: "确认「移除来源及其已导入文档？」提示。",
        persistence: "确认后删除资料库中的来源与对应文档。",
      }
    ),
    action(
      "ingestion.refresh",
      "刷新来源与任务",
      "点击区域右上角「刷新来源与任务」。",
      "重新载入来源、最近任务及索引状态。"
    ),
    action(
      "ingestion.retry",
      "重试摄取任务",
      "在失败任务行点击「重试摄取任务」。",
      "重新排队并处理任务；仍失败时查看最近错误。",
      {
        condition: "任务状态为 failed，且队列未在处理。",
        persistence: "任务与导入结果即时保存。",
      }
    ),
    action(
      "ingestion.cancel",
      "取消摄取任务",
      "在待处理、处理中或重试中的任务行点击「取消摄取任务」。",
      "向后台提交取消并刷新任务状态。",
      {
        condition: "任务为 pending、processing 或 retry。",
        persistence: "取消结果由后台任务状态反映。",
      }
    ),
  ],
  { condition: "已在资料库设置中选择目标库。", sources: [source] }
);
