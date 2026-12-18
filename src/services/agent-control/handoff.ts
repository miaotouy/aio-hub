import type { ControlStatus } from "./protocol";

/** Connection notes for the user's AI, using the current host process and window. */
export function formatControlHandoff(
  status: ControlStatus,
  windowLabel: string
) {
  if (!status.cli)
    throw new Error("当前应用缺少接管 CLI 信息，请更新 AIO Hub 后重试");
  const { executable, script, shell } = status.cli;
  // Literal shell arguments preserve spaces, apostrophes and shell metacharacters.
  const quote = (value: string) =>
    shell === "powershell"
      ? `'${value.replace(/'/g, "''")}'`
      : `'${value.replace(/'/g, `'"'"'`)}'`;
  const cli = `${shell === "powershell" ? "& " : ""}${quote(executable)} ${quote(script)}`;
  const target = `--pid ${status.pid} --window ${quote(windowLabel)}`;
  return `请通过本机 CLI 连接我正在使用的 AIO Hub 窗口，协助排查问题。

宿主：${status.host === "electron" ? "Electron" : "Tauri"}
进程 PID：${status.pid}
窗口：${windowLabel}
本机调试接管：${status.enabled ? "已开启" : "已关闭，请先在设置 → 高级与维护 → 日志与诊断中开启"}

在这台电脑的 ${shell === "powershell" ? "PowerShell" : "终端（sh / bash / zsh）"} 中执行，工作目录任意。以下命令使用 AIO Hub 随附的运行时和 CLI，可直接运行：
${cli} state ${target}
${cli} observe ${target}
${cli} --help

界面操作：根据 observe 返回的 snapshotId 和 ref，使用 click / fill / scroll 等命令；操作时沿用上述 --pid 和 --window。
聊天作品：对 observe 返回的 frameScope 执行 observe --scope <frameScope>，用新快照 click 按钮或 fill 数值滑杆。
布局或滚动异常：保持异常页面打开，执行以下命令保存现场，--out 请选择可写目录中的新文件：
${cli} export ${target} --out aiohub-layout-${status.pid}.json

应用重启后 PID 会变化，可重新复制本说明，或执行以下命令查看当前实例及窗口：
${cli} instances
${cli} windows --pid ${status.pid}

CLI 文档：https://github.com/miaotouy/aio-hub/blob/main/docs/guide/production-control.md。
`;
}
