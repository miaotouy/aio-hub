# Agent 媒体生成：协议参数与统一入口

> 2026-12-18 · 已合并生成方法，已接入 Images 与 Responses 图片扩展参数。沿用[后台媒体队列及同步交付](../../../../../docs/Plan/agent-tool-surface-cleanup.md#媒体生成先迁后台同步交付产物)。当前行为见 [Agent 集成](../../ARCHITECTURE.md#33-agent-集成)。

## 先解决丢参

12 月 18 日的试验记录里，同一个渠道、同一条短提示词、同样请求 `2560x1440`，`sunburst` 和 `flare` 各交付一张 `1672×941`，`exact` 交付一张 `2560×1440`。每个后缀只有一个样本，也缺少当时的实际请求体。先保留这个现象，模型选择和尺寸规则仍由渠道与模型配置决定。

在当前 `dev` 复核到两个独立问题：

- [Agent 工具](../../../../backend/media-generation/tool.ts)按模型公布的参数组装请求，`complexity` 这类新字段没有入口。常规 `quality` 会经过工作台预设校正。
- [图片请求转换](../../../../llm-apis/adapters/media-input.ts)将 `outputFormat` 写入 `extensions.output_format`。此前 [Images 适配器](../../../../../packages/llm-core/src/providers/sync-media.ts)的 JSON 分支取 `responseFormat`，编辑分支也漏了 `output_format`。单改工具描述解决不了这个问题。

### 当前调用方式

先用 `list_models` 找到完整的 `model` 绑定，再用 `get_model_parameters({kind: "image", model})` 查看 `params`。若选默认模型，可以直接调用 `generate`：

```json
{
  "kind": "image",
  "prompt": "用环面纽结设计一张暗色壁纸",
  "params": {
    "size": "2560x1440",
    "quality": "high",
    "complexity": "high",
    "output_format": "webp"
  }
}
```

- `params` 接收所选模型的生成参数。OpenAI Images 与 Responses 图片工具支持额外的协议字段。示例中的 `complexity` 用于说明扩展字段如何传递，具体取值以目标渠道为准。常规参数和预设默认值先按原流程处理，显式 `params` 在组包时优先。工作台沿用模型自身的 `mediaGenParams`。
- `params.n` 按查询结果中的范围校验，随后由同一个数量驱动导出预检与请求。模型未配置批量能力时仅允许 1。身份、路由、提示词、附件、导出和执行控制由 AIO 管理，冲突错误指出 `params.<字段>`。
- Images 无参考图时写入 JSON，支持数组和嵌套对象。带参考图时写入 multipart，字符串、数字、布尔值各写一次；复杂值会报错。参考图与遮罩使用 `inputs.reference_images` / `inputs.reference_asset_ids` 和 `inputs.mask_asset_id`，保持资产授权与图片顺序。
- `providerParams` 随原有渠道任务传递，独立于 `extensions` 和音乐的 `params`。虚拟渠道按实际成员检查协议。Responses 的扩展字段只进入 `image_generation` 工具，每次生成一张。对话式生图、OpenRouter、SiliconFlow 和 Agnes 继续用各自的常规参数。

已离线核对 Agent 组参、能力过滤、JSON 与 multipart 请求体、导出数量和部分回包格式。下一次真实调用时，比较请求尺寸、返回文件像素和 MIME；按同一模型、同一输入复测后再判断尺寸偏差来源。

## 四个公开方法

| 方法 | 调用者需要的信息 |
| --- | --- |
| `list_models` | 「Agent 模型」已绑定的可用模型、完整标识、媒体类型及默认项 |
| `get_model_parameters` | 所选协议、字段落点、示例、建议值、硬限制与保留字段 |
| `generate` | `kind`、可选 `model`、`prompt`、`inputs`、`params`、`export_path`、`allow_overwrite` |
| `get_task_status` | 当前会话与角色的任务进度、成品、导出结果和错误 |

### 设置与兼容

角色统一控制 `generate` 的启用和免审批。模型范围由「媒体生成中心 → Agent 模型」管理。旧四项全部开启时沿用开启状态；部分开启时默认关闭该项并提示用户确认。启用和免审批分别处理，已保存的统一设置优先。若以后出现按角色限制模型或费用的实际需求，再单独设计。

`inputs` 复用原有资产访问检查。新调用等到入库后返回成品，[聊天引用](../../../../backend/chat/image-references.ts)、[任务查询](../../../../backend/media-generation/task-status.ts)和工作台任务列表兼容历史 `generate_*` 回执。图片回执按可用信息返回 `requested_size` 和每份成品的 `actual_size`。`queue_ms` 只计算等待媒体槽位的时间，`execution_ms` 从取得槽位计到入库完成。

### 后续

- 用真实渠道核对请求尺寸与成品像素，记录对应的模型、队列等待和执行耗时。
- 视频、语音、音乐现已共用 `generate`，参数按所选模型的定义填写。需要额外的供应商字段时，逐个核对具体协议的字段位置与附件编码，再开放扩展参数。
