// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { action, field, group } from "../../../shared/manual/builders";
import { KNOWLEDGE_FORMAT_CAPABILITIES } from "../core/formats";

const workspace = "src/tools/knowledge-base/views/WorkspaceView.vue";
export const libraries = group(
  "libraries",
  "资料库管理",
  "在「工作区」使用左侧资料库列表。",
  [
    action(
      "libraries.create",
      "新建资料库",
      "点击「新建资料库」，填写名称和用途说明，点击「创建」。",
      "创建并选中新资料库。",
      {
        kind: "dialog",
        inputs: [
          field("资料库名称", "必填。", { range: "最多 64 字符" }),
          field("用途说明", "可选。", { range: "最多 160 字符" }),
        ],
        persistence: "创建成功后保存。",
      }
    ),
    action(
      "libraries.select",
      "选择 / 筛选资料库",
      "点击左侧条目，窄窗口也可使用「当前资料库」下拉框。",
      "加载该库的文档和索引状态；资料库多于 6 个时显示列表筛选框。"
    ),
    action(
      "libraries.rebuild",
      "重建分块索引",
      "打开「更多资料库操作」，选择「重建分块索引」；文档详情的重建按钮也进入同一操作。",
      "重新切分当前库全部文档并清除现有语义向量，完成后可再次构建语义索引。",
      {
        condition: "已选择资料库。",
        confirmation: "在「重建分块索引」中点击「开始重建」。",
        persistence: "确认后重建整个资料库，覆盖范围包含库内全部文档。",
      }
    ),
    action(
      "libraries.delete",
      "删除资料库",
      "打开「更多资料库操作」，选择「删除资料库」。",
      "删除当前资料库及其全部文档。",
      {
        condition: "已选择资料库。",
        confirmation: "确认资料库名称，在提示中点击「删除」。",
        persistence: "确认后删除资料库。",
      }
    ),
  ],
  { sources: [workspace] }
);

export const documents = group(
  "documents",
  "导入、分块与标签",
  "在「工作区」选择资料库，切换「文档」。",
  [
    action(
      "documents.formats",
      "查看支持格式",
      "点击「支持格式」。",
      "查看格式、验证状态和解析说明；PDF 当前提取文本层，扫描件需先取得可读文本。",
      {
        inputs: KNOWLEDGE_FORMAT_CAPABILITIES.map((format) =>
          field(format.label, format.description, {
            options: [...format.extensions],
            condition: {
              verified: "已验证",
              experimental: "实验性",
              unsupported: "当前解析器未支持",
            }[format.validation],
          })
        ),
        sources: [workspace, "src/tools/knowledge-base/core/formats.ts"],
      }
    ),
    action(
      "documents.import",
      "导入文档",
      "点击「导入文档」选择文件，或将文件拖入当前资料库工作区。",
      "解析文件并写入资料库，显示实际分块；失败项列出阶段和原因，成功项保留。",
      {
        inputs: [field("文档文件", "按「支持格式」选择可读文件。")],
        persistence: "导入成功项直接保存；失败项可重新选择重试。",
      }
    ),
    action(
      "documents.failures",
      "查看导入失败明细",
      "出现导入提示后点击「查看明细」。",
      "查看文件名、来源路径、失败阶段及原因，修复后重新导入对应文件。",
      { condition: "本次导入存在失败文件。" }
    ),
    action(
      "documents.filter",
      "筛选文档",
      "在「按标题、路径或标签筛选文档」输入关键词。",
      "过滤当前资料库的文档列表。"
    ),
    action(
      "documents.read",
      "查看文档分块",
      "点击文档列表条目。",
      "右侧展开文档来源、标签和进入检索索引的实际文本分块。"
    ),
    action(
      "documents.tags",
      "编辑文档标签",
      "在文档详情「文档标签」添加或移除标签，点击「保存」。",
      "去除空白和重复标签后保存。",
      {
        condition: "已选择文档。",
        inputs: [field("文档标签", "可输入新标签。")],
        persistence: "点击「保存」写入标签。",
      }
    ),
    action(
      "documents.source",
      "打开文档来源位置",
      "在文档详情点击「打开来源位置」。",
      "在系统文件管理器中定位原始来源文件。",
      { condition: "已选择文档，来源位置可访问。" }
    ),
    action(
      "documents.delete",
      "删除文档",
      "在文档详情点击「删除文档」。",
      "从资料库删除该文档。",
      {
        condition: "已选择文档。",
        confirmation: "在「删除文档」中核对名称并点击「删除」。",
        persistence: "确认后提交删除。",
      }
    ),
  ],
  { condition: "已选择资料库。", sources: [workspace] }
);

export const search = group(
  "search",
  "检索测试与来源回溯",
  "在「工作区」选择资料库，切换「检索测试」。",
  [
    action(
      "search.run",
      "执行检索",
      "输入问题或术语，选择资料库范围、单次模式与策略，点击「检索」或按 Enter。",
      "显示匹配分块、来源和命中信号；执行明细列出实际策略及降级原因。",
      {
        condition: "输入非空查询，至少选择一个资料库。",
        inputs: [
          field("检索内容"),
          field("检索资料库范围", "可多选。"),
          field("检索策略", "混合和语义在所选库具备语义索引时开放。", {
            options: ["自动", "关键词", "混合", "语义"],
          }),
        ],
      }
    ),
    action(
      "search.compare",
      "对比检索策略",
      "选择「对比」模式，输入内容并点击「检索」。",
      "对比关键词和自动策略；语义索引可用时同时运行混合和语义策略。点击策略卡片查看相应结果。"
    ),
    action(
      "search.result",
      "阅读命中结果",
      "点击检索结果条目。",
      "展开完整分块、来源路径和各命中信号。",
      { condition: "已有检索结果。" }
    ),
    action(
      "search.document",
      "回到命中文档",
      "在结果详情点击「查看文档」。",
      "必要时切换资料库，再打开「文档」视图中对应文档的实际分块。",
      { condition: "已选择检索结果。" }
    ),
  ],
  { sources: [workspace], persistence: "检索只更新当前结果视图。" }
);

export const vectors = group(
  "vectors",
  "语义索引与模型切换",
  "在「工作区」选择资料库，点击「语义索引」。",
  [
    action(
      "vectors.inspect",
      "查看向量覆盖",
      "打开「构建语义索引」弹窗。",
      "查看已向量化分块数、模型身份、维度及当前调用渠道。"
    ),
    action(
      "vectors.build",
      "开始构建 / 重新构建语义索引",
      "选择 Embedding 模型，根据按钮提示点击「开始构建」或「重新构建」。",
      "应用所选配置并生成文档向量，显示进度。失败后检查错误与当前覆盖率。",
      {
        condition: "资料库已有分块，且渠道中存在启用的 Embedding 模型。",
        inputs: [field("Embedding 模型")],
        confirmation: "切换其他模型时，检查新基准提示并点击「继续构建」。",
        persistence:
          "构建会应用资料库配置并更新向量；构建期间关闭和取消按钮禁用。",
      }
    ),
    action(
      "vectors.route",
      "切换同空间调用渠道",
      "选择被声明为同模型同空间的渠道，点击「切换渠道」。",
      "保留已有向量和覆盖率，更新 Embedding 调用渠道。",
      {
        condition: "已有活动向量空间，候选模型声明与其同一模型身份和版本。",
        confirmation: "核对同空间提示，点击「确认切换」。",
        persistence: "确认后只提交调用渠道变更。",
      }
    ),
    action(
      "vectors.cancel",
      "取消索引配置",
      "构建开始前点击「取消」。",
      "关闭弹窗。",
      { condition: "当前未在构建向量。", persistence: "取消本次弹窗选择。" }
    ),
  ],
  {
    kind: "dialog",
    condition: "已选择资料库。",
    sources: ["src/tools/knowledge-base/components/KnowledgeVectorDialog.vue"],
  }
);
