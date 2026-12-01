// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ManualOperationMap } from "../../shared/manual/types";
import { action, group } from "../../shared/manual/builders";
import { documents, libraries, search, vectors } from "./manual/workspace";
import { configuration, ingestion, runtime } from "./manual/settings";

export default {
  summary:
    "建立本地文档资料库，导入文件与目录来源，查看实际分块、测试检索、回溯来源，并管理配置、语义索引和摄取任务。",
  operations: [
    group(
      "workspace",
      "知识资料库工作区",
      "从工具导航打开「知识资料库」，选择顶部「工作区」。",
      [libraries, documents, search, vectors],
      {
        kind: "workspace",
        location: { path: "/knowledge-base" },
        sources: ["src/tools/knowledge-base/KnowledgeBase.vue"],
      }
    ),
    group(
      "settings",
      "知识资料库设置",
      "从「知识资料库」切换顶部「设置」。",
      [runtime, configuration, ingestion],
      {
        kind: "workspace",
        location: { path: "/knowledge-base" },
        sources: ["src/tools/knowledge-base/views/SettingsView.vue"],
      }
    ),
    group(
      "migration",
      "旧资料迁移入口",
      "在「知识资料库」顶部查看旧资料迁移提示。",
      [
        action(
          "migration.open",
          "查看迁移方案 / 报告",
          "点击「查看迁移方案」或「查看迁移报告」。",
          "进入旧 Recall 数据迁移流程，查看方案、校验与后续处理。",
          {
            condition: "检测到可展示的旧资料迁移状态。",
            persistence:
              "此入口打开流程；迁移执行与旧目录清理由流程各步骤确认。",
            sources: [
              "src/tools/knowledge-base/KnowledgeBase.vue",
              "src/tools/knowledge-base/migration/recallMigrationFlow.ts",
            ],
          }
        ),
      ],
      {
        kind: "workspace",
        location: { path: "/knowledge-base" },
        sources: ["src/tools/knowledge-base/KnowledgeBase.vue"],
      }
    ),
  ],
  workflows: [
    {
      id: "import-documents",
      label: "创建资料库并导入文档",
      goal: "把文档变成可查阅的本地资料。",
      steps: [
        {
          operation: "libraries.create",
          instruction: "填写名称并创建资料库。",
        },
        {
          operation: "documents.formats",
          instruction: "确认来源文件格式与解析能力。",
        },
        {
          operation: "documents.import",
          instruction: "选择文件导入；失败项按明细修复后重试。",
        },
        {
          operation: "documents.read",
          instruction: "点开文档检查实际入库的分块文本。",
        },
      ],
    },
    {
      id: "search-and-read",
      label: "检索资料并回溯文档",
      goal: "从查询命中定位原始资料。",
      steps: [
        {
          operation: "search.run",
          instruction:
            "选择资料库范围，输入问题并检索；尚未建向量时可用关键词。",
        },
        { operation: "search.result", instruction: "阅读命中分块和信号。" },
        { operation: "search.document", instruction: "进入文档查看实际分块。" },
        {
          operation: "documents.source",
          instruction: "需要原始文件时打开来源位置。",
        },
      ],
    },
    {
      id: "build-semantic",
      label: "建立语义检索索引",
      goal: "为已有文档生成可用于语义检索的向量。",
      steps: [
        {
          operation: "libraries.select",
          instruction:
            "先在「渠道与模型」配置可用 Embedding 模型，再选择已有文档的资料库。",
        },
        {
          operation: "vectors.build",
          instruction: "打开语义索引，选模型并按提示开始构建。",
        },
        {
          operation: "search.compare",
          instruction: "完成后在检索测试对比策略。",
        },
      ],
    },
    {
      id: "directory-source",
      label: "添加目录来源并更新内容",
      goal: "把目录作为持久来源，通过重新扫描更新资料。",
      steps: [
        {
          operation: "configuration.select",
          instruction: "在「设置」选择目标资料库。",
        },
        { operation: "ingestion.add", instruction: "添加目录并查看处理结果。" },
        {
          operation: "ingestion.scan",
          instruction: "目录内容变化后重新扫描。",
        },
        {
          operation: "ingestion.retry",
          instruction: "若有失败任务，按最近错误修复后重试。",
        },
      ],
    },
    {
      id: "change-chunking",
      label: "调整分块配置",
      goal: "用新的分块参数重建资料库。",
      steps: [
        {
          operation: "configuration.select",
          instruction: "选择需要调整的资料库。",
        },
        {
          operation: "configuration.apply",
          instruction:
            "设置分块与重叠，核对范围后应用并重建；这会清除活动向量。",
        },
        {
          operation: "vectors.build",
          instruction: "需要语义检索时重新构建向量。",
        },
      ],
    },
  ],
} satisfies ManualOperationMap;
