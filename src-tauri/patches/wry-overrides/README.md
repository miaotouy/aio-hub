# Wry 本地覆盖

`scripts/setup-wry-patch.ts` 按固定版本补齐上游源码，再覆盖本目录文件。生成目录为 `src-tauri/patches/wry/`，改动长期维护在本目录或正式准备脚本中。

## 受管页面构造策略

`construction_policy.rs` 提供 `with_unprivileged_webview()`。宿主在原生 UI 线程的同步构造作用域内调用它；准备脚本将策略装入 Wry 的普通窗口、子窗口和 GTK 构造入口。在进入平台实现前，策略清空该页面的自定义协议与应用 IPC handler，覆盖 Tauri 默认装配的 `ipc`、`asset`、`tauri` 和后续新增的协议。

作用域状态使用线程局部存储，嵌套调用及异常展开后恢复原值，其他应用窗口沿用原来的构造策略。Tauri 页面所有者继续负责独立临时会话、权限、导航、原生消息传输关闭及物理清理；macOS 原生策略完成后再开启页面能力。

Windows/Linux 的真实浏览器验证入口为 `bun run test:distillery-browser`。用例中的本地文件访问只针对临时目录内创建的脚本夹具；应用命令使用独立原生探针中的哨兵处理器。

升级 Wry 时同步检查三个构造入口的补丁位置和平台代码。准备脚本在入口形态变化时提示维护，随后重新验证真实受管页面与正常应用窗口。
