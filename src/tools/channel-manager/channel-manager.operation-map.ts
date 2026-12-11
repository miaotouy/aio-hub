// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type {
  ManualInput,
  ManualOperation,
  ManualOperationMap,
} from "../../shared/manual/types";
import { channelTabs, channelLocation } from "./navigation";
import { providerTypes } from "../../config/llm-providers";
import { AvailableFormatters } from "../../shared/chat/pipeline/formatter-catalogue";

const llm = "src/views/Settings/llm-service/";
const ocr = "src/views/Settings/ocr-service/";
const metadata = "src/views/Settings/model-metadata/";
const autoSave =
  "修改进入当前渠道草稿，通过校验后自动保存；查看编辑区的保存状态。";
const dialogSave =
  "弹窗内编辑临时副本；确认后回写渠道草稿并自动保存，取消放弃本次弹窗修改。";
const ruleSave = "编辑规则草稿，点击「保存配置」后校验并保存；取消关闭编辑器。";
const field = (
  label: string,
  description?: string,
  extra: Partial<ManualInput> = {}
): ManualInput => ({ label, description, ...extra });
const action = (
  id: string,
  label: string,
  entry: string,
  result: string,
  extra: Partial<ManualOperation> = {}
): ManualOperation => ({ id, label, kind: "action", entry, result, ...extra });
const group = (
  id: string,
  label: string,
  entry: string,
  children: ManualOperation[],
  extra: Partial<ManualOperation> = {}
): ManualOperation => ({ id, label, kind: "group", entry, children, ...extra });
const dialog = (
  id: string,
  label: string,
  entry: string,
  source: string,
  children: ManualOperation[],
  extra: Partial<ManualOperation> = {}
): ManualOperation => ({
  id,
  label,
  kind: "dialog",
  entry,
  sources: [source],
  children,
  ...extra,
});
const component = (name: string) => `${llm}components/${name}.vue`;
const metaComponent = (name: string) => `${metadata}components/${name}.vue`;

function iconPicker(
  id: string,
  label: string,
  entry: string,
  result: string
): ManualOperation {
  return dialog(
    id,
    label,
    entry,
    "src/components/common/IconPresetSelector.vue",
    [
      action(
        `${id}.filter`,
        "搜索 / 分类筛选图标",
        "输入搜索词或选择分类。",
        "筛选图标名称、路径与适用标签。",
        { inputs: [field("搜索"), field("分类")] }
      ),
      action(
        `${id}.copy`,
        "复制图标路径",
        "点击图标卡片右上的复制按钮。",
        "把图标路径复制到剪贴板。",
        { persistence: "写入系统剪贴板。" }
      ),
      action(`${id}.select`, "选择图标", "点击图标卡片。", result),
    ]
  );
}

function profileActions(prefix: string, source: string): ManualOperation[] {
  return [
    action(
      `${prefix}.select`,
      "选择渠道",
      "点击左侧渠道条目。",
      "右侧加载所选渠道；切换前触发当前草稿保存。",
      { sources: [source] }
    ),
    action(
      `${prefix}.toggle`,
      "启用 / 停用渠道",
      "点击左侧条目的启用开关。",
      "更新渠道启用状态。",
      { persistence: "立即提交启用状态。" }
    ),
    action(
      `${prefix}.reorder`,
      "调整渠道顺序",
      "按住左侧条目的拖拽柄上下拖动。",
      "保存新的渠道排列。",
      {
        persistence: "拖动完成后保存顺序。",
        sources: ["src/views/Settings/shared/ProfileSidebar.vue", source],
      }
    ),
    action(
      `${prefix}.retry`,
      "重试保存",
      "点击编辑区的「重试保存」。",
      "重新校验并提交当前草稿。",
      { condition: "保存失败且未发生配置冲突。" }
    ),
    action(
      `${prefix}.reload`,
      "放弃草稿并刷新",
      "点击编辑区的「放弃草稿并刷新」。",
      "用已保存配置替换当前草稿。",
      {
        condition: "保存失败。",
        persistence: "丢弃当前未保存修改并重新读取已保存配置。",
      }
    ),
    action(
      `${prefix}.delete`,
      "删除渠道",
      "点击当前渠道编辑区的删除按钮。",
      "删除当前渠道并选择剩余渠道。",
      {
        condition: "已选择渠道。",
        confirmation: "弹出删除确认，确认后执行。",
        persistence: "确认后删除持久化配置。",
      }
    ),
  ];
}

/** Shared media editor is documented at each actual point of use. */
function mediaEditor(prefix: string): ManualOperation {
  return group(
    `${prefix}.media`,
    "媒体生成参数",
    "展开媒体生成参数区域。",
    [
      action(
        `${prefix}.media.size`,
        "设置尺寸规则",
        "选择尺寸模式并填写对应选项。",
        "设置预设尺寸、尺寸约束、宽高比或 Gemini 图像配置。",
        {
          inputs: [
            field("模式选择", undefined, {
              options: [
                "不配置",
                "标准尺寸 (size)",
                "宽高比 (xAI)",
                "Gemini 模式",
              ],
            }),
            field("尺寸模式 / 预设列表 / 默认尺寸", undefined, {
              condition: "标准尺寸模式；尺寸模式可选仅限预设或自由输入。",
            }),
            field("最大宽高 / 步长 / 最大比例 / 最小最大像素", undefined, {
              condition: "标准尺寸的自由输入模式。",
            }),
            field(
              "宽高比列表 / 分辨率列表 / 默认比例 / 默认分辨率",
              undefined,
              { condition: "宽高比模式。" }
            ),
            field("宽高比列表 / 尺寸等级 / 默认比例 / 默认尺寸", undefined, {
              condition: "Gemini 模式。",
            }),
          ],
        }
      ),
      action(
        `${prefix}.media.parameters`,
        "配置参数可用性与默认值",
        "展开核心生成参数、高级与输出参数或视频生成参数，编辑支持状态与参数配置。",
        "保存当前模型支持的媒体参数。",
        {
          inputs: [
            field("参数支持状态", undefined, {
              options: ["不限制", "支持", "不支持"],
            }),
            field(
              "核心参数",
              "质量、风格、负向提示词、随机种子、迭代步数、引导系数。"
            ),
            field(
              "高级与输出参数",
              "背景 / 透明度、输入保真度、内容审核、输出格式、输出压缩、批量生成、流式预览图。"
            ),
            field(
              "视频参数",
              "时长、提示词增强、生成音频、水印、固定镜头、运动幅度。"
            ),
            field(
              "选项 / 默认值 / 范围 / 步长",
              "参数为支持状态时，按参数类型显示。"
            ),
            field(
              "时长模式",
              "选项模式可逐项添加 / 移除；范围模式配置最小值、最大值、步长和默认值。",
              { options: ["选项", "范围"] }
            ),
          ],
        }
      ),
      group(
        `${prefix}.media.options`,
        "编辑参数选项",
        "在选项列表中添加条目，或打开预设 / 批量导入。",
        [
          action(
            `${prefix}.media.option-edit`,
            "添加 / 移除选项",
            "在选项列表中添加或移除一行。",
            "更新选项的标签与值。",
            { inputs: [field("标签"), field("值")] }
          ),
          action(
            `${prefix}.media.option-preset`,
            "应用选项预设",
            "打开预设，选择追加或替换。",
            "把预设选项追加到现有列表或替换现有列表。"
          ),
          dialog(
            `${prefix}.media.option-import`,
            "批量导入选项",
            "点击批量导入。",
            metaComponent("OptionListEditor"),
            [
              action(
                `${prefix}.media.option-import.apply`,
                "追加 / 覆盖导入选项",
                "粘贴文本后点击追加导入或覆盖导入。",
                "解析换行、逗号、等号或制表符分隔的选项并回写父编辑器草稿。",
                {
                  inputs: [
                    field("选项文本"),
                    field("导入方式", undefined, { options: ["追加", "覆盖"] }),
                  ],
                }
              ),
              action(
                `${prefix}.media.option-import.cancel`,
                "取消选项导入",
                "点击取消。",
                "关闭导入弹窗并放弃本次输入。",
                { persistence: "关闭导入弹窗。" }
              ),
            ]
          ),
        ],
        { sources: [metaComponent("OptionListEditor")] }
      ),
    ],
    {
      sources: [metaComponent("MediaGenParamsEditor")],
      condition: "已启用图像、视频、音频或音乐生成能力中的至少一项。",
    }
  );
}

const modelEditor = dialog(
  "llm.model-edit",
  "编辑模型",
  "点击模型行的编辑按钮。",
  component("ModelEditDialog"),
  [
    action(
      "llm.model-edit.identity",
      "编辑模型基本信息",
      "在基本信息区域填写字段。",
      "更新模型标识、展示信息与令牌限制。",
      {
        inputs: [
          field("模型 ID", "必填。"),
          field("名称"),
          field("分组"),
          field("描述"),
          field("上下文长度"),
          field("最大输出 Token"),
        ],
      }
    ),
    action(
      "llm.model-edit.preset",
      "应用预设",
      "点击模型 ID 旁的「应用预设」，或按住 Shift 点击以覆盖匹配字段。",
      "普通点击补齐缺失的元数据，核对表单后保存。"
    ),
    action(
      "llm.model-edit.icon",
      "更换模型图标",
      "编辑图标路径，或点击「选择预设」。",
      "更新模型图标。",
      { inputs: [field("图标路径")] }
    ),
    iconPicker(
      "llm.model-edit.icon-picker",
      "选择模型预设图标",
      "模型图标 → 选择预设。",
      "填入当前模型草稿并关闭图标弹窗；随模型确认提交。"
    ),
    action(
      "llm.model-edit.capabilities",
      "设置模型能力",
      "切换能力开关。",
      "更新能力声明及相应参数区域。",
      { inputs: [field("能力开关", "按编辑器展示的能力选项设置。")] }
    ),
    action(
      "llm.model-edit.advanced",
      "编辑模型身份、输入限制与价格",
      "展开模型身份，或滚动到图片输入限制、自定义参数与价格配置。",
      "更新模型身份、输入限制、自定义参数和价格。",
      {
        inputs: [
          field("统一标识 / 固定版本", undefined, {
            condition: "Embedding 模型显示模型身份区域。",
          }),
          field("最大输入尺寸", "0 或清空表示不限制。", {
            range: "0–32768，步长 128",
          }),
          field("自定义参数 JSON"),
          field("输入价格 / 输出价格 / 请求价格 / 图像价格"),
        ],
      }
    ),
    action(
      "llm.model-edit.thinking",
      "设置思考能力",
      "在思考能力配置中选择模式，等级模式下编辑可用等级。",
      "决定智能体参数面板如何呈现思考 / 推理配置。",
      {
        inputs: [
          field("配置模式", undefined, {
            options: ["无", "开关模式", "预算模式", "等级模式"],
          }),
          field("可用等级", "支持选择或手动输入自定义等级。", {
            condition: "等级模式。",
            options: ["low", "medium", "high", "max"],
          }),
        ],
      }
    ),
    group(
      "llm.model-edit.postprocessing",
      "默认后处理规则",
      "滚动到默认配置 → 后处理规则。",
      [
        action(
          "llm.model-edit.postprocessing.toggle",
          "启用 / 停用后处理规则",
          "勾选规则开关。",
          "启用或停用规则，保留规则参数。",
          {
            inputs: [
              field("后处理规则", undefined, {
                options: AvailableFormatters.map(({ name }) => name),
              }),
            ],
          }
        ),
        action(
          "llm.model-edit.postprocessing.edit",
          "编辑后处理参数",
          "在已启用规则下编辑字段。",
          "更新发送前格式处理参数；支持换行、制表符与回车转义。",
          {
            inputs: AvailableFormatters.flatMap((formatter) =>
              (formatter.configFields ?? []).map((item) =>
                field(`${formatter.name} / ${item.label}`, undefined, {
                  condition: `已启用「${formatter.name}」。`,
                })
              )
            ),
          }
        ),
        action(
          "llm.model-edit.postprocessing.reset",
          "重置后处理参数",
          "点击字段旁重置按钮。",
          "将字段恢复为处理器默认值。",
          { confirmation: "确认重置后更新模型草稿。" }
        ),
      ],
      {
        sources: [
          "src/tools/agent-manager/components/parameters/PostProcessingPanel.vue",
          "src/shared/chat/pipeline/formatter-catalogue.ts",
        ],
        result: "规则用作 LLM Chat 专属默认配置，与智能体配置合并。",
      }
    ),
    group(
      "llm.model-edit.routing",
      "按用途配置请求路由",
      "打开模型请求路由区域。",
      [
        action(
          "llm.model-edit.route-set",
          "指定协议与端点",
          "为对应用途选择协议适配器并填写可选端点。",
          "该用途采用模型级请求路由。",
          {
            inputs: [
              field("用途", "按模型支持的操作列出。"),
              field("协议适配器"),
              field("专用端点"),
            ],
          }
        ),
        action(
          "llm.model-edit.route-reset",
          "恢复渠道默认",
          "点击对应路由的恢复渠道默认操作。",
          "清除该模型的路由覆盖，沿用渠道配置。"
        ),
      ],
      { sources: [component("ModelRoutingEditor")] }
    ),
    mediaEditor("llm.model-edit"),
    action(
      "llm.model-edit.save",
      "确认模型编辑",
      "点击「确定」。",
      "通过校验后回写模型列表并关闭弹窗。"
    ),
    action(
      "llm.model-edit.cancel",
      "取消模型编辑",
      "点击取消或关闭弹窗。",
      "放弃本次弹窗编辑。",
      { persistence: "保持打开弹窗前的模型配置。" }
    ),
  ],
  { persistence: dialogSave }
);

const operationMap: ManualOperationMap = {
  summary:
    "覆盖渠道与模型的三个工作区：模型渠道、OCR 渠道、模型元数据。每个节点记录入口、条件、结果与保存方式；字段和动态选项来自当前界面说明，真实路由复用 UI 导航声明。",
  operations: [
    {
      id: "llm",
      label: channelTabs[0].label,
      kind: "workspace",
      entry: "打开「渠道与模型」，选择「模型渠道」。",
      location: channelLocation("llm-service"),
      sources: [
        `${llm}LlmServiceSettings.vue`,
        `${llm}composables/useProfileEditor.ts`,
      ],
      persistence: autoSave,
      children: [
        ...profileActions("llm", `${llm}LlmServiceSettings.vue`),
        iconPicker(
          "llm.provider-icon",
          "选择供应商预设图标",
          "选择渠道 → 供应商图标 → 选择预设。",
          "写入渠道图标并关闭图标弹窗，随渠道自动保存。"
        ),
        dialog(
          "llm.create",
          "添加普通渠道",
          "左侧「添加渠道」下拉菜单 → 普通渠道。",
          component("CreateProfileDialog"),
          [
            action(
              "llm.create.blank",
              "从空白创建",
              "点击「从空白创建」。",
              "创建新渠道并在右侧打开编辑。",
              { persistence: "创建时提交新渠道，后续编辑自动保存。" }
            ),
            action(
              "llm.create.preset",
              "从预设创建",
              "选择 API 格式分类，再点击预设模板。",
              "使用模板创建渠道并打开编辑。",
              { persistence: "创建时提交模板配置，后续编辑自动保存。" }
            ),
          ]
        ),
        dialog(
          "llm.import",
          "导入渠道配置",
          "左侧「导入渠道文件」，或添加普通渠道弹窗的导入页；应用到当前渠道从 API 地址旁「导入渠道配置」进入。",
          component("ConfigImportPanel"),
          [
            action(
              "llm.import.input",
              "输入与解析配置",
              "粘贴配置或从剪贴板粘贴，也可选择配置文件。",
              "解析为候选渠道；可移除文件、清空输入或切换格式。",
              {
                inputs: [
                  field(
                    "配置文本",
                    "支持 cURL、环境变量、JSON、TOML 等已支持格式。"
                  ),
                  field("配置文件"),
                  field("格式"),
                ],
              }
            ),
            action(
              "llm.import.select",
              "选择并调整候选渠道",
              "勾选解析结果，修改候选名称与渠道类型。",
              "确定本次导入范围。",
              {
                inputs: [
                  field("勾选渠道"),
                  field("渠道名称"),
                  field("渠道类型"),
                ],
              }
            ),
            action(
              "llm.import.create",
              "创建选中渠道",
              "点击「创建选中渠道」。",
              "逐个保存所选渠道并选择首个成功项；部分失败单独报告。",
              {
                condition: "创建模式且存在有效候选。",
                persistence: "逐渠道写入持久化配置。",
              }
            ),
            action(
              "llm.import.apply",
              "应用到当前渠道",
              "当前渠道导入模式 → 点击「应用到当前渠道」。",
              "完整导出的渠道配置替换当前配置并保留当前 ID；文本导入按明确提供的字段更新。",
              {
                condition: "已选择普通渠道，导入模式为编辑。",
                persistence: autoSave,
              }
            ),
          ],
          { persistence: "输入与勾选保留在导入面板，点击创建或应用后提交。" }
        ),
        dialog(
          "llm.export",
          "导出渠道",
          "左侧「导出渠道」或当前编辑区的导出按钮。",
          component("LlmProfileExportDialog"),
          [
            action(
              "llm.export.select",
              "选择导出范围",
              "搜索并勾选渠道，或全选。",
              "确定导出渠道与密钥包含选项。",
              {
                inputs: [
                  field("搜索"),
                  field("渠道选择"),
                  field("包含密钥", "决定导出文件是否携带 API 密钥。"),
                ],
              }
            ),
            action(
              "llm.export.save",
              "导出配置文件",
              "点击导出按钮。",
              "导出所选渠道；当前选中渠道使用编辑草稿。"
            ),
          ],
          { persistence: "输出配置文件。" }
        ),
        group(
          "llm.physical",
          "普通渠道配置",
          "选择普通渠道，在右侧编辑。",
          [
            action(
              "llm.physical.basic",
              "编辑渠道基本信息",
              "编辑渠道名称、渠道类型与供应商图标。",
              "修改渠道基础配置。",
              {
                inputs: [
                  field("渠道名称", "必填。"),
                  field("渠道类型", "控制 API 格式与专用配置字段。", {
                    options: providerTypes
                      .filter((p) => p.type !== "virtual")
                      .map((p) => p.name),
                  }),
                  field("供应商图标", "可从图标选择器选择。"),
                ],
              }
            ),
            action(
              "llm.physical.address",
              "设置 API 地址",
              "编辑 API 地址，参考下方端点预览。",
              "修改请求使用的基础地址。",
              { inputs: [field("API 地址", "普通渠道必填。")] }
            ),
            action(
              "llm.physical.reset-address",
              "重置 API 地址",
              "点击 API 地址旁的「重置」。",
              "恢复当前渠道类型的默认地址。",
              { confirmation: "弹出确认后重置。" }
            ),
            action(
              "llm.physical.links",
              "打开供应商相关链接",
              "点击 API 地址下方的站点 / 文档链接。",
              "打开渠道关联的外部地址。",
              {
                condition: "当前渠道配置包含相关链接。",
                persistence: "仅打开链接。",
              }
            ),
            action(
              "llm.physical.tool-handling",
              "设置工具调用通道",
              "选择「工具调用通道」；VCP 文本模式下填写分布式注册确认。",
              "记录工具调用消费方式及分布式注册状态。",
              {
                inputs: [
                  field("工具调用通道", undefined, {
                    options: [
                      "自动检测",
                      "直连，AIO 消费工具调用",
                      "透明代理，AIO 消费原生调用",
                      "VCP 文本协议后端消费",
                      "上游消费原生工具调用",
                    ],
                  }),
                  field("AIO 工具分布式注册", undefined, {
                    condition: "工具调用通道为 VCP 文本协议。",
                    options: [
                      "尚未确认",
                      "已确认所用工具与方法全部注册",
                      "仅部分注册",
                      "未注册",
                    ],
                  }),
                ],
              }
            ),
            action(
              "llm.physical.provider-fields",
              "填写渠道专用字段",
              "在当前渠道类型的专用配置区填写。",
              "更新该 API 格式使用的附加参数。",
              {
                condition: "当前类型声明了专用配置字段。",
                sources: ["src/config/llm-providers.ts"],
                inputs: providerTypes.flatMap((provider) =>
                  (provider.configFields ?? []).map((item) =>
                    field(item.label, item.hint, {
                      condition: `渠道类型为「${provider.name}」。`,
                      ...(Array.isArray(item.options)
                        ? {
                            options: item.options.map((option) => option.label),
                          }
                        : {}),
                    })
                  )
                ),
              }
            ),
            action(
              "llm.physical.network",
              "设置网络方案",
              "展开网络设置，选择方案与代理行为。",
              "更新后续请求的网络配置。",
              {
                inputs: [
                  field("网络方案", undefined, {
                    options: ["自动", "代理", "原生"],
                  }),
                  field("放宽证书校验 / 强制 HTTP/1.1", undefined, {
                    condition: "网络方案为自动或代理。",
                  }),
                ],
              }
            ),
            dialog(
              "llm.headers",
              "自定义请求头",
              "展开网络设置 → 自定义请求头。",
              component("CustomHeadersEditor"),
              [
                action(
                  "llm.headers.edit",
                  "添加 / 删除 / 清空请求头",
                  "编辑键值行，使用新增、删除或清空操作。",
                  "更新弹窗中的请求头临时配置。",
                  {
                    inputs: [
                      field("Header 名称"),
                      field(
                        "Header 值",
                        "支持编辑器列出的动态模板变量与预览。"
                      ),
                    ],
                  }
                ),
                action(
                  "llm.headers.preset",
                  "应用请求头预设",
                  "选择预设。",
                  "把预设加入请求头编辑列表。"
                ),
                action(
                  "llm.headers.confirm",
                  "确认请求头",
                  "点击确定。",
                  "回写请求头并关闭弹窗。"
                ),
                action(
                  "llm.headers.cancel",
                  "取消请求头编辑",
                  "点击取消。",
                  "放弃弹窗临时修改。",
                  { persistence: "关闭弹窗。" }
                ),
              ],
              { persistence: dialogSave }
            ),
            dialog(
              "llm.endpoints",
              "高级 API 端点配置",
              "展开网络设置 → 高级端点。",
              component("CustomEndpointsEditor"),
              [
                action(
                  "llm.endpoints.edit",
                  "编辑端点",
                  "填写相对路径或完整 URL。",
                  "指定各操作使用的自定义端点；留空沿用默认计算。",
                  {
                    inputs: [
                      field(
                        "端点列表",
                        "聊天补全、Responses、Anthropic Messages、Gemini GenerateContent、文本补全、模型列表、Embedding、图像生成 / 编辑 / 变体、语音生成 / 转写 / 翻译、视频创建 / 状态 / 内容、Rerank、SystemOne、Decisions、Moderations。实际调用支持范围由当前适配器决定。"
                      ),
                    ],
                  }
                ),
                action(
                  "llm.endpoints.clear",
                  "清空端点覆盖",
                  "点击清空 / 重置操作。",
                  "清空临时端点列表，确认后生效。"
                ),
                action(
                  "llm.endpoints.confirm",
                  "确认端点",
                  "点击确定。",
                  "清理空值并回写端点配置。"
                ),
                action(
                  "llm.endpoints.cancel",
                  "取消端点编辑",
                  "点击取消。",
                  "放弃本次端点修改。",
                  { persistence: "关闭弹窗。" }
                ),
              ],
              { persistence: dialogSave }
            ),
            action(
              "llm.physical.keys",
              "填写 API Key",
              "在 API Key 输入区填写，离开输入框后解析。",
              "按逗号或换行拆分为密钥列表。",
              { inputs: [field("API Key", "多个密钥使用逗号或换行分隔。")] }
            ),
            action(
              "llm.physical.check-models",
              "检查模型列表",
              "点击 API Key 区域的「检查模型列表」。",
              "请求模型列表并显示可用性与结果摘要。",
              { persistence: "发起网络请求，结果用于本次检查。" }
            ),
          ],
          { condition: "已选择普通渠道。" }
        ),
        dialog(
          "llm.keys",
          "管理密钥状态",
          "点击 API Key 下方的「管理密钥状态」。",
          component("MultiKeyManagerDialog"),
          [
            action(
              "llm.keys.policy",
              "设置自动禁用与恢复",
              "调整自动熔断禁用开关与自动恢复时长。",
              "更新当前渠道的密钥管理策略。",
              {
                persistence: "直接更新密钥管理策略。",
                inputs: [
                  field("自动熔断禁用"),
                  field("自动恢复时长", undefined, {
                    condition: "自动熔断禁用已开启。",
                    options: [
                      "不自动恢复",
                      "30 秒",
                      "1 分钟",
                      "2 分钟",
                      "5 分钟",
                      "10 分钟",
                    ],
                  }),
                ],
              }
            ),
            action(
              "llm.keys.filter",
              "筛选并选择密钥",
              "输入搜索条件、选择状态并勾选密钥。",
              "确定本次批量操作范围。",
              {
                inputs: [
                  field("搜索"),
                  field("状态", undefined, {
                    options: ["全部状态", "健康可用", "手动禁用", "熔断禁用"],
                  }),
                  field("测试模型"),
                ],
                persistence: "只影响弹窗筛选与选择。",
              }
            ),
            dialog(
              "llm.keys.import",
              "导入密钥",
              "点击「批量导入密钥」。",
              component("MultiKeyManagerDialog"),
              [
                action(
                  "llm.keys.import.confirm",
                  "确认导入密钥",
                  "粘贴文本后点击导入。",
                  "按逗号或换行解析、去重并追加新密钥。",
                  { inputs: [field("密钥文本")] }
                ),
                action(
                  "llm.keys.import.cancel",
                  "取消密钥导入",
                  "点击取消。",
                  "关闭导入弹窗。",
                  { persistence: "放弃本次导入输入。" }
                ),
              ]
            ),
            action(
              "llm.keys.copy",
              "复制全部密钥",
              "点击导出 / 复制全部密钥操作。",
              "把所有密钥写入剪贴板。",
              { persistence: "写入系统剪贴板。" }
            ),
            action(
              "llm.keys.test",
              "测试单个 / 选中密钥",
              "选择测试模型，点击行内测试或测试选中。",
              "发起密钥测试并更新状态；进行中可停止。",
              {
                condition: "已选择测试模型；批量测试还需勾选密钥。",
                persistence: "发送真实模型请求并更新密钥状态。",
              }
            ),
            action(
              "llm.keys.stop",
              "停止密钥测试",
              "测试过程中点击停止。",
              "取消正在进行的密钥测试。",
              { condition: "正在批量测试。", persistence: "取消测试任务。" }
            ),
            action(
              "llm.keys.reset",
              "重置密钥状态",
              "点击行内重置，或重置全部自动禁用密钥。",
              "清除错误计数及自动禁用状态。",
              { persistence: "立即更新密钥状态。" }
            ),
            action(
              "llm.keys.toggle",
              "启用 / 禁用密钥",
              "点击行内开关，或启用全部 / 禁用全部。",
              "修改密钥手动启用状态。",
              { persistence: "立即更新密钥状态。" }
            ),
            action(
              "llm.keys.remove",
              "移除密钥",
              "点击行内删除、删除选中或清理自动禁用密钥。",
              "从渠道中移除对应密钥。",
              { confirmation: "点击后直接执行。", persistence: autoSave }
            ),
            action(
              "llm.keys.close",
              "关闭密钥管理",
              "点击关闭。",
              "关闭弹窗并取消测试；已执行的配置与状态操作保留。",
              { persistence: "密钥列表随渠道保存，策略与状态操作即时生效。" }
            ),
          ],
          {
            condition: "普通渠道已配置至少一个密钥。",
            persistence:
              "密钥列表回写渠道并自动保存；策略与密钥运行状态直接更新。",
          }
        ),
        group(
          "llm.models",
          "模型列表",
          "普通渠道编辑区 → 模型配置。",
          [
            dialog(
              "llm.models.add",
              "手动添加模型",
              "点击模型列表的手动添加。",
              component("BatchAddModelDialog"),
              [
                action(
                  "llm.models.add.input",
                  "输入模型列表",
                  "粘贴模型 ID 或 JSON，可从剪贴板粘贴或清空。",
                  "解析为候选模型。",
                  {
                    inputs: [
                      field(
                        "模型列表",
                        "支持换行 / 逗号分隔、JSON 数组、OpenAI 模型响应或配置字典。"
                      ),
                    ],
                  }
                ),
                action(
                  "llm.models.add.select",
                  "筛选并勾选模型",
                  "搜索，设置能力 / 添加状态筛选，按单项、分组或全选勾选。",
                  "确定待添加模型。",
                  {
                    inputs: [
                      field("搜索"),
                      field("能力筛选"),
                      field("添加状态"),
                    ],
                  }
                ),
                action(
                  "llm.models.add.confirm",
                  "添加选中模型",
                  "点击添加选中模型。",
                  "把所选模型加入当前渠道。"
                ),
                action(
                  "llm.models.add.cancel",
                  "取消添加",
                  "点击取消。",
                  "关闭弹窗并放弃本次选择。",
                  { persistence: "关闭弹窗。" }
                ),
              ],
              { persistence: dialogSave }
            ),
            dialog(
              "llm.models.fetch",
              "从 API 获取模型",
              "点击模型列表的获取模型操作。",
              component("ModelFetcherDialog"),
              [
                action(
                  "llm.models.fetch.select",
                  "筛选 API 模型与移除项",
                  "搜索 / 筛选，展开分组，按单项、分组或全选勾选；可标记已添加模型的移除。",
                  "形成添加与移除清单。",
                  {
                    inputs: [
                      field("搜索 / 能力 / 状态"),
                      field("新增选择 / 已有模型移除标记"),
                    ],
                  }
                ),
                action(
                  "llm.models.fetch.copy",
                  "复制 API 响应",
                  "选择复制适配后 JSON 或原始响应。",
                  "把响应写入剪贴板。",
                  { persistence: "写入系统剪贴板。" }
                ),
                action(
                  "llm.models.fetch.confirm",
                  "确认模型变更",
                  "点击确认。",
                  "合并所选新增模型并移除标记项。"
                ),
                action(
                  "llm.models.fetch.cancel",
                  "取消 API 模型变更",
                  "点击取消。",
                  "关闭弹窗，放弃本次增删选择；获取时已同步的已有模型端点声明保留。",
                  {
                    persistence:
                      "本次选择未提交；已同步端点声明随渠道自动保存。",
                  }
                ),
              ],
              {
                persistence:
                  "获取成功时先同步已有模型的远端端点声明；确认弹窗后再提交选中的新增与移除，均随渠道自动保存。",
                result:
                  "请求远端模型列表并打开候选选择；已有模型的远端端点声明同步至渠道草稿。",
                sources: [
                  component("ModelFetcherDialog"),
                  `${llm}composables/useModelEditor.ts`,
                ],
              }
            ),
            action(
              "llm.models.group",
              "展开 / 折叠模型分组",
              "点击模型分组标题。",
              "切换分组展开状态。",
              { persistence: "改变列表展示。" }
            ),
            action(
              "llm.models.presets",
              "批量应用预设",
              "点击模型列表的「批量应用预设」，或按住 Shift 点击以覆盖匹配字段。",
              "普通点击补齐当前渠道模型缺失的元数据。",
              { confirmation: "核对弹层中的操作后确认。" }
            ),
            dialog(
              "llm.models.protocol",
              "批量设置 Chat 请求协议",
              "点击模型列表的批量协议设置。",
              component("BatchRouteBindingDialog"),
              [
                action(
                  "llm.models.protocol.confirm",
                  "确认批量协议",
                  "选择请求协议及可选专用端点后点击确定。",
                  "批量更新当前列表模型的 Chat 路由。",
                  {
                    inputs: [
                      field("请求协议"),
                      field("专用端点", "可选，例如 /v1/responses。"),
                    ],
                  }
                ),
                action(
                  "llm.models.protocol.cancel",
                  "取消批量协议",
                  "点击取消。",
                  "放弃本次批量协议修改。",
                  { persistence: "关闭弹窗。" }
                ),
              ],
              { persistence: dialogSave }
            ),
            action(
              "llm.models.delete",
              "删除单个模型",
              "点击模型行的删除按钮。",
              "移除该模型。",
              { confirmation: "点击后直接从草稿移除。" }
            ),
            action(
              "llm.models.delete-group",
              "删除模型分组",
              "点击分组的删除按钮。",
              "移除该分组中的模型。",
              { confirmation: "确认删除分组后执行。" }
            ),
            action(
              "llm.models.clear",
              "清空模型列表",
              "点击模型列表的清空操作。",
              "移除当前渠道全部模型。",
              { confirmation: "确认清空后执行。" }
            ),
            modelEditor,
            dialog(
              "llm.probe",
              "模型测试",
              "点击模型行测试或模型列表的批量检查。",
              component("ModelProbeDialog"),
              [
                action(
                  "llm.probe.options",
                  "设置测试参数",
                  "选择端点类型、流式开关、并发数与媒体请求许可。",
                  "确定本次测试方式。",
                  {
                    inputs: [
                      field("端点类型", "自动或指定端点。"),
                      field("流式", undefined, {
                        condition: "所选端点支持流式。",
                      }),
                      field("并发数"),
                      field(
                        "允许有费用的媒体测试",
                        "默认关闭，开启后允许对应媒体请求。"
                      ),
                    ],
                  }
                ),
                action(
                  "llm.probe.select",
                  "筛选与选择测试模型",
                  "搜索并勾选模型，或选择筛选结果。",
                  "确定批量测试范围。",
                  {
                    condition: "测试选择在运行期间受限。",
                    inputs: [field("搜索"), field("模型选择")],
                  }
                ),
                action(
                  "llm.probe.run",
                  "测试单个 / 选中 / 筛选模型",
                  "点击行内测试、测试选中或测试全部筛选结果。",
                  "发送真实请求并记录测试结果。",
                  { persistence: "发起网络请求，可能产生模型调用费用。" }
                ),
                action(
                  "llm.probe.stop",
                  "停止模型测试",
                  "测试过程中点击停止。",
                  "取消本次测试。",
                  { condition: "正在测试。" }
                ),
                action(
                  "llm.probe.details",
                  "查看测试详情",
                  "展开结果详情。",
                  "查看协议、耗时、摘要与错误信息。"
                ),
                action(
                  "llm.probe.apply",
                  "应用成功路由",
                  "点击单项应用或应用选中结果。",
                  "把可应用的成功结果写入模型路由配置。",
                  {
                    condition: "结果中存在可转换为模型路由的成功记录。",
                    persistence: autoSave,
                  }
                ),
                action(
                  "llm.probe.close",
                  "关闭模型测试",
                  "点击关闭。",
                  "关闭测试弹窗。"
                ),
              ],
              {
                persistence:
                  "测试设置与结果用于当前测试；应用成功路由才修改渠道配置。",
              }
            ),
          ],
          {
            condition: "已选择普通渠道。",
            sources: [
              component("ModelList"),
              `${llm}composables/useModelEditor.ts`,
            ],
          }
        ),
        group(
          "llm.virtual",
          "组合渠道",
          "添加渠道下拉菜单 → 组合渠道，或选择已有组合渠道。",
          [
            action(
              "llm.virtual.create",
              "创建组合渠道",
              "在添加菜单选择「组合渠道」。",
              "创建组合渠道并打开主备配置。",
              { persistence: "创建时保存新渠道，后续编辑自动保存。" }
            ),
            action(
              "llm.virtual.basic",
              "编辑组合渠道基本信息",
              "编辑名称与供应商图标。",
              "更新组合渠道展示信息。",
              {
                condition: "已选择组合渠道。",
                inputs: [field("渠道名称", "必填。"), field("供应商图标")],
              }
            ),
            action(
              "llm.virtual.budget",
              "设置尝试次数与时限",
              "编辑最多尝试、总时限和单次时限。",
              "限制主备尝试预算。",
              {
                condition: "已选择组合渠道。",
                inputs: [
                  field("最多尝试", undefined, { range: "1–20 次" }),
                  field("总时限", undefined, { range: "1–3600 秒" }),
                  field("单次时限", undefined, { range: "1–3600 秒" }),
                ],
              }
            ),
            action(
              "llm.virtual.members",
              "选择成员渠道",
              "在成员渠道中选择已有普通渠道。",
              "更新组合渠道成员。",
              {
                condition: "已选择组合渠道。",
                inputs: [field("成员渠道", "列表展示普通渠道及其停用状态。")],
              }
            ),
            action(
              "llm.virtual.model-add",
              "添加逻辑模型",
              "点击逻辑模型区域的「添加模型」。",
              "创建带有独立 ID 的逻辑模型。",
              { condition: "已选择组合渠道。" }
            ),
            action(
              "llm.virtual.model-edit",
              "设置逻辑模型与主备候选",
              "编辑名称、用途，并选择主备模型。",
              "保存用途与候选绑定，显示配置可用性；切换用途会清空原用途绑定。",
              {
                condition: "组合渠道已有逻辑模型。",
                inputs: [
                  field("逻辑模型名称"),
                  field("用途", undefined, {
                    options: ["对话", "向量", "重排", "语音转写", "决策"],
                  }),
                  field("主备模型", "选中候选时自动加入其所属渠道到成员列表。"),
                ],
              }
            ),
            action(
              "llm.virtual.model-order",
              "调整主备顺序",
              "点击候选模型的上移 / 下移按钮。",
              "按显示顺序确定尝试顺序。",
              { condition: "已绑定主备候选。" }
            ),
            action(
              "llm.virtual.model-remove",
              "移除逻辑模型",
              "点击逻辑模型右侧「移除」。",
              "删除该逻辑模型及其候选绑定。",
              {
                condition: "组合渠道已有逻辑模型。",
                confirmation: "点击后直接从草稿移除。",
              }
            ),
          ],
          {
            sources: [
              component("VirtualChannelEditor"),
              `${llm}composables/useProfileEditor.ts`,
            ],
          }
        ),
        dialog(
          "llm.help",
          "查看说明与深链示例",
          "点击左侧「查看说明」。",
          component("LlmServiceInfoDialog"),
          [
            action(
              "llm.help.copy",
              "复制深链格式 / 示例",
              "在说明中复制深链格式或示例。",
              "复制渠道导入链接格式供分享配置使用。"
            ),
          ],
          { persistence: "仅查看与复制说明。" }
        ),
        dialog(
          "llm.deep-link",
          "外部链接导入确认",
          "通过系统收到渠道导入深链后进入。",
          component("LlmDeepLinkConfirmDialog"),
          [
            action(
              "llm.deep-link.confirm",
              "确认深链导入",
              "检查导入信息，点击「确认添加」。",
              "保存新渠道并跳转到模型渠道页面；相同地址与首个密钥的重复配置会被拦截。",
              {
                condition: "待导入配置存在且与已有配置未重复。",
                persistence: "确认后由深链导入流程保存。",
              }
            ),
            action(
              "llm.deep-link.cancel",
              "取消深链导入",
              "点击取消。",
              "结束本次导入。",
              { persistence: "关闭确认弹窗。" }
            ),
          ],
          { condition: "外部渠道导入链接触发。", persistence: "等待用户确认。" }
        ),
      ],
    },
    {
      id: "ocr",
      label: channelTabs[1].label,
      kind: "workspace",
      entry: "打开「渠道与模型」，选择「OCR 渠道」。",
      location: channelLocation("ocr-service"),
      sources: [`${ocr}OcrServiceSettings.vue`],
      persistence: autoSave,
      children: [
        ...profileActions("ocr", `${ocr}OcrServiceSettings.vue`),
        dialog(
          "ocr.create",
          "添加 OCR 渠道",
          "点击左侧添加按钮，打开「选择创建方式」。",
          `${ocr}OcrServiceSettings.vue`,
          [
            action(
              "ocr.create.preset",
              "从预设创建 OCR 渠道",
              "选择预设模板。",
              "填入模板配置并打开编辑。"
            ),
            action(
              "ocr.create.blank",
              "从空白创建 OCR 渠道",
              "点击「从空白创建」。",
              "建立默认 OCR 草稿并打开编辑。"
            ),
          ]
        ),
        action(
          "ocr.basic",
          "设置 OCR 服务信息",
          "选择渠道，编辑名称与服务类型。",
          "更新服务类型及其配置区域。",
          {
            condition: "已选择 OCR 渠道。",
            inputs: [
              field("服务名称", "必填。"),
              field("服务类型", "选项来自 OCR provider 注册表。"),
            ],
          }
        ),
        action(
          "ocr.credentials",
          "配置标准 OCR 接口",
          "在标准服务配置区填写端点与凭据。",
          "保存后供后续 OCR 请求使用。",
          {
            condition: "服务类型为标准 provider。",
            inputs: [
              field("API 端点", "必填。"),
              field("API Key"),
              field("API Secret", undefined, { condition: "百度 OCR。" }),
            ],
          }
        ),
        action(
          "ocr.scheduling",
          "设置并发与延迟",
          "编辑并发数与请求延迟。",
          "更新 OCR 请求调度参数。",
          {
            condition: "已选择 OCR 渠道。",
            inputs: [
              field("并发数", undefined, { range: "1–10" }),
              field("请求延迟", undefined, { range: "0–5000 ms，步长 100 ms" }),
            ],
          }
        ),
        group(
          "ocr.custom",
          "自定义 OCR 请求",
          "把服务类型切换为自定义，编辑请求配置。",
          [
            action(
              "ocr.custom.request",
              "设置请求方法与 URL",
              "选择 HTTP 方法并填写 URL 模板。",
              "定义 OCR 请求入口。",
              {
                inputs: [
                  field("HTTP 方法", undefined, { options: ["POST", "PUT"] }),
                  field("URL 地址", "必填；支持编辑器提示的模板变量。"),
                ],
              }
            ),
            action(
              "ocr.custom.variables",
              "添加 / 移除请求变量",
              "点击添加变量或行内删除，编辑变量属性。",
              "定义请求模板可用的变量与默认值。",
              {
                inputs: [
                  field("变量名"),
                  field("显示名称"),
                  field("类型", undefined, {
                    options: ["字符串", "布尔值", "枚举"],
                  }),
                  field("默认值"),
                ],
              }
            ),
            action(
              "ocr.custom.headers",
              "添加 / 移除请求头",
              "编辑请求头键值，新增或删除条目。",
              "定义发送的 HTTP headers。",
              { inputs: [field("请求头名称"), field("请求头值")] }
            ),
            action(
              "ocr.custom.body",
              "编辑请求体模板",
              "填写请求体，使用格式化或加载示例按钮。",
              "保存 OCR 请求体模板。",
              { inputs: [field("请求体模板", "使用编辑器展示的变量语法。")] }
            ),
            action(
              "ocr.custom.result",
              "设置结果提取路径",
              "填写结果路径。",
              "从返回 JSON 中提取识别文本。",
              { inputs: [field("结果路径", "必填。")] }
            ),
            action(
              "ocr.custom.icon",
              "选择自定义 OCR 图标",
              "编辑图标路径或点击「选择文件」。",
              "更新自定义服务图标。",
              { inputs: [field("图标路径")] }
            ),
          ],
          {
            condition: "服务类型为 custom 且请求配置已初始化。",
            sources: [`${ocr}components/CustomOcrRequestEditor.vue`],
          }
        ),
      ],
    },
    {
      id: "metadata",
      label: channelTabs[2].label,
      kind: "workspace",
      entry: "打开「渠道与模型」，选择「模型元数据」。",
      location: channelLocation("model-metadata"),
      sources: [`${metadata}ModelMetadataSettings.vue`],
      persistence: "列表筛选仅改变视图；规则与元数据源通过对应操作保存。",
      children: [
        action(
          "metadata.filter",
          "查找、排序与浏览规则",
          "使用搜索、来源 / 启用筛选、排序、网格 / 列表切换与分页。",
          "定位需要查看或编辑的规则。",
          {
            inputs: [
              field("搜索"),
              field("启用 / 来源筛选"),
              field("排序", undefined, {
                options: ["优先级", "类型", "名称", "创建时间"],
              }),
              field("视图 / 分页"),
            ],
          }
        ),
        action(
          "metadata.match",
          "测试规则匹配",
          "开启测试模式，输入模型 ID 与 provider。",
          "在规则列表中查看匹配结果。",
          { inputs: [field("模型 ID"), field("Provider")] }
        ),
        action(
          "metadata.toggle",
          "启用 / 停用规则",
          "切换规则卡片开关。",
          "更新规则参与匹配的状态。",
          { persistence: "保存规则启用状态。" }
        ),
        action(
          "metadata.delete",
          "删除规则",
          "点击规则卡片的删除。",
          "删除该规则。",
          { confirmation: "弹出删除确认。", persistence: "确认后删除规则。" }
        ),
        action(
          "metadata.restore",
          "恢复来源规则",
          "点击已覆盖规则的恢复操作。",
          "移除自定义覆盖，恢复来源 / 内置规则。",
          {
            condition: "规则存在可恢复的覆盖。",
            confirmation: "弹出恢复确认。",
            persistence: "确认后保存恢复结果。",
          }
        ),
        dialog(
          "metadata.editor",
          "添加 / 编辑元数据规则",
          "点击工具栏「添加配置」，或规则卡片的编辑按钮。",
          metaComponent("ModelMetadataConfigEditor"),
          [
            action(
              "metadata.editor.match",
              "设置匹配条件",
              "填写匹配类型、匹配值与优先级。",
              "定义规则匹配范围与合并顺序。",
              {
                inputs: [
                  field("匹配类型", undefined, {
                    options: [
                      "Provider",
                      "精确模型",
                      "模型前缀",
                      "包含匹配",
                      "正则",
                    ],
                  }),
                  field("匹配值", "必填；正则类型遵循编辑器提示。"),
                  field("优先级"),
                  field("分组名称"),
                  field("启用状态"),
                  field("规则描述"),
                ],
              }
            ),
            action(
              "metadata.editor.icon",
              "选择规则图标",
              "填写图标路径，或点击文件 / 预设。",
              "把图标填入当前规则草稿。",
              { inputs: [field("图标路径")] }
            ),
            action(
              "metadata.editor.properties",
              "编辑规则属性",
              "切换能力开关，填写扩展配置或原始 JSON。",
              "定义规则提供的能力与模型属性。",
              {
                inputs: [
                  field("能力"),
                  field("上下文长度"),
                  field("分词器"),
                  field("推荐用途"),
                  field("模型描述"),
                  field("原始 JSON", "解析错误在编辑器中显示。"),
                ],
              }
            ),
            mediaEditor("metadata.editor"),
            action(
              "metadata.editor.save",
              "保存配置",
              "点击「保存配置」。",
              "通过匹配值等校验后保存规则；失败保留编辑器。"
            ),
            action(
              "metadata.editor.cancel",
              "取消规则编辑",
              "点击取消。",
              "关闭编辑器，放弃当前草稿。",
              { persistence: "关闭编辑器。" }
            ),
          ],
          { persistence: ruleSave }
        ),
        dialog(
          "metadata.sources",
          "管理元数据源",
          "点击工具栏「元数据源」。",
          metaComponent("ModelMetadataSourcesDialog"),
          [
            action(
              "metadata.sources.toggle",
              "启用 / 停用元数据源",
              "切换来源启用开关。",
              "保存状态；首次启用且没有本地目录时拉取数据。",
              { persistence: "保存来源状态，必要时下载目录。" }
            ),
            action(
              "metadata.sources.auto",
              "设置自动更新",
              "切换来源自动更新开关。",
              "保存来源自动更新设置。",
              { condition: "来源已启用。", persistence: "保存自动更新选项。" }
            ),
            action(
              "metadata.sources.update",
              "拉取 / 检查更新",
              "点击来源的更新操作。",
              "获取外部规则目录；现有模型通过「刷新模型配置」应用变化。",
              { persistence: "写入来源本地目录。" }
            ),
            action(
              "metadata.sources.clear",
              "清除来源本地数据",
              "点击来源的清除操作。",
              "移除本地目录，该源规则退出后续匹配。",
              {
                confirmation: "弹出清除来源确认。",
                persistence: "确认后删除来源本地目录。",
              }
            ),
            action(
              "metadata.sources.home",
              "访问来源主页",
              "点击来源主页链接。",
              "打开来源网站。",
              { persistence: "打开外部链接。" }
            ),
            action(
              "metadata.sources.close",
              "关闭元数据源",
              "点击关闭。",
              "返回规则列表，保留已执行的来源操作。"
            ),
          ]
        ),
        dialog(
          "metadata.presets",
          "查看预设 / 选择图标",
          "点击工具栏「查看预设」，或规则编辑器中的「预设」。",
          `${metadata}ModelMetadataSettings.vue`,
          [
            action(
              "metadata.presets.filter",
              "搜索 / 分类浏览预设",
              "输入搜索词或选择图标分类。",
              "筛选当前可见的图标预设。",
              {
                sources: ["src/components/common/IconPresetSelector.vue"],
                inputs: [field("搜索"), field("分类")],
              }
            ),
            action(
              "metadata.presets.copy",
              "复制预设图标路径",
              "点击图标卡片右上角复制按钮。",
              "把图标路径复制到剪贴板。",
              {
                sources: ["src/components/common/IconPresetSelector.vue"],
                persistence: "写入系统剪贴板。",
              }
            ),
            action(
              "metadata.presets.select",
              "选择预设图标",
              "编辑规则时在预设浏览器中选择图标。",
              "把图标填入当前规则；从工具栏进入时用于浏览预设。",
              {
                condition: "规则编辑器打开时，选择结果写入规则草稿。",
                persistence: "规则草稿随「保存配置」提交。",
              }
            ),
          ]
        ),
        dialog(
          "metadata.coverage",
          "覆盖分析",
          "点击工具栏「覆盖分析」。",
          metaComponent("CoverageAnalysisDialog"),
          [
            action(
              "metadata.coverage.filter",
              "筛选覆盖情况",
              "输入搜索条件，选择匹配、渠道与属性筛选。",
              "查看当前模型的规则覆盖情况。",
              {
                inputs: [
                  field("搜索"),
                  field("匹配状态"),
                  field("渠道"),
                  field("属性"),
                ],
              }
            ),
            action(
              "metadata.coverage.copy",
              "复制模型与列表",
              "点击复制 ID 或复制当前可见列表。",
              "把模型 ID 或筛选列表复制到剪贴板。",
              { persistence: "写入系统剪贴板。" }
            ),
            action(
              "metadata.coverage.chain",
              "查看规则合并链与最终属性",
              "展开模型的匹配链 / 最终规则详情。",
              "查看属性来自哪些规则以及合并结果。",
              {
                sources: [
                  metaComponent("CoverageAnalysisDialog"),
                  metaComponent("RuleMergeChain"),
                ],
              }
            ),
            action(
              "metadata.coverage.edit",
              "从合并链编辑规则",
              "点击合并链中的规则编辑。",
              "打开对应规则编辑器，保存方式沿用规则编辑。"
            ),
            action(
              "metadata.coverage.create",
              "为未覆盖模型创建规则",
              "点击未覆盖模型的创建规则操作。",
              "预填匹配信息并打开规则编辑器。"
            ),
          ]
        ),
        dialog(
          "metadata.import",
          "导入元数据配置",
          "点击工具栏「导入配置」并选择 JSON 文件。",
          `${metadata}ModelMetadataSettings.vue`,
          [
            action(
              "metadata.import.preview",
              "检查导入诊断",
              "查看导入预览中的配置与诊断信息。",
              "确认可导入规则及需要修复的问题。"
            ),
            action(
              "metadata.import.confirm",
              "确认导入配置",
              "点击确认导入。",
              "保存导入规则。",
              {
                condition: "预览通过校验，存在阻断诊断时确认按钮禁用。",
                persistence: "确认后保存规则集合。",
              }
            ),
            action(
              "metadata.import.cancel",
              "取消元数据导入",
              "点击取消。",
              "关闭预览并放弃本次导入。"
            ),
          ]
        ),
        action(
          "metadata.export",
          "导出元数据配置",
          "点击工具栏「导出配置」。",
          "下载当前规则存储的 JSON 配置。",
          { persistence: "输出 JSON 文件。" }
        ),
        dialog(
          "metadata.refresh",
          "刷新模型配置",
          "点击工具栏「刷新模型配置」。",
          metaComponent("ModelMetadataRefreshPreviewDialog"),
          [
            action(
              "metadata.refresh.select",
              "选择待刷新模型",
              "在预览中勾选需要应用的模型。",
              "预览仅列出绑定方式为跟随源且配置有变化的模型。",
              { inputs: [field("待更新模型选择")] }
            ),
            action(
              "metadata.refresh.apply",
              "应用选中更新",
              "点击应用选中。",
              "按渠道保存模型变化；部分失败会报告失败渠道。",
              {
                condition: "已勾选发生变化的跟随源模型。",
                persistence:
                  "按渠道分组写回模型配置；已填充字段按刷新合并策略保留。",
              }
            ),
            action(
              "metadata.refresh.cancel",
              "取消模型刷新",
              "点击取消。",
              "关闭预览并放弃本次刷新。"
            ),
          ]
        ),
        action(
          "metadata.reset",
          "重置为默认",
          "点击工具栏「重置为默认」。",
          "清除自定义规则并恢复默认规则。",
          {
            confirmation: "弹出重置确认。",
            persistence: "确认后保存默认规则集合。",
          }
        ),
      ],
    },
  ],
  workflows: [
    {
      id: "connect-model",
      label: "接入一个模型渠道",
      goal: "创建普通渠道、填写连接信息、添加模型并验证请求。",
      steps: [
        {
          operation: "llm.create.preset",
          instruction: "选择匹配的 API 格式与模板。",
        },
        {
          operation: "llm.physical.address",
          instruction: "填写服务提供方的 API 地址。",
        },
        { operation: "llm.physical.keys", instruction: "填写自己的 API Key。" },
        {
          operation: "llm.models.fetch",
          instruction: "从 API 获取模型，选择后确认添加。",
        },
        {
          operation: "llm.probe.run",
          instruction: "打开模型测试，检查所需模型并查看结果。",
        },
        {
          operation: "llm.probe.apply",
          instruction: "有可应用的成功记录时，把成功路由写入模型配置。",
        },
      ],
    },
    {
      id: "failover",
      label: "配置主备模型",
      goal: "把现有普通渠道组合为下游可选择的逻辑模型。",
      steps: [
        { operation: "llm.virtual.create", instruction: "创建组合渠道。" },
        {
          operation: "llm.virtual.budget",
          instruction: "设置尝试次数及总时限、单次时限。",
        },
        {
          operation: "llm.virtual.model-add",
          instruction: "添加一个逻辑模型。",
        },
        {
          operation: "llm.virtual.model-edit",
          instruction: "选择用途，再选择主备模型。",
        },
        {
          operation: "llm.virtual.model-order",
          instruction: "调整尝试顺序，查看配置可用性与保存状态。",
        },
      ],
    },
    {
      id: "custom-ocr",
      label: "接入自定义 OCR",
      goal: "把自定义 HTTP 接口配置为 OCR 渠道。",
      steps: [
        { operation: "ocr.create.blank", instruction: "添加空白 OCR 渠道。" },
        {
          operation: "ocr.basic",
          instruction: "填写名称，选择自定义服务类型。",
        },
        { operation: "ocr.custom.request", instruction: "填写方法与 URL。" },
        {
          operation: "ocr.custom.headers",
          instruction: "填写接口需要的请求头。",
        },
        {
          operation: "ocr.custom.body",
          instruction: "按接口格式配置图片与其他请求参数。",
        },
        {
          operation: "ocr.custom.result",
          instruction: "设置结果提取路径并查看自动保存状态。",
        },
      ],
    },
    {
      id: "refresh-metadata",
      label: "更新元数据并应用到模型",
      goal: "获取来源目录，检查覆盖情况，再刷新跟随源的模型。",
      steps: [
        {
          operation: "metadata.sources.update",
          instruction: "打开元数据源，拉取所需来源。",
        },
        {
          operation: "metadata.coverage.chain",
          instruction: "打开覆盖分析，检查目标模型的匹配链与最终属性。",
        },
        {
          operation: "metadata.refresh.select",
          instruction: "打开刷新模型配置，选择发生变化的跟随源模型。",
        },
        {
          operation: "metadata.refresh.apply",
          instruction: "应用更新，检查保存结果。",
        },
      ],
    },
    {
      id: "fix-metadata",
      label: "补充未覆盖的模型规则",
      goal: "从覆盖分析定位缺口并创建可复用规则。",
      steps: [
        {
          operation: "metadata.coverage.filter",
          instruction: "筛选未覆盖模型。",
        },
        {
          operation: "metadata.coverage.create",
          instruction: "从目标模型创建规则。",
        },
        {
          operation: "metadata.editor.properties",
          instruction: "填写能力、上下文与需要的媒体参数。",
        },
        {
          operation: "metadata.editor.save",
          instruction: "保存配置，再查看覆盖分析中的合并结果。",
        },
      ],
    },
    {
      id: "save-error",
      label: "处理渠道保存失败",
      goal: "区分普通保存错误与配置冲突，选择重试或重新加载。",
      steps: [
        {
          operation: "llm.retry",
          instruction: "普通保存错误修正字段后重试；冲突状态下该入口隐藏。",
        },
        {
          operation: "llm.reload",
          instruction: "需要采用已保存配置时，放弃草稿并刷新。",
        },
      ],
    },
  ],
};

export default operationMap;
