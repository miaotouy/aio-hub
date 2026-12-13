# ComfyUI 图片应用

## 使用

启动本机 ComfyUI，在 AIO Hub 的「ComfyUI」填入端口。可以从两个入口添加图片应用：

- **导入工作流**：点击工具栏按钮选择文件，或把工作流 JSON、API 格式 JSON、带工作流信息的 PNG 拖入中间预览区。确认名称后点击「添加应用」。导入只保存快照，点击「运行应用」才提交生成任务。
- **运行历史**：在 ComfyUI 的 APP Builder 中选好输入和图片输出，保留工作流元数据并运行一次。列表显示最近 50 次运行中成功且带 APP 配置的记录，选中后填写名称并收藏。

APP Mode 应用可调整公开参数。图片可以从本地文件或资产库选择。本地图片先导入资产库，再由后台上传到所选实例。普通工作流使用文件中保存的参数，引用的输入文件、模型和节点需要在目标实例中可用。生成结果自动入库，点击大图可以预览。

每次文件导入会新建应用；重复收藏同一端口的同一条历史记录会更新原收藏。工作流修改后重新导入或收藏即可。移除应用仅删除快照。

## 执行边界

- 页面由 `comfyui.presentation.ts` 注册，后台服务在 `src/backend/services.ts` 装配，使用桌面工具任务和资产管理服务。服务只连接指定端口的 IPv4 回环地址。调用入口仅供工作台使用。
- `readWorkflow.ts` 在桌面端从 PNG 文本块提取 `workflow` 和 `prompt`，仅传递工作流数据。`src/backend/comfyui/file.ts` 优先使用现成的执行图。只有画布时，后台在隔离的受管浏览器中打开本机 ComfyUI，调用其 `loadGraphData` 和 `graphToPrompt` 转换。转换依赖该实例的前端和节点；受管浏览器单次脚本上限为 256 KiB，超出时可导入带执行图的 PNG 或从运行历史收藏。
- 文件中的 `workflow.extra.linearData` 决定表单和输出。普通工作流从 `SaveImage`、`PreviewImage` 和 `SaveImageAdvanced` 回收图片。只有 `prompt` 的 PNG 和裸 API 导出按普通工作流处理。
- `src/backend/comfyui/client.ts` 从 `/history` 取候选摘要。收藏时按任务编号读取成功记录，使用 `prompt[2]` 作为执行图，从 `prompt[3].extra_pnginfo.workflow.extra.linearData` 取公开输入及输出。仅为公开控件查询 `/object_info/{类型}`。执行图与控件定义由后台存入应用数据目录的 `comfyui/apps.json`，页面仅接收表单所需的字段。
- `src/backend/comfyui/app.ts` 按控件名和节点编号匹配执行图，支持唯一的子图编号后缀和可直接定位的工作流限定引用。遇到多义编号、节点连线或前端动态控件时提示回 ComfyUI 调整。支持文本、整数、浮点数、开关、枚举和图片。默认值取自导入或收藏时的执行图，包括种子。
- 快照含完整执行图，可能包含提示词、节点中填写的固定值等内容。仅收藏可信工作流，避免将凭据作为节点参数。运行时复制快照并替换公开值，图片通过 `/upload/image` 上传至 `input/aiohub`。ComfyUI 执行整张图，原有保存节点和其他副作用仍会发生；AIO Hub 只从所选输出节点读取图片。
- 后台持有任务，按 `prompt_id` 查询 `/history/{id}`，通过 `/view` 回收图片。任务等待上限为 30 分钟。「停止等待」结束本次本地等待与后续回收，已提交的服务端作业由 ComfyUI 的队列管理。输入副本和服务端输出随实例目录管理。
