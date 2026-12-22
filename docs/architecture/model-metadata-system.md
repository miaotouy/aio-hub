# 模型元数据系统架构

> **状态**: Stable（v3 分层目录与跨端物化已落地）
> **最后更新**: 2026-12-21

---

## 1. 模块概览

模型元数据系统负责维护模型元数据目录，并在模型创建、导入、刷新或显式应用预设时把匹配结果物化到模型对象。内置规则随应用版本自动更新，只有用户修改过（override）、删除过（屏蔽）或自定义的规则保留；业务运行时读取已保存模型的图标、分组、能力、分词器、上下文长度、输出上限、请求家族和媒体生成参数，不会因全局规则更新而隐式改变。

### v3 生命周期与跨端边界

```text
当前应用版本内置目录（随版本自动重载）+ 本地 override + 屏蔽 + 自定义规则
                    │
                    ├─ 设置分析、覆盖分析与导入诊断
                    └─ 创建 / 导入 / 刷新 / 显式应用预设
                                       │
                                       v
                         LlmModelInfo 元数据快照与 metadataBinding
                                       │
                                       v
                 聊天、Token、请求家族、图标/分组、媒体生成运行时
```

- `packages/model-metadata-core` 是桌面与移动端共享的规则编译、迁移、目录同步和模型物化实现；两端不再维护第二套匹配或合并算法。
- `metadataBinding.mode` 为 `manual`、`fillMissing` 或 `followSource`。只有 `followSource` 的 `managedPaths` 可在用户确认的模型刷新中更新；模型编辑后变动的字段会脱离受管状态。
- `fillMissing` 将空白字符串、空的思考等级列表和空媒体参数对象视为待填项；已有等级、能力的显式 `false`、数值 `0` 和主动清空的协议偏好保留原值。模型编辑表单只写入用户实际操作的能力开关，未配置的开关显示为关闭，供应用预设时填充。
- 桌面模型编辑页的“应用预设”和渠道模型列表的“批量应用预设”默认只补齐缺失的元数据。按住 Shift 点击可覆盖预设中有匹配值的字段。两种操作均保留模型的绑定模式。单模型在编辑表单中预览，点击确定后保存；批量操作经确认后写入当前渠道。自动导入与目录刷新沿用各自的绑定策略。
- `mediaGenParams` 在首次物化后成为模型对象快照。媒体生成器运行时只读取模型自身字段，不读取或回退到全局规则。
- 移动端使用相同的核心和 v3 存储；渠道预设、API 拉取和手动新增模型均通过共享物化入口写入快照。

### 核心特性

- **规则匹配**：支持 Provider / 精确模型 / 前缀 / 包含 / 正则五种匹配模式
- **优先级合并与分层覆盖**：多条规则同时命中时按稳定顺序合并；对象递归合并，数组整体替换，并支持 `unsetPaths`。用户自定义规则与本地 override 优先级高于内置规则与渠道分组，保障用户个性化分类不被覆盖。
- **独占规则**：`exclusive: true` 可截断优先级更低的所有匹配，实现"完全覆盖"语义
- **v3 分层持久化**：内置目录随版本重载，本地仅持久化 override、屏蔽项和自定义规则
- **全量内置目录自动更新与刷新预览**：内置元数据目录随版本升级自动应用；设置界面提供覆盖分析视图、合并链与最终规则详情透视，以及模型刷新预览弹窗（`ModelMetadataRefreshPreviewDialog`），支持受管属性的精准回写确认。
- **主流模型生态收录**：内置目录覆盖 GPT-6.3 Astra、Claude Fable / Mythos 5.2 与 Haiku 5.5、Gemini 4、Qwen4-Max、Kimi K3.1 Pro、DeepSeek V4/V4.1、GLM 等系列；能力、限制与价格按具体型号维护。
- **迁移与自动更新**：v2 规则可迁移为 v3；内置目录在加载时自动切换为当前应用版本，用户改动不被覆盖

### 文件清单

| 文件                                                                                                                                                                             | 职责                                               |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| [`src/types/model-metadata.ts`](../../src/types/model-metadata.ts)                                                                                                               | 全部 TypeScript 类型定义                           |
| [`src/config/model-metadata-presets/index.ts`](../../src/config/model-metadata-presets/index.ts)                                                                                 | 出厂默认规则聚合与 v3 规范化                       |
| [`src/config/model-metadata.ts`](../../src/config/model-metadata.ts)                                                                                                             | 匹配引擎纯函数 + 图标路径处理                      |
| [`src/config/preset-icons.ts`](../../src/config/preset-icons.ts)                                                                                                                 | 预设图标清单（`PRESET_ICONS` / `AVAILABLE_ICONS`） |
| [`src/stores/modelMetadataStore.ts`](../../src/stores/modelMetadataStore.ts)                                                                                                     | Pinia Store，全局唯一真理源                        |
| [`src/composables/useModelMetadata.ts`](../../src/composables/useModelMetadata.ts)                                                                                               | Store 的薄包装，供 Vue 组件使用                    |
| [`src/views/Settings/model-metadata/ModelMetadataSettings.vue`](../../src/views/Settings/model-metadata/ModelMetadataSettings.vue)                                               | 模型元数据页签                                     |
| [`src/views/Settings/model-metadata/components/ModelMetadataConfigEditor.vue`](../../src/views/Settings/model-metadata/components/ModelMetadataConfigEditor.vue)                 | 规则编辑对话框                                     |
| [`src/views/Settings/model-metadata/components/MediaGenParamsEditor.vue`](../../src/views/Settings/model-metadata/components/MediaGenParamsEditor.vue)                           | 媒体生成参数可视化编辑器                           |
| [`src/views/Settings/model-metadata/components/ModelMetadataRefreshPreviewDialog.vue`](../../src/views/Settings/model-metadata/components/ModelMetadataRefreshPreviewDialog.vue) | 模型刷新属性变更预览弹窗                           |
| [`src/views/Settings/model-metadata/components/CoverageAnalysisDialog.vue`](../../src/views/Settings/model-metadata/components/CoverageAnalysisDialog.vue)                       | 规则覆盖分析与规则链诊断对话框                     |
| [`src/views/Settings/model-metadata/components/RuleMergeChain.vue`](../../src/views/Settings/model-metadata/components/RuleMergeChain.vue)                                       | 规则合并链与生效属性树状透视组件                   |
| [`src/views/Settings/model-metadata/components/OptionListEditor.vue`](../../src/views/Settings/model-metadata/components/OptionListEditor.vue)                                   | 通用 `{label, value}[]` 编辑组件                   |

---

## 2. 数据层

### 外部元数据源

目录来源由共享核心的 [`sources/`](../../packages/model-metadata-core/src/sources/) 适配器注册，当前接入 models.dev 和 LiteLLM。桌面[元数据 Store](../../src/stores/modelMetadataStore.ts)保存 `externalCatalogs` 快照与 `externalSourceStates`，记录启用、自动更新、最近更新时间、规则数和错误；规则通过 `sourceId` 保留来源。

- models.dev 提供上下文长度、输出上限、能力、价格及可用的描述／发布日期；LiteLLM 提供输入／输出限制、能力与价格。价格统一为每百万 token，输出上限物化到模型 `tokenLimits.output`。
- 外部规则以 `ext-<sourceId>-<slug>` 标识、默认优先级 `-10` 参与编译。编译器合并内置目录、已启用外部目录、上游撤下但本地修改保留的规则与自定义规则，再按现有优先级和匹配精度排序。外部源提供的字段继续遵守模型物化与用户编辑脱管规则。
- 外部目录沿用 v3 持久化和导入导出。目录更新只替换快照，已有模型通过显式刷新／应用预设更新；自动更新默认为关闭。旧快照需重新拉取后才能补入后来新增的字段。
- 桌面设置页提供来源筛选、启停、手动更新、许可与状态查看。真实桌面操作验收集中见[设备待验证清单](../Plan/device-validation-pending.md#桌面端)；移动端目录管理仍按[跨端计划](../Plan/model-metadata-system-optimization-plan.md)推进。

服务商推荐 API 的结构化导入、逐 API 能力与网关原生转发描述留作后续候选，结合实际渠道的数据契约单独安排。模型协议偏好与固定绑定的选择顺序见[执行路由](./llm-execution-routing.md)。

### 2026-12-21 目录更新

本轮按厂商文档核对模型 ID、输入模态、输出上限、思考等级和价格。带渠道前缀的 ID 也可匹配厂商规格。价格采用规则注明的地区和标准档位，聚合渠道的实际费用以渠道账单为准。已保存模型在“设置 → 模型元数据 → 刷新模型配置”中预览并应用变更。

- [Claude Opus / Sonnet 5.6](https://platform.claude.com/docs/en/models/overview) 支持官方、Bedrock 和聚合渠道的版本号写法。两款模型都提供五档思考强度，分别记录[缓存读写价格](https://platform.claude.com/docs/en/about-claude/pricing)。[GPT-6.2 Cyber](https://developers.openai.com/api/docs/models/gpt-6.2-cyber) 单独标注纯文本输入和访问条件，GPT-6.3 Astra 补充带渠道前缀的 ID。
- [Google 更新日志](https://aistudio.google.com/docs/changelog)：新增 [Helium](https://docs.cloud.google.com/gemini/platform/models/gemini/helium)、Live 1、Live Duplex 1、Transcribe 1、Transcribe Live 1、Decision 2 和 Lyria 4。实时对话、转写、决策与音乐生成各用独立的能力集。Argon 和 Omni 1.1 Flash 标为弃用，原有请求分别转至 Carbon 和 Omni 1.2 Flash。
- [DeepSeek Flash](https://api-docs.deepseek.com/zh-cn/updates/) 跟随官方 1214 版本，固定的 1017 快照仍按原版本识别。[GLM-5.4](https://docs.bigmodel.cn/cn/guide/models/glm-5.4) 增加图像、视频和文件输入，价格见[智谱定价](https://docs.bigmodel.cn/cn/guide/start/pricing)。[Qwen4-35B-A3B](https://help.aliyun.com/zh/model-studio/qwen4-35b-a3b) 采用百炼北京规格和价格。[MiniMax M4 与 Highspeed](https://platform.minimaxi.com/docs/guides/text-models-matrix) 共享五档思考能力，[价格](https://platform.minimaxi.com/docs/pricing/overview)分开维护。
- 火山方舟：[Seed Evolving](https://docs.volcengine.com/docs/ark/latest-model?lang=zh) 和 [Seed / Coze 2.2 Turbo](https://docs.volcengine.com/docs/ark/coze-seed-2-2-turbo?lang=zh) 按各自支持的思考等级展示，音频与非音频价格见[模型价格](https://docs.volcengine.com/docs/ark/model-pricing?lang=zh)。
- [Mistral 5 Flash](https://docs.mistral.ai/models/mistral-5-flash) 和 [Nano](https://docs.mistral.ai/models/mistral-5-nano) 同时识别 `5` 和 `5-0` 写法。[Muse Ember 1.1](https://dev.meta.ai/docs/muse-ember) 采用[全上下文统一价格](https://dev.meta.ai/docs/pricing-rate-limits)，[Glimmer 1.5](https://dev.meta.ai/docs/muse-glimmer) 增加视频输入、1M 上下文和量化版本 ID。
- 媒体参数：[Nano Banana 3](https://docs.cloud.google.com/gemini/platform/models/gemini/nano-banana-3) 增加 8K 输出，与 [Seedream 5.5](https://docs.volcengine.com/docs/ark/seedream-5-5?lang=zh) 均标注透明 PNG 参数。[Seedance 2.6、2.5 和 2.5 Flash](https://docs.volcengine.com/docs/ark/seedance-2-5-and-2-6?lang=zh) 的时长范围为 4–30 秒，分辨率按型号区分。专用 API 和媒体参数的实际调用支持取决于渠道适配器。

### 2026-12-12 GPT-6.3 Astra

`gpt-6.3-astra` 加入 OpenAI 和 OpenAI Responses 渠道的默认模型。上下文 1,050,000 token，输入上限 922,000，输出上限 128,000，固定推理等级为 `low`、`medium`、`high`、`xhigh`、`max`。标准价格按每百万 token 记录，输入 $8、缓存命中 $0.40、输出 $40。长上下文、缓存写入、Fast 和 Batch 价格记录在 `pricing.note`。[官方模型页](https://developers.openai.com/api/docs/models/gpt-6.3-astra)

`gpt-6.3-astra-healthcare` 通过模型 ID 匹配，使用独立的优惠价格说明，适用于有资格访问该型号的 Responses API 渠道。[更新日志](https://developers.openai.com/api/docs/changelog) · [价格表](https://developers.openai.com/api/docs/pricing)

桌面端通过 OpenAI Responses 支持原生音频输入和 `video_read` 客户端视频理解。GPT-6.3 Astra 和日期快照在可用时优先选择 Responses。已有配置可重新应用模型预设，或手动开启视频理解并绑定 Responses。[GPT-6.3 指南](https://developers.openai.com/api/docs/guides/latest-model?model=gpt-6.3-astra)

### 2026-12-02 目录校准

本轮补充 GPT-6.2 Astra / Sol、Claude Fable / Mythos 5.2、Haiku 5.5、Qwen4-Max（含 preview 旧别名）及 Kimi K3.1 Pro / Highspeed。Google 目录补充 Gemini 4 Carbon / Neon / Hydrogen、Carbon / Neon Cyber、Gemini 3.8 Flash Cyber、3.8 Live、3.8 Flash TTS / Flash-Lite TTS、Nano Banana 2.1、Omni 1.2 Flash 与已废弃的 Omni 1.1 Flash Preview，共 12 个具体型号。

价格数值使用每百万 token 的官方价格；长输入阶梯、缓存写入、部署地域及峰闲时段写入 `pricing.note`。Google 本轮通过 Google Cloud 官方文档核对，价格说明明确区分全球与非全球端点。Gemini 4 Argon / Carbon 使用 2026-12-01 起的常规定价（输入 $4、输出 $20、缓存命中 $0.20）；Neon 为 $3/$15/$0.15，Hydrogen 为 $1.50/$7.50/$0.075。3.6 / 3.7 / 3.8 Flash 补充截至 2026-12-31 的优惠价和 2027-01-01 起的常规定价；3.5 Flash-Lite 补齐价格。TTS 价格表以 `count` 标注计费单位，价格与返还期限保留在说明中，避免用于聊天 token 估算。图像、视频和 Live 音频等模态的独立价格同样写入说明。

Nano Banana 2.1 补齐 14 种宽高比与 1K/2K/4K 图像尺寸；Omni 1.2 Flash 补齐 3–15 秒与最高 4K 的视频生成参数。专用模型通过精确型号规则覆盖 Gemini 通用能力，例如 3.8 Live 无思考能力，TTS 为文本转语音，Omni 使用 Interactions API。此轮维护元数据与参数目录；各 API 的调用适配由现有执行层负责。已保存模型通过“刷新模型配置”预览并应用更新。

Claude Fable / Mythos 5、5.1、5.2 分别维护缓存价格。Kimi 价格页的公开响应未提供表格数值，本轮只补已确认的规格与能力。DeepSeek Flash 对齐 `DeepSeek-V4.1-Flash-1017`，价格说明补充中国法定节假日的闲时计费。

核对入口：

- OpenAI：[Astra](https://developers.openai.com/api/docs/models/gpt-6.2-astra)、[Sol](https://developers.openai.com/api/docs/models/gpt-6.2-sol)、[更新日志](https://developers.openai.com/api/docs/changelog)。
- Anthropic：[模型目录](https://platform.claude.com/docs/en/about-claude/models/overview)、[价格表](https://platform.claude.com/docs/en/about-claude/pricing)、[思考强度](https://platform.claude.com/docs/en/build-with-claude/effort)。
- Google：[模型目录](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/google-models)、[价格表](https://cloud.google.com/vertex-ai/generative-ai/pricing)、[Carbon](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/gemini/4-carbon)、[Neon](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/gemini/4-neon)、[Hydrogen](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/gemini/4-hydrogen)、[Nano Banana 2.1](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/gemini/nano-banana-2-1)、[Live](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/gemini/3-8-live)、[TTS](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/gemini/3-8-flash-tts)、[Flash-Lite TTS](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/gemini/3-8-flash-lite-tts)、[Omni 1.2](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/gemini/omni-1-2-flash)、[Omni 1.1](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/gemini/omni-1-1-flash)、[Flash Cyber](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/gemini/3-8-flash-cyber)。
- Qwen：[Qwen4-Max](https://help.aliyun.com/zh/model-studio/qwen4-max)。
- Kimi：[K3.1 Pro](https://platform.kimi.com/docs/guide/kimi-k3-1-pro-quickstart)、[请求与输出上限](https://platform.kimi.com/docs/api/chat)、[价格页](https://platform.kimi.com/docs/pricing/chat)。
- DeepSeek：[规格与价格](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)。

### 榜单补漏核对（2026-12-02）

对照 [Artificial Analysis 模型榜单](https://artificialanalysis.ai/leaderboards/models) 与 [LiveBench](https://livebench.ai/) 当前公开模型列表，新增 16 个型号或计费变体：GPT-6.1 Terra、Muse Wonder 1.0 / Ember 1.0 / Spark Open / Glimmer、Amazon Ergo 1.0、MiniMax M3.1 Flash、Mistral Large 4、Inkling 2 Small / Mini、Reflection Beam 1.0、ERNIE 5.5 Flash Preview、Ling 3.1 Flash / 1019 与 Ling 3.2 Air、Solar Pro 4 / Contributor。榜单用于发现候选，模型 ID、能力和价格再通过厂商资料核实；榜单分数随评测集变化，目录只维护模型本身的元数据。

- Ergo 同时识别 Bedrock 原始 ID、Global / US 跨区域 ID，US 价格单独覆盖；使用 2026-12-01 发布信息。
- Muse Wonder 与 Ember 的官方型号分别为 `muse-wonder-1.0`、`muse-ember-1.0`。Wonder Full 只在 Muse Code 订阅提供，保留在核对说明中。Ember 输入超过 200K 时的整次请求阶梯价格写入说明。
- Solar Pro 4 标准版使用当前优惠价 $0.15/$0.60/$0.03，原价与优惠期限信息写入说明；Contributor 的 $0.09/$0.36/$0.018 和训练数据条款单独维护。
- Inkling 2 Small 的数字价格来自 Tinker Serverless inference Beta，该服务当前上下文为 256K；开放权重最高支持 1M。Mini 的 Tinker 采样价格保留在说明中，避免把训练平台采样费直接用于聊天 token 估算。
- Ling 3.2 Air 的官方 README 给出 256K 部署示例，未明确模型硬上限，暂留宿主确定。Beam、Ling、ERNIE 与 Meta 开放权重型号的托管价格按所接入渠道确定。

本轮发现的后续候选还有：Inkling 第一代、Nemotron 3.5 Super VL / Lightning、Agnes 2.5 Pro Theta、Quasar 1.2 358B、Nanbeige4.3-33B、JoyAI-VL-Preview，以及 K2 Horizon 等长尾型号。它们的精确型号、官方 API 可用性、上限或计费仍需逐项核实；JoyAI 榜单页当前标记无公开 API。部分型号已有品牌或家族匹配，尚缺具体型号规格。Arena 页面本次触发访问验证，未计入已完成的榜单比对。

官方来源：

- [OpenAI Terra](https://developers.openai.com/api/docs/models/gpt-6.1-terra)。
- Meta：[型号目录](https://dev.meta.ai/docs/models)、[Wonder](https://dev.meta.ai/docs/muse-wonder)、[Ember](https://dev.meta.ai/docs/muse-ember)、[价格表](https://dev.meta.ai/docs/pricing-rate-limits)、[Spark Open](https://dev.meta.ai/docs/muse-spark-open)、[Glimmer](https://dev.meta.ai/docs/muse-glimmer)。
- [Amazon Ergo 模型卡与价格](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-amazon-ergo-1-0.html)。
- MiniMax：[调用与推理档位](https://platform.minimax.io/docs/guides/text-generation)、[输出上限](https://platform.minimax.io/docs/api-reference/text-chat)、[价格表](https://platform.minimax.io/docs/pricing/overview)。
- Mistral：[Large 4](https://docs.mistral.ai/models/mistral-large-4-0)、[价格表](https://docs.mistral.ai/inference/pricing)。
- Thinking Machines：[Inkling 2 Small 模型卡](https://huggingface.co/thinkingmachines/Inkling-2-Small)、[Inkling 2 Mini 模型卡](https://huggingface.co/thinkingmachines/Inkling-2-Mini)、[Tinker 价格](https://thinkingmachines.ai/tinker/pricing/)。
- [Reflection Beam 模型卡](https://huggingface.co/reflection/Beam-1.0-501B-A23B)、[ERNIE 5.5 Flash Preview 模型卡](https://huggingface.co/baidu/ERNIE-5.5-Flash-Preview)、[Ling 3.1 Flash 1019 模型卡](https://huggingface.co/inclusionAI/Ling-3.1-flash-1019)、[Ling 3.2 Air 模型卡](https://huggingface.co/inclusionAI/Ling-3.2-air)。
- [Solar Pro 4 型号、版本与价格](https://console.upstage.ai/docs/models/solar-pro-4)。

### 2.1 类型体系

核心类型定义在 [`src/types/model-metadata.ts`](../../src/types/model-metadata.ts)。

#### `ModelMetadataRule`

单条匹配规则的完整结构：

```typescript
interface ModelMetadataRule {
  id: string; // 唯一标识（内置规则为固定 ID，用户新建规则为 custom-{timestamp}-{random}）
  matchType: MetadataMatchType; // 匹配类型
  matchValue: string; // 匹配值（字符串或正则表达式）
  properties: ModelMetadataProperties; // 匹配成功时注入的属性
  priority?: number; // 优先级（数字越大越高，默认 0）
  enabled?: boolean; // 是否启用（默认 true）
  exclusive?: boolean; // 独占规则（见§3.3）
  description?: string; // 备注
  createdAt?: string; // 创建时间（ISO 8601）
}
```

#### `MetadataMatchType`

| 值              | 含义                              | 匹配目标                         |
| --------------- | --------------------------------- | -------------------------------- |
| `provider`      | Provider 精确匹配（大小写不敏感） | `provider`                       |
| `modelExact`    | 模型 ID 精确匹配（大小写不敏感）  | 完整 `modelId`                   |
| `modelPrefix`   | 模型 ID 前缀匹配                  | `modelId.startsWith(matchValue)` |
| `modelContains` | 模型 ID 包含匹配                  | `modelId.includes(matchValue)`   |
| `modelRegex`    | 正则表达式匹配                    | `RegExp(matchValue)`             |

`modelGroup` 已废弃；旧 `model` / `modelPrefix` 包含匹配会在 v2 -> v3 迁移时规范化为相应的 v3 匹配类型。

#### `ModelMetadataProperties`

开放式属性包，当前已定义的字段：

| 字段             | 类型                 | 用途                                                                |
| ---------------- | -------------------- | ------------------------------------------------------------------- |
| `icon`           | `string`             | 图标路径（相对路径或绝对路径）                                      |
| `group`          | `string`             | 在模型选择器中显示的分组名称                                        |
| `capabilities`   | `ModelCapabilities`  | 模型能力开关（视觉/思考/工具调用/图像生成等）                       |
| `tokenizer`      | `string`             | 分词器名称（`tiktoken`/`llama`/`huggingface`），供 Token 计算器使用 |
| `contextLength`  | `number`             | 上下文窗口长度（token 数）                                          |
| `maxOutputTokens` | `number`             | 单次响应输出上限（含推理 token），写入 `model.tokenLimits.output`     |
| `mediaGenParams` | `MediaGenParamRules` | 媒体生成参数约束（见§2.3）                                          |
| `pricing`        | `object`             | 输入/输出价格（每百万 token，含单位和备注）                         |
| `description`    | `string`             | 模型描述                                                            |
| `recommendedFor` | `string[]`           | 推荐用途标签                                                        |
| `[key: string]`  | `unknown`            | 任意扩展字段                                                        |

#### `ModelMetadataStore`

持久化存储格式：

```typescript
interface ModelMetadataStore {
  version: "3.0.0";
  sourceSnapshot: MetadataCatalogSnapshot; // 当前应用版本的内置目录，加载时自动重载
  builtinOverrides: Record<string, ModelMetadataRule>; // 被用户修改过的内置规则
  suppressedBuiltinRuleIds: string[]; // 被用户删除的内置规则
  customRules: ModelMetadataRule[]; // 用户自定义规则
  updatedAt?: string;
}
```

### 2.2 Pinia Store

[`src/stores/modelMetadataStore.ts`](../../src/stores/modelMetadataStore.ts) 是**全局唯一真理源**。

**持久化**：通过 `createConfigManager` 将数据存储到 `AppData/model-metadata/metadata-rules.json`。

**加载与自动更新**：`loadRules()` 读取 v3 配置后调用共享核心的 `syncCatalogSnapshot()`，把 `sourceSnapshot` 重载为当前应用版本的内置目录，并持久化新 revision；`builtinOverrides`、`suppressedBuiltinRuleIds` 和 `customRules` 原样保留。因此纯内置规则随版本升级自动生效，无需用户确认；被用户修改或删除的内置规则不被覆盖。

**旧版数据迁移**（v2 → v3）：磁盘上的旧版 `rules[]` 会经共享核心的 `migrateV2Store()` 迁移。同 ID 且内容与被修改一致的内置规则进入 `builtinOverrides`，自定义规则进入 `customRules`，v2 中存在但当前目录缺失的内置规则记入 `suppressedBuiltinRuleIds`。

**暴露的 API**：

```typescript
// 状态
rules: ModelMetadataRule[]     // 响应式规则列表
isLoaded: boolean
enabledCount: number           // 启用规则数（computed）
presetIcons: PresetIconInfo[]  // 预设图标列表（来自 preset-icons.ts）

// CRUD
loadRules()
saveRules()
addRule(rule)      // 自动生成 id 和 createdAt
updateRule(id, updates)
deleteRule(id)
toggleRule(id)     // 切换 enabled 状态

// 批量操作
resetToDefaults()         // 清除用户配置，回到出厂默认

// 查询
getMatchedRule(modelId, provider?)  // 返回第一条匹配的规则（仅用于调试/测试模式）
```

**非 Vue 代码访问入口**（模块级函数，Store 未初始化时降级到默认规则）：

```typescript
// src/stores/modelMetadataStore.ts
export function getActiveRules(): ModelMetadataRule[];
```

### 2.3 媒体生成参数规则（`MediaGenParamRules`）

`MediaGenParamRules` 是 `ModelMetadataProperties.mediaGenParams` 的类型，用于描述一个图像/视频生成模型支持的参数约束。

**字段语义约定**：

| 状态                       | 含义                              | 数据格式           |
| -------------------------- | --------------------------------- | ------------------ |
| 字段缺失（`undefined`）    | 不限制，透传用户输入              | —                  |
| `{ supported: false }`     | 明确不支持，发送请求时剔除此参数  | —                  |
| `{ supported: true, ... }` | 支持，附带 options/min/max 等约束 | 各参数有具体子结构 |

**尺寸控制**（三种互斥模式）：

| 字段                | 对应模式                                   | 适用接口                                          |
| ------------------- | ------------------------------------------ | ------------------------------------------------- |
| `size`              | 标准尺寸（`widthxheight` 格式）            | OpenAI / SiliconFlow 的 `size` 参数               |
| `aspectRatioMode`   | 宽高比 + 分辨率分离                        | xAI grok-imagine 的 `aspect_ratio` + `resolution` |
| `geminiImageConfig` | Gemini 专属（`aspectRatio` + `imageSize`） | Gemini `generateContent` 的 `imageConfig`         |

`size.mode` 有两个子选项：

- `preset`：只能从预设列表选择（DALL-E 3、FLUX 等）
- `free`：自由输入宽高，通过 `constraints` 设置最大宽高/步长/最大比例等限制

**其他可配置参数**：`quality`、`style`、`negativePrompt`、`seed`、`steps`、`guidanceScale`、`background`、`outputFormat`、`outputCompression`、`batchSize`、`moderation`、`partialImages`。

---

## 3. 匹配引擎

### 3.1 入口函数

匹配引擎的核心纯函数在 [`src/config/model-metadata.ts`](../../src/config/model-metadata.ts)。

**主线程 Vue 组件**（通过 `useModelMetadata` composable）：

```typescript
// 内部调用，已注入当前 store.rules
getMatchedProperties(modelId, provider?) → ModelMetadataProperties | undefined
getModelProperty(model, propertyKey, defaultValue?) → value | undefined
getModelGroup(model) → string
getModelIcon(model) → string | null
```

**主线程非 Vue 代码**（`request-builder`、`preview-builder`、`tokenCalculator.registry` 等）：

```typescript
import { getActiveModelProperties } from "@/config/model-metadata";
// 内部自动调用 getActiveRules()，走 Pinia Store
const props = getActiveModelProperties(modelId, provider);
```

**Worker 线程**（[`tokenCalculatorEngine.ts`](../../src/shared/tokenizers/token-calculator-engine.ts)）：Worker 中维护了一份独立的匹配函数实现，直接使用 `DEFAULT_METADATA_RULES`。这是**可接受的降级**：用户几乎不会修改分词器映射规则，且 Worker 无法直接访问 Pinia Store。

### 3.2 优先级合并算法

```
getMatchedModelProperties(rules, modelId, provider):

1. 过滤 enabled !== false 的规则
2. 按 priority 降序排序
3. 调用 testRuleMatch() 逐条测试，收集所有命中规则
4. 如果命中列表为空 → 返回 undefined
5. 在命中列表中找优先级最高的 exclusive=true 规则（highestExclusiveRule）
6. 若存在 → 截断优先级低于 highestExclusiveRule 的所有命中
7. 将剩余命中规则从低优先级到高优先级排列
8. 使用 lodash merge() 逐层合并各规则的 properties
9. 返回最终合并结果
```

**合并语义**：高优先级规则的属性**覆盖**低优先级规则的同名属性；不同属性的设置**叠加**（同一模型可以同时从 Provider 规则继承图标、从 modelPrefix 规则继承能力开关）。

### 3.3 `exclusive` 独占规则

```
场景：
  规则 A（priority=100, exclusive=true）: provider=openai → icon=openai.svg
  规则 B（priority=50）: modelPrefix=gpt → group=GPT 系列
  规则 C（priority=10）: provider=openai → tokenizer=tiktoken

查询 modelId="gpt-4o", provider="openai"：
  命中规则：A、B、C
  A 是最高优先级的 exclusive 规则 → 截断 priority<100 的规则（B 和 C 被丢弃）
  最终只合并 A 的 properties
```

`exclusive` 的典型用途：为某个特定模型定义完全独立的配置，不希望被更低优先级的通配规则"污染"。

### 3.4 `testRuleMatch` 匹配逻辑细节

```typescript
case "provider":
  matched = provider?.toLowerCase() === rule.matchValue.toLowerCase()
case "modelExact":
  matched = modelId.toLowerCase() === rule.matchValue.toLowerCase()
case "modelPrefix":
  matched = modelId.toLowerCase().startsWith(rule.matchValue.toLowerCase())
case "modelContains":
  matched = modelId.toLowerCase().includes(rule.matchValue.toLowerCase())
case "modelRegex":
  matched = new RegExp(rule.matchValue, "i").test(modelId)
```

---

## 4. 图标路径处理

### 4.1 两套来源，有优先级

```
getModelIconPath(rules, modelId, provider):

1. 规则匹配：getMatchedModelProperties() → properties.icon
   → 若存在且非空，直接返回

2. 动态回退（规则未配置图标时）：
   候选列表 = [provider, modelId, modelId 按 [-_/] 拆分的各部分]
   去重后逐个在 AVAILABLE_ICONS 中查找：
     /model-icons/{candidate}-color.svg  （优先 color 版本）
     /model-icons/{candidate}.svg
   → 返回第一个存在的路径，全部未命中则返回 undefined
```

### 4.2 显示路径转换

[`getDisplayIconPath(iconPath)`](../../src/composables/useModelMetadata.ts)：

| 输入                                                            | 处理               | 输出                            |
| --------------------------------------------------------------- | ------------------ | ------------------------------- |
| Windows 绝对路径（`C:\...\icon.png`）                           | `convertFileSrc()` | `https://asset.localhost/...`   |
| Unix 绝对路径（`/home/user/icon.svg`，非 `/model-icons/` 前缀） | `convertFileSrc()` | `https://asset.localhost/...`   |
| 相对路径 / `/model-icons/...` 前缀路径                          | 直接返回           | `/model-icons/openai-color.svg` |

本地文件路径（通过 Tauri Dialog 选择）会被 `convertFileSrc()` 转换为 `tauri://localhost` 协议 URL，确保 Webview 可以跨域访问。

### 4.3 路径规范化

[`normalizeIconPath(iconPath)`](../../src/config/model-metadata.ts)：若输入是纯文件名（不含 `/` 和 `\`），则尝试补全 `/model-icons/` 前缀并检查是否在 `AVAILABLE_ICONS` 中存在。主要用于旧版数据迁移。

---

## 5. Composable API

[`useModelMetadata()`](../../src/composables/useModelMetadata.ts) 是 `useModelMetadataStore` 的薄包装，供 Vue 组件使用。主要附加价值：

1. 将 Store 的原始 `rules` 包装为响应式 `computed`
2. 提供 `getMatchedProperties()`、`getModelProperty()`、`getModelGroup()`、`getModelIcon()` 等高级查询方法（内部自动注入当前 Store rules）
3. 提供 `exportRules()` / `importRules()` 的序列化/反序列化实现
4. 暴露 `getDisplayIconPath()`、`validateIconPath()` 工具函数

返回的所有 Store 操作方法（`addRule`、`updateRule` 等）直接透传，无额外包装。

---

## 6. UI 层

### 6.1 `ModelMetadataSettings.vue` — 主视图

「渠道与模型 → 模型元数据」的主视图，路径 [`src/views/Settings/model-metadata/ModelMetadataSettings.vue`](../../src/views/Settings/model-metadata/ModelMetadataSettings.vue)。

**功能分区**：

| 区域         | 功能                                                                                                 |
| ------------ | ---------------------------------------------------------------------------------------------------- |
| 头部统计栏   | 总配置数 / 启用数 / 当前显示数                                                                       |
| 操作按钮     | 查看预设 / 覆盖分析 / 导入 / 导出 / 刷新模型配置 / 重置为默认 / 添加配置                             |
| 工具栏       | 搜索 / 排序（priority/type/name/createdAt）/ 状态筛选（all/enabled/disabled）/ 视图切换（网格/列表） |
| 测试模式面板 | 输入模型 ID + Provider，实时展示匹配结果（见§6.2）                                                   |
| 规则卡片列表 | 分页展示（12/24/48/96 条/页），每条支持启用/禁用/编辑/删除                                           |

**搜索范围**：`matchValue`、`matchType`、`description`、`properties.group`。

**导入/导出格式**（JSON）：

```json
{
  "version": "3.0.0",
  "sourceSnapshot": {
    "revision": "2026.09.24.1",
    "rules": [...]
  },
  "builtinOverrides": {},
  "suppressedBuiltinRuleIds": [],
  "customRules": [...],
  "updatedAt": "2026-09-24T00:00:00.000Z"
}
```

### 6.2 覆盖分析与刷新预览体系

为了让用户直观理解多规则合并与版本迭代对本地已配置模型的影响，v3 提供了两套高级诊断与预览面板：

1. **覆盖分析与合并链透视 (`CoverageAnalysisDialog.vue` & `RuleMergeChain.vue`)**：
   - 逐模型列出所有命中的规则链条（按合并顺序从低到高排列）。
   - 精确区分各规则中**实际生效的属性**（`effectiveFields`）与**被更高优先级规则覆盖的属性**（`overriddenFields`），并树状展示最终物化的属性包。
2. **模型刷新预览弹窗 (`ModelMetadataRefreshPreviewDialog.vue`)**：
   - 当内置元数据更新或用户调整规则后，点击“刷新模型配置”不会直接静默修改已保存的模型，而是收集所有存在受管字段差异的模型并弹出预览对话框。
   - 逐项对比模型的原始属性与即将物化的新属性（包含能力标签、图标、上下文上限、思考开关等），供用户审查并勾选确认后再批量回写，保障用户已定制模型的稳定性。

### 6.3 测试模式

工具栏提供一个开关进入测试模式。进入后：

- 搜索框替换为"模型 ID"和"Provider"两个输入框
- 页面出现**匹配测试结果面板**，实时展示：
  - 匹配状态（已匹配 ✓ / 未匹配 ✗）
  - 命中规则的详情（matchType/matchValue/priority/图标路径/图标预览/分组）
  - 未命中时：调试提示 + 候选规则列表（按优先级排序，最多 10 条）

候选规则筛选逻辑：`matchValue` 包含搜索词、或搜索词包含 `matchValue`、或 provider 类型规则与 provider 输入相关。

### 6.4 `ModelMetadataConfigEditor.vue` — 规则编辑对话框

尺寸：`width="min(90%, 1000px)"` / `height="85vh"`，使用 `BaseDialog` 封装。

**表单布局（分区折叠）**：

```
[匹配规则区] — el-divider，常驻
  matchType / matchValue / priority / group / enabled / description

[图标设置区] — el-divider，常驻
  图标路径输入 + [选择文件（Tauri Dialog）] + [选择预设] + 实时预览

[模型能力] — el-collapse-item，默认展开
  复用 MODEL_CAPABILITIES 配置，渲染能力开关网格（20+ 项）
  注：编辑的是元数据预设默认值，实际生效以渠道设置为准

[媒体生成参数规则] — el-collapse-item，条件显示
  仅当 capabilities.imageGeneration === true 时出现
  → 嵌套 MediaGenParamsEditor 组件

[扩展属性] — el-collapse-item，默认折叠
  contextLength / maxOutputTokens / tokenizer / recommendedFor / description

[高级：原始 JSON 编辑] — el-collapse-item，默认折叠
  RichCodeEditor（language=json）双向同步 properties 对象
  JSON 语法错误时标红不更新表单
```

**保存前清理**（`cleanProperties()`）：移除全为 `false` 的 capabilities 对象、空字符串的 icon/group/tokenizer、空数组的 recommendedFor。

**本地文件选择**：调用 `@tauri-apps/plugin-dialog` 的 `open()`，过滤 `png/jpg/jpeg/svg/webp/ico` 格式。

### 6.5 `MediaGenParamsEditor.vue` — 媒体参数编辑

接受 `v-model: MediaGenParamRules | undefined`，内部维护本地状态，通过 `watch` 双向同步。

**尺寸模式**（Radio Group，四选一）：

| 选项            | 展示的子表单                                                           | 数据写入字段        |
| --------------- | ---------------------------------------------------------------------- | ------------------- |
| 不配置          | —                                                                      | 清除所有尺寸字段    |
| 标准尺寸 (size) | mode 选择 + 预设列表（OptionListEditor）+ 默认值选择器 + free 模式约束 | `size`              |
| 宽高比 (xAI)    | 宽高比列表 + 分辨率列表（OptionListEditor）                            | `aspectRatioMode`   |
| Gemini 模式     | 宽高比列表 + 尺寸等级列表（OptionListEditor）                          | `geminiImageConfig` |

切换尺寸模式时，自动清除其他模式的字段（`watch(sizeMode, ...)`）。

**参数支持三态**（Radio Button Group：不限 / 支持 / 不支持）：

可配置参数（`supportableParams` 数组定义）：

| 参数 key         | 标签        | 类型    | "支持"时的子表单              |
| ---------------- | ----------- | ------- | ----------------------------- |
| `quality`        | 质量        | options | OptionListEditor + 默认值选择 |
| `style`          | 风格        | options | 同上                          |
| `background`     | 背景/透明度 | options | 同上                          |
| `outputFormat`   | 输出格式    | options | 同上                          |
| `moderation`     | 内容审核    | options | 同上                          |
| `negativePrompt` | 负向提示词  | boolean | 无（启用即可）                |
| `seed`           | 随机种子    | number  | min / max 输入                |
| `steps`          | 迭代步数    | number  | min / max / default           |
| `guidanceScale`  | 引导系数    | number  | 同上                          |
| `batchSize`      | 批量生成    | number  | 同上                          |

状态变化时：`unlimited` → 删除该字段；`unsupported` → `{ supported: false }`；`supported` → 按类型初始化 `{ supported: true, options: [] }` 或 `{ supported: true }`。

### 6.6 `OptionListEditor.vue` — 通用选项列表编辑器

接受 `v-model: Array<{label: string; value: string}>`，提供添加/删除操作。

特殊行为：`value` 输入框失焦（`blur`）时，若 `label` 为空则自动使用 `value` 填充 label，减少重复输入。

---

## 7. 数据流总图

```
 model-metadata-presets.ts
 （纯数据，出厂默认，只读）
          │
          │ 初始化/重置
          ▼
 modelMetadataStore (Pinia)          ← 全局唯一真理源 ★
 metadata-rules.json (AppData 持久化)
          │
          ├── Vue 组件
          │     └── useModelMetadata()（薄包装 Composable）
          │           └── ModelMetadataSettings.vue
          │               ModelMetadataConfigEditor.vue
          │               MediaGenParamsEditor.vue
          │               OptionListEditor.vue
          │
          └── 创建、导入或刷新时应用到模型对象
                ├── 后台上下文预览读取已保存的模型属性
                └── 分词工作台与跨工具计数读取 tokenizerProfileId

 model-metadata-presets.ts ─────────→ tokenCalculatorEngine.ts（Worker，降级可接受）
```

模型创建、导入或从渠道刷新时，元数据规则匹配出的 `group` 是用户侧分类配置，持久化优先级高于渠道响应或内置预设携带的来源分组；仅在规则未提供分组时保留来源分组。该优先级只在上述元数据应用阶段生效，不在运行时动态覆盖已经持久化到模型对象上的分组。

---

## 8. 与其他模块的集成点

| 消费模块                                                                                                                                       | 使用方式                                    | 用途                                                           |
| ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | -------------------------------------------------------------- |
| [`src/llm-apis/request-builder.ts`](../../src/llm-apis/request-builder.ts) | `getModelFamily()`                | 判断模型家族（Claude/Gemini/OpenAI）以选择正确的请求构建器     |
| [后台上下文预览](../../src/backend/chat/context-utils/preview-runtime.ts) | `buildPreviewDataFromContext()` | 从保存的模型配置读取预览所需的模型信息 |
| [`src/tools/token-calculator/composables/useTokenCalculatorState.ts`](../../src/tools/token-calculator/composables/useTokenCalculatorState.ts) | `model.tokenizerProfileId` | 按模型配置选择分词器                              |
| [`src/tools/token-calculator/services/tokenCalculator.ts`](../../src/tools/token-calculator/services/tokenCalculator.ts)                     | `calculateTextTokens()`                | 提供跨模块 Token 计算服务时匹配分词器                          |
| [`src/views/Settings/llm-service/components/ModelEditDialog.vue`](../../src/views/Settings/llm-service/components/ModelEditDialog.vue)         | `useModelMetadata().materializeModel()`   | 在编辑草稿中补齐预设元数据，按住 Shift 点击可覆盖匹配字段      |
| [`src/tools/media-generator/`](../../src/tools/media-generator/)                                                                               | 运行时读取具体模型对象的 `mediaGenParams`   | 渲染参数控件并在请求前清理不支持的参数；全局规则只用于诊断对照 |

---

## 9. 扩展指南

### 9.1 添加新的 `ModelMetadataProperties` 字段

1. 在 [`src/types/model-metadata.ts`](../../src/types/model-metadata.ts) 的 `ModelMetadataProperties` 接口中添加字段定义和 JSDoc 注释
2. 在 [`src/views/Settings/model-metadata/components/ModelMetadataConfigEditor.vue`](../../src/views/Settings/model-metadata/components/ModelMetadataConfigEditor.vue) 的"扩展属性"折叠区中添加对应表单控件
3. 在 `cleanProperties()` 中处理新字段的清理逻辑（避免存储无意义的空值）
4. 在模型创建、导入、刷新或显式应用预设时把字段写入模型对象；运行时消费方读取模型对象，不新增全局规则兜底

### 9.2 添加新的 `MediaGenParamRules` 参数

1. 在 [`src/types/model-metadata.ts`](../../src/types/model-metadata.ts) 的 `MediaGenParamRules` 接口中添加字段
2. 在 [`src/views/Settings/model-metadata/components/MediaGenParamsEditor.vue`](../../src/views/Settings/model-metadata/components/MediaGenParamsEditor.vue) 的 `supportableParams` 数组中注册新参数（含 `key`、`label`、`type`）
3. 在媒体生成器中从具体模型对象的 `mediaGenParams` 读取并应用新约束

### 9.3 添加新的预设内置规则

在 [`src/config/model-metadata-presets.ts`](../../src/config/model-metadata-presets.ts) 的 `DEFAULT_METADATA_RULES` 数组中添加新规则对象。注意：

- `id` 必须全局唯一且稳定（用于 override、屏蔽与迁移）
- 新规则随应用版本自动生效；若用户曾用同一 `id` 修改或屏蔽该规则，则保留用户的本地状态
- 删除内置规则时，未被用户修改的规则会自动消失；被用户修改过的规则会作为用户拥有的规则继续保留
