# Agent 媒体生成：协议参数与统一入口

> 2026-12-20 · `generate` 默认同步交付，本地角色聊天可逐次选择异步。两种方式共用[后台媒体队列](../../../../../docs/Plan/agent-tool-surface-cleanup.md#媒体生成先迁后台同步交付产物)。模型绑定、参考图与展示见 [Agent 集成](../../ARCHITECTURE.md#33-agent-集成)。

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

## 公开方法

| 方法 | 调用者需要的信息 |
| --- | --- |
| `list_models` | 「Agent 模型」已绑定的可用模型、完整标识、媒体类型及默认项 |
| `get_model_parameters` | 所选协议、字段落点、示例、建议值、硬限制与保留字段 |
| `generate` | `kind`、`prompt` 和可选的 `model`、`inputs`、`params`、`export_path`、`allow_overwrite`、`async` |
| `get_task_status` | 指定 `task_id` 查看进度、成品、导出结果和错误，已完成的异步任务同时交付媒体附件。省略 ID 列最近 20 项摘要 |
| `cancel_task` | 指定 `task_id` 取消当前角色在本会话已受理的异步生成，返回实际状态 |

### 本地聊天先回执，稍后取回

在角色工具设置里开启「生成媒体」和「查询生成任务」。需要由角色取消时，再单独开启「取消异步生成」。各方法沿用原有审批设置。四类媒体都可以按次指定 `async`，例如：

```json
{ "kind": "image", "prompt": "一只坐在月牙上的黑猫", "async": true }
```

1. 工具审批、参考图准备和导出预检通过后，聊天先收到 `{"accepted":true,"task_id":"…","kind":"image","status":"running"}` 等字段。`task_id` 对应后台工具任务。等候审批时停止本轮会取消调用；收到回执后可继续聊天或停止本轮，生成仍占用原有队列和执行额度。
2. 稍后在原会话由同一角色调用 `get_task_status({"task_id":"…"})`。后台核对会话、角色及本次调用时的生成与查询权限。`completed` 后可使用 `assets`、`assetIds`、导出信息和聊天附件。回图开关在生成或取回时关闭，图片都按回执模式交付，仍可引用资产继续改图。历史同步任务保留原查询格式。
3. 需要取消时调用 `cancel_task({"task_id":"…"})`，也可在工作台取消。排队中的任务移出队列，执行中的任务沿用渠道取消信号。已经完成的任务保留成品；`cancelled`、`failed`、`interrupted` 可按 ID 查询终态。后台退出按现有任务中断规则处理。

VCP 节点支持图片异步交付。角色和节点同时开放 `generate`、`get_task_status` 后，传 `kind: "image", async: true` 可先取任务号，再由原会话同一角色经同一节点来源查询。发图仍走文件外传检查，取消入口限本地。

**2026-12-20 实测。** Windows Electron 隔离实例中，`glm-5.3-flash` 经子会话审批后提交 `agnes-image-2.0-flash` 异步生图。聊天先收到任务号，排队追问在图片入库前约 14 秒完成。媒体排队 1 ms，执行 19,309 ms；原会话再次查询返回相同资产 ID，请求与成品均为 1024 × 1024，文件 681,674 字节，子会话结果页和过程页均能显示。

**后续组合走查。** 绑定一款生图模型，将并发临时调为 1。在独立聊天里让角色连续提交两次异步生成，只汇报两个任务 ID。第一项执行时取消第二项，结束本轮后在原会话查两项：第一项应可展示并作为下一次改图的参考，第二项应为 `cancelled`。换会话拿首个 ID 查询应提示任务不存在。再省略 `async` 生成一张，确认同轮交付，最后恢复并发设置。

### 设置与兼容

角色统一控制 `generate` 的启用和免审批。模型范围由「媒体生成中心 → Agent 模型」管理。旧四项全部开启时沿用开启状态；部分开启时默认关闭该项并提示用户确认。启用和免审批分别处理，已保存的统一设置优先。若以后出现按角色限制模型或费用的实际需求，再单独设计。

`inputs` 复用原有资产访问检查。默认等到入库后返回成品，[聊天引用](../../../../backend/chat/image-references.ts)、[任务查询](../../../../backend/media-generation/task-status.ts)和工作台任务列表兼容历史 `generate_*` 回执。图片回执按可用信息返回 `requested_size` 和每份成品的 `actual_size`。`queue_ms` 只计算等待媒体槽位的时间，`execution_ms` 从取得槽位计到入库完成。

### 后续

- 继续核对自定义尺寸和不同协议的成品像素。
- 视频、语音、音乐现已共用 `generate`，参数按所选模型的定义填写。需要额外的供应商字段时，逐个核对具体协议的字段位置与附件编码，再开放扩展参数。
