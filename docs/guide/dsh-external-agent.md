# 在外部智能体工作台使用 DSH

DSH 作为外部执行目标，由执行机用户负责安装和配置。AIO 通过 ACP 启动 DSH 并管理受管会话、任务反馈与实际收到的权限请求。当前验证基线为 DSH `0.3.0-rc.4`，该版本要求 Node.js `^24.22.3 || >=26.13.1`。

## 准备执行环境

使用现有 Node.js 和全局 Bun 安装方式。在执行机终端执行：

```powershell
bun add -g --exact '@deepseek-ai/dsh@0.3.0-rc.4'
node --version
dsh --version
dsh --profile acp --help
```

确保 `dsh` 可由 AIO 所在执行环境探测，并按照 [DSH 官方说明](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/apps/cli/README.md) 配置自己的 DSH Home、模型与权限预设。AIO 使用官方 `acp` Profile。外部 CLI 与 Node.js 由执行机提供。

Tauri 后台按明确的环境变量允许列表启动。支持 DSH Home、权限预设和 DeepSeek 模型相关环境变量。使用其他模型提供商或代理时，通过 DSH Home 中的原生配置管理，任意自定义环境变量的透传尚未提供。Windows 下普通 npm shim 需要可发现的 Node.js，建议确保 Node.js 与 DSH 均在执行环境 PATH 中。

## 工作台使用方式

1. 在外部智能体工作台选择 **DSH · ACP 会话**。
2. 选择执行机上的项目文件夹并新建受管会话。
3. 在工作台直接发送任务，观察执行时间线，并在需要时处理权限请求。后续输入复用同一原生会话。
4. 需要主 Chat 派工时，打开「会话权限」，在「Chat 派工授权」里选择来源 Chat 和主 Agent，再点击「允许派工」。

## 权限与工作区

DSH 的原生权限预设和沙箱继续生效。官方 acp Profile 默认 `workspace-write`，原生权限范围内的操作可能直接执行。DSH 发往 AIO 的 ACP 权限请求使用工作台的独立下游审批策略。审批记录覆盖工作台实际处理的请求。

长命令或长变更的审批卡会标明预览已截断。打开「查看完整请求」并成功加载详情后，才可以点击「允许一次」。仍在等待审批的请求可以直接拒绝。

工具详情不足时，模型策略不会自动允许。`apply_patch` 请求展示补丁文本。由于路径尚不能可靠映射，允许操作须由用户决定。启用 JEV 时，符合拒绝阈值的请求仍可自动拒绝。

Windows 上，DSH 的 workspace-write 沙箱命令可能在项目目录留下持久的 ACL 和可继承 Low 完整性标签，包括只读模式下的一次性 workspace-write 升权。带有继承标签的 Electron 构建产物可能无法启动。详见 [Windows 工作区完整性标签](./electron-development.md#windows-工作区完整性标签)及 [DSH 沙箱说明](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/sandbox/sandbox-windows-acl/README.zh.md)。写入测试使用独立工作副本。

规格及验收范围见[外部 Agent 工作台实施计划](../Plan/external-agent-workbench.md)。
