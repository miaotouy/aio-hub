import type { ControlStatus } from "./protocol";

/** Connection notes for the user's AI, using the current host process and window. */
export function formatControlHandoff(
  status: ControlStatus,
  windowLabel: string
) {
  const target = `--pid ${status.pid} --window ${JSON.stringify(windowLabel)}`;
  return `请通过本机 CLI 连接我正在使用的 AIO Hub 窗口，协助排查问题。

宿主：${status.host === "electron" ? "Electron" : "Tauri"}
进程 PID：${status.pid}
窗口：${windowLabel}
本机调试接管：${status.enabled ? "已开启" : "已关闭，请先在设置 → 高级与维护 → 日志与诊断中开启"}

在 AIO Hub 源码仓库根目录执行（需要 Bun）：
bun run control -- state ${target}
bun run control -- observe ${target}
bun run control -- --help

界面操作：根据 observe 返回的 snapshotId 和 ref，使用 click / fill / scroll 等命令；操作时沿用上述 --pid 和 --window。
布局或滚动异常：保持异常页面打开，执行以下命令保存现场，输出路径请使用新文件：
bun run control -- export ${target} --out aiohub-layout-${status.pid}.json

应用重启后 PID 会变化，可重新复制本说明，或执行 bun run control -- instances 查看当前实例；windows --pid ${status.pid} 可查看该实例的窗口。

源码与 CLI 文档：https://github.com/miaotouy/aio-hub（docs/guide/production-control.md）。
仓库外使用：先在源码仓库运行 bun run control:build，取得 .tmp/agent-control/aiohubctl.mjs；将上述 bun run control -- 替换为 bun /实际路径/aiohubctl.mjs，也可使用 Node.js 24+ 执行该文件。
`;
}
