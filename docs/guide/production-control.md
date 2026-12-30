# 当前运行实例 CLI 接管与现场记录

正在运行的 dev 和日用安装版均可以通过本机 CLI 查看和操作当前窗口，沿用各自的应用数据目录。Tauri 与 Electron 使用同一组命令。

## 开启与连接

Tauri debug 构建和 Electron dev（未打包运行）始终开启本机调试接管，直接连接当前进程即可。安装版需要打开 **设置 → 高级与维护 → 日志与诊断**，开启 **本机调试接管**，设置会在下次启动时沿用。

开启后点击 **复制 AI 接管说明**，将说明粘贴给同一台电脑上能执行本机命令的 AI。说明包含当前宿主、PID、窗口标签，以及随应用安装的运行时和 CLI 绝对路径。AI 可在任意工作目录直接连接、观察、操作和导出现场。Windows 使用 PowerShell，Linux/macOS 使用 sh、bash 或 zsh；命令已处理路径中的空格。应用重启或移动安装位置后，重新复制即可更新连接信息。

接管 CLI 和 Bun 运行时随应用一起安装在 `background-runtime/` 资源目录，使用过程中无需准备源码或安装开发依赖。

## 开发者仓库用法

在仓库终端先发现实例，再读取当前状态：

```powershell
bun run control -- instances
bun run control -- state --pid 12345
bun run control -- observe --pid 12345
```

将 `12345` 替换为实例列表中的目标进程号。只有一个实例时可以省略 `--pid`；同时运行多个实例时需要明确指定。`windows` 列出该实例的窗口，`--window <标签>` 选择分离窗口，默认操作主窗口。

```powershell
bun run control -- windows --pid 12345
bun run control -- observe --pid 12345 --window main
```

需要操作依赖前台焦点的控件时，可显式激活目标窗口。系统确认窗口取得焦点后返回 `focused: true`。

```powershell
bun run control -- focus --pid 12345 --window main
```

需要从仓库外调用时，运行 `bun run control:build` 生成 `.tmp/agent-control/aiohubctl.mjs`。该单文件可复制到常用工具目录，由 Bun 或 Node.js 24+ 执行：

```powershell
bun C:\Tools\aiohubctl.mjs instances
node C:\Tools\aiohubctl.mjs observe --pid 12345
```

安装版关闭设置中的开关会停止采样、清理当前窗口的临时记录，并断开 CLI；dev 的接管保持开启。已经提交到业务工具的任务沿用各自的取消入口；执行超时时，应先观察当前状态，再决定是否重试。

需要独立数据实例、批量指令或页面脚本求值时，使用[开发界面控制](dev-control.md)中的 `--agent` 启动方式和 `bun scripts/dev-control/cli.ts`。该 CLI 的 `instances` 只列出独立开发实例；日常运行实例由本页的 `bun run control -- instances` 发现。

## 发生跳动、滚动条异常时

保持异常页面打开，优先保存现场：

- **快捷键**：按 **Ctrl+Alt+Shift+D**。应用先截取内存中的布局记录，再将文件写入应用数据目录的 `diagnostics/`，并提示保存结果。
- **CLI**：`export` 同时保存布局记录和当前语义观察；输出路径应选择一个新文件。
- **设置页**：点击“保存现场记录”，选择保存位置。

```powershell
bun run control -- export --pid 12345 --out .tmp/chat-layout.json
```

录制从接管开启时开始，循环保留最近 600 条变化与输入事件。当前覆盖会话侧栏、虚拟会话行、消息滚动区和消息行：

- 滚动位置、内容高度、可视尺寸；
- 行位置、高度与临时元素身份；
- 虚拟会话行的索引；
- 输入事件类型、页面切换可见性、异常事件发生时间。

临时缓冲通过当前窗口的 sessionStorage 衔接页面刷新。磁盘导出的文件适合长期保留、对照录屏与分享调查。

`inspect` 直接读取指定元素的几何和滚动状态，保持当前滚动位置：

```powershell
bun run control -- inspect --css .sessions-list --pid 12345
bun run control -- inspect --css .message-list --pid 12345
bun run control -- diagnostics --pid 12345
```

`observe` 和 `export` 的界面部分可能包含会话标题、按钮名称等可见信息；分享前按实际内容确认隐私范围。布局记录只包含数值与事件类型。

## 界面操作

`observe` 返回 `snapshotId` 和 `e1`、`e2` 等短期引用。引用有效期为 60 秒；再次观察会替换上一组引用，目标离开页面或语义发生变化时需要重新观察。

```powershell
bun run control -- click --snapshot <snapshotId> --ref e12
bun run control -- fill --snapshot <snapshotId> --ref e18 --text "搜索内容"
bun run control -- scroll --css .sessions-list --delta-y 300
bun run control -- navigate --path /llm-chat
```

聊天使用 CodeMirror 时，在新开的空白会话中用 `fill` 定位 `[data-testid="chat-message-editor"] .cm-content` 或对应 textbox 引用。只填入纯文本，另行观察和点击发送；已有文字或正在输入时返回 `DRAFT_BUSY`，保留原稿。普通富文本控件不支持此操作。

CSS 定位要求唯一匹配。Element Plus 开关、复选框和单选框通过可见包装元素呈现语义；下拉框先点击打开，再 `observe`，使用弹层内选项的引用点击。原生 `select` 可使用 `select --value <值>`。

`hover` 打开悬停详情和提示，`contextmenu` 打开右键菜单。两者派发页面鼠标事件，返回 `inputBackend: "dom"`，沿用目标可见、可用与遮挡检查。悬停到另一处可关闭前一个浮层。`wait` 等待指定目标可见，默认 3000 毫秒，可用 `--timeout` 设置 1–14000 毫秒，保持当前滚动位置。CSS `:hover` 效果与系统原生输入需使用开发控制的原生输入通道验证。

```powershell
bun run control -- hover --css ".commit-tree > .commit-detail-trigger:nth-child(2)" --pid 12345
bun run control -- wait --css '.commit-detail-popper[aria-hidden="false"]' --pid 12345
bun run control -- observe --scope '.commit-detail-popper[aria-hidden="false"]' --pid 12345
bun run control -- contextmenu --css ".commit-node" --scope ".commit-tree > .commit-detail-trigger:nth-child(2)" --pid 12345
```

### 逐项检查控件

`observe` 默认返回前 100 个控件。使用 `--scope` 限定唯一工作区，按 `nextOffset` 继续分页；`--limit` 支持 1–500。返回的 `tag`、`testId`、名称、禁用与选中状态可作为控件清单。布局中的屏外控件也会枚举，虚拟列表需要滚动后继续观察。

```powershell
bun run control -- observe --scope .git-committer-right-sidebar --limit 100 --pid 12345
bun run control -- observe --scope .git-committer-right-sidebar --limit 100 --offset 100 --pid 12345
bun run control -- click --css 'button[aria-label="复制完整哈希"]' --scope '.commit-detail-popper[aria-hidden="false"]' --pid 12345
```

每次 `observe` 生成新快照，操作时使用最近一次返回的引用。按页面和工作区建立清单，逐项记录操作、预期状态与实际结果；打开菜单、详情和对话框后先 `wait` 再单独观察弹层。会修改数据的场景使用隔离开发实例与样例数据，核对完成、取消、禁用和失败反馈。普通按钮与复制操作可直接在当前实例验证。控件枚举提供覆盖清单，检查结果由实际交互和数据核对确定。

CSS 在 `--scope` 范围内要求唯一匹配；找不到目标返回 `TARGET_NOT_FOUND`，多个匹配返回 `TARGET_AMBIGUOUS`。

聊天中的交互作品会在 `observe` 结果中给出 `frameScope`。把该值传给 `observe --scope`，即可单独查看这件作品中的按钮、复选框、单选框和原生滑杆。坐标相对作品视口，滑杆列出 `min`、`max` 和 `step`。用新快照中的引用执行 `inspect`、`click` 或 `fill`（滑杆数值）。作品刷新后重新观察。作品脚本仍在独立沙箱中运行，操作前请核对按钮的实际用途。

```powershell
bun run control -- observe --scope 'iframe[data-control-artifact=work-1]' --pid 12345
bun run control -- fill --snapshot <snapshotId> --ref a1 --text 50 --pid 12345
bun run control -- click --snapshot <snapshotId> --ref a2 --pid 12345
```

`press` 发送页面键盘事件，支持 Enter、Escape、方向键、Home、End 和空格。需要系统原生输入的操作可使用项目已有的原生输入通道。

## 跨实例接力与重启后继续

目标端需包含接力功能并已开启本机调试接管。首次从旧版本升级时先正常安装；旧版无法提供接力位置。每个数据目录分别准备接力用户档案。下列命令要指定目标 PID 或数据目录。先在目标窗口打开已选好智能体的空闲线性主会话，确认当前分支。

```powershell
$targetPid = 12345
bun run control -- wake-profile --pid $targetPid --ref relay-test --text '开发版接力'
$target = bun run control -- wake-target --pid $targetPid | ConvertFrom-Json
if (!$target.ok) { throw '请先检查目标会话' }
$argsForWake = $target.result
$argsForWake | Add-Member profileId relay-test
$argsForWake | Add-Member eventId ([guid]::NewGuid().ToString())
$wake = @{ op='wake'; args=$argsForWake; text='请接着上一轮，简述待验收项。' } | ConvertTo-Json -Compress
$wake | bun run control -- wake --pid $targetPid --stdin
# 用受理回执的 result.id 查询，受理后模型仍可能在运行或等待审批
bun run control -- wake-status --pid $targetPid --ref <生成ID>
```

- `wake-profile` 只新建或复用同名启用档案，ID 为 `relay-` 后接 1–64 个英数字、下划线或短横线。不会改动全局用户、角色绑定和输入框。删除或停用后新接力请求会失败。自动消息显示接力标识，按该轮档案生成，正文关闭输入宏解析；原工具审批仍生效。
- `wake-target` 返回 sessionId、anchor、revision 和 agentId。只有开场白的新会话会先保存。投递时可已切换到其他页面。忙碌、子会话、分支已续写或会话版本变化时停止，核对后再决定是否重新接力。
- 每次事件用唯一 eventId。超时或回执丢失时按原样重放整份请求，复用原生成回执；相同 ID 配不同内容会冲突。状态查询返回模型、署名 ID、父节点和生成状态，不输出正文。

### 单次重启交接（开发仓库）

准备上例中的 `$wake`，但先别投递。在**旧进程之外**的独立终端或另一实例里运行，版本号填预期的新版 `state.version`：

```powershell
$plan = Join-Path $env:TEMP ("aio-wake-" + $argsForWake.eventId + ".json")
$wake | Set-Content -Encoding utf8 $plan
bun run control:resume -- $targetPid 0.8.0-alpha.5 $plan
```

出现 `waitingForExit` 后再从另一终端重启 dev 或正常退出旧版，避免只关窗到托盘。3 分钟内等待退出，随后等 2 分钟查找同宿主、同数据目录、新 PID 的就绪实例。版本须完全匹配；只投一次，打印受理回执后结束。等待中可用 Ctrl+C 取消。交接文件由调用者保存，含任务明文，完成后自行清理。

Windows 本机换版需另行确认本次安装和接续，先保存工作并核对备份。可在上述启动命令末尾追加 `--install <NSIS包绝对路径> <已核对的SHA256>`（只适用 Tauri）。由外部进程等待退出、复核摘要，再运行 `/P /UPDATE /R`。启动安装前独占创建同路径的 `.install-started` 标记；安装结果不明时核对现场，勿重复启动。精确版本号仍可能对应同一 HEAD 的不同工作树，故安装包须单独核对。换版脚本不会强退进程、代点系统提示或自动回滚。

## 窗口与元素截图

在 Electron 或 Windows Tauri 中，用 `instances` 核对 PID，用 `windows --pid 1234` 查找窗口标签。将目标窗口保持打开，默认窗口为 `main`。

```sh
aiohubctl screenshot --pid 1234 --out viewport.png
aiohubctl screenshot --pid 1234 --window main --selector '.sessions-list' --mask '.profile-name, .account-id' --out sessions.png
```

`--selector` 需唯一匹配，截图取元素与当前视口的交集。`--mask` 接受 CSS 选择器列表，命中的可见区域会涂黑。密码框、应用标记的敏感区域与控制排除区域也会遮罩。截图范围是所选窗口内的页面视口。输出路径需为尚未存在的 PNG 文件。

回执中的 `viewport` 和 `crop` 使用 CSS 像素，与 `inspect` 的布局坐标对应。`pixelCrop` 使用原始视口图片的像素坐标，`width` 和 `height` 是输出 PNG 的像素尺寸，`scale.x` 和 `scale.y` 给出视口 CSS 像素到图片像素的倍率。

## 当前聊天消息长图

在目标窗口打开线性聊天，待生成结束后执行（替换 PID）：

```sh
aiohubctl messages --pid 1234 --limit 10
aiohubctl message-shot --pid 1234 --message assistant --out reply.png
aiohubctl message-shot --pid 1234 --message START_ID --through END_ID --width 720 --scale 2 --out range.png
```

`messages` 只列用户和助手 ID、角色，从末尾向前分页（`--offset` 跳过条数，`--limit` 默认 50，上限 500）。`--message` 默认 last，可用 user、assistant 选择对应角色最后一条，或指定当前分支消息 ID。`--through` 含终点，最多 20 条，跳过独立工具及系统节点。宽度 480–1280 CSS px，倍率 1、2、3。过长请调低倍率或分段。

复用分享截图渲染器，折叠过程，保留当前主题和壁纸。屏幕外正文也会入图。仅写新 PNG 文件，控制回复在内存分页传输，切换会话、过期或关闭接管后需重试。敏感控件与命中脱敏规则的文本会阻止输出；图片内容与背景未经识别，请在分享前检查。

## 工具动作

`actions` 读取后台已启用服务中标记为 `agentCallable` 的方法及参数。`action` 提交持久任务，返回 `taskId` 和接受状态；执行结果及权限审批可在工具调用测试的后台任务页查看。CLI 的显式动作授权常规调用，领域权限请求由后台保留；CLI 超时或断开后，已接受的任务继续执行。

```powershell
bun run control -- actions
bun run control -- action --tool <工具ID> --method <方法名> --args '{"name":"example"}'
```

含敏感参数的指令优先通过 `--stdin` 提交，避免参数进入 shell 历史。标准输入为单条 JSON 指令，其 `op` 应与命令一致。

## 连接与输出保护

Windows 使用 Named Pipe，Linux/macOS 使用 Unix Domain Socket。连接文件位于应用数据目录的 `control.json`，当前用户的 `.aiohub/control/` 保存进程发现信息；CLI 自动读取连接校验信息，实例列表仅输出连接目标概况。

界面输出会跳过表单值、敏感区域与控制排除区域。API Key、请求头值、密钥管理区域已增加敏感标记；工具原始输出留在业务界面。`--data-dir <应用数据目录>` 可直接指定目标连接文件。

接口与验证记录见[正式版控制架构](../architecture/production-agent-control-architecture.md)。
