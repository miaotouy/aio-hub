# Agent 媒体生成：协议参数与统一入口

> 2026-12-18 · 第一阶段已实现，统一方法待迁移。沿用[后台媒体队列及同步交付](../../../../../docs/Plan/agent-tool-surface-cleanup.md#媒体生成先迁后台同步交付产物)。当前行为见 [Agent 集成](../../ARCHITECTURE.md#33-agent-集成)。

## 先解决丢参

12 月 18 日的试验记录里，同一个渠道、同一条短提示词、同样请求 `2560x1440`，`sunburst` 和 `flare` 各交付一张 `1672×941`，`exact` 交付一张 `2560×1440`。每个后缀只有一个样本，也缺少当时的实际请求体。先保留这个现象，模型选择和尺寸规则仍由渠道与模型配置决定。

在当前 `dev` 复核到两个独立问题：

- [Agent 工具](../../../../backend/media-generation/tool.ts)按模型公布的参数组装请求，`complexity` 这类新字段没有入口。常规 `quality` 会经过工作台预设校正。
- [图片请求转换](../../../../llm-apis/adapters/media-input.ts)将 `outputFormat` 写入 `extensions.output_format`。此前 [Images 适配器](../../../../../packages/llm-core/src/providers/sync-media.ts)的 JSON 分支取 `responseFormat`，编辑分支也漏了 `output_format`。单改工具描述解决不了这个问题。

### 当前调用方式

先用 `list_models` 找到完整的 `model` 绑定，再用 `get_model_parameters({kind: "image", model})` 查看 `params`。若选默认模型，可以直接调用 `generate_image`：

```json
{
  "prompt": "用环面纽结设计一张暗色壁纸",
  "params": {
    "size": "2560x1440",
    "quality": "high",
    "complexity": "high",
    "output_format": "webp"
  }
}
```

- `params` 接收 OpenAI Images 协议字段。示例中的 `complexity` 用于说明扩展字段如何传递，具体取值以目标渠道为准。常规参数和预设默认值先按原流程处理，显式 `params` 在组包时优先。工作台沿用模型自身的 `mediaGenParams`。
- `params.n` 按查询结果中的范围校验，随后由同一个数量驱动导出预检与请求。模型未配置批量能力时仅允许 1。身份、路由、提示词、附件、导出和执行控制由 AIO 管理，冲突错误指出 `params.<字段>`。
- 无参考图时写入 JSON，支持数组和嵌套对象。带参考图时写入 multipart，字符串、数字、布尔值各写一次；复杂值会报错。参考图与遮罩沿用 `reference_images` / `reference_asset_ids` 和 `mask_asset_id`，保持资产授权与图片顺序。
- `providerParams` 随原有渠道任务传递，独立于 `extensions` 和音乐的 `params`。虚拟渠道按实际成员检查协议。Responses、对话式生图、OpenRouter、SiliconFlow 和 Agnes 继续用各自的常规参数。

已离线核对 Agent 组参、能力过滤、JSON 与 multipart 请求体、导出数量和部分回包格式。下一次真实调用时，比较请求尺寸、返回文件像素和 MIME；按同一模型、同一输入复测后再判断尺寸偏差来源。

## 下一步：四个公开方法

| 方法 | 调用者需要的信息 |
| --- | --- |
| `list_models` | 「Agent 模型」已绑定的可用模型、完整标识、媒体类型及默认项 |
| `get_model_parameters` | 所选协议、字段落点、示例、建议值、硬限制与保留字段 |
| `generate` | `kind`、可选 `model`、`prompt`、`inputs`、`params`、`export_path`、`allow_overwrite` |
| `get_task_status` | 当前会话与角色的任务进度、成品、导出结果和错误 |

1. **生成只用一个方法开关。** 角色在工具设置里统一控制 `generate` 的启用和免审批。`kind` 用于选择媒体类型，`model` 从「媒体生成中心 → Agent 模型」已绑定的可用模型中选择，省略时使用该类型的默认模型。`list_models`、`get_model_parameters` 和实际生成共用这份模型列表。将来若有按角色限制模型或控制费用的明确需求，再在模型设置中单独设计。
2. **合并调用，保留历史。** 旧方法的启用或免审批设置有差异时，由用户确认统一设置，避免把某一类的免审批扩大到全部生成。 `inputs` 归集有序参考图和遮罩，复用原有资产访问检查。同步调整[聊天引用](../../../../backend/chat/image-references.ts)、回图、[任务查询](../../../../backend/media-generation/task-status.ts)和工作台任务列表。历史 `generate_*` 回执沿用原方法名读取，新调用仍等到入库后返回成品。
3. **按协议扩展。** Responses 参数写入对应的 `image_generation` 工具；Agnes、视频、语音、音乐分别声明字段位置与附件编码。每接入一种协议，先核对一份最终请求，再向该模型开放参数说明。
4. **让尺寸差异可查。** 回执增加 `requested_size`，每份图片的 `actual_size` 从成品读取；队列等待与执行分别计时。上游缺少可核实的数据时留空。
