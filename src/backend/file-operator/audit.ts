// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { hasFileRecoveryError } from "../../shared/runtime/file-recovery";
import type {
  ToolArguments,
  ToolTaskSnapshot,
} from "../../shared/runtime/tools";
import type { OperationLogEntry } from "../../shared/file-operator/types";
import { transferSourceLabel } from "../../shared/file-operator/transfers";
import { backendFileOperatorMethods } from "../../shared/tools/file-operator-methods";

/** Clearing hides only records settled in that snapshot; in-flight calls remain observable. */
export interface FileTaskAuditPosition {
  through: string;
  pending: string[];
}
const settled = (task: ToolTaskSnapshot) =>
  ["completed", "failed", "cancelled", "interrupted"].includes(task.status);
export const fileAuditLabels = new Map(
  backendFileOperatorMethods.map((method) => [
    method.name,
    method.displayName ?? method.name,
  ])
);
fileAuditLabels.set("external_file_transfer", "原始文件外传");
fileAuditLabels.set("render_preview", "预览聊天作品");
// Pre-merge task snapshots and imported logs carry the original action names.
const actionLabels = {
  write_file: "安全写入文件",
  append_file: "追加内容到文件",
  copy_file: "复制文件/目录",
  move_file: "移动/重命名文件/目录",
  list_directory: "列出目录内容",
  get_file_info: "获取文件元数据",
  path_exists: "检查路径是否存在",
};
for (const [method, label] of Object.entries(actionLabels))
  fileAuditLabels.set(method, label);
const modeLabels = new Map([
  ["copy", "复制"],
  ["move", "移动或重命名"],
  ["write", "写入"],
  ["append", "追加"],
  ["stat", "属性"],
  ["list", "列目录"],
  ["exists", "存在性"],
]);
const clean = (value: string, limit = 1024) =>
  value.replace(/[\x00-\x1f]/g, " ").slice(0, limit);

/** Explicit allowlist, independent of the Agent method's extensible argument bag. */
export function summarizeFileRequest(
  args: Readonly<ToolArguments>
): ToolArguments {
  const summary: ToolArguments = {};
  if (args.previewOnly === true) summary["操作"] = "预检";
  if (typeof args.ticket === "string") summary["操作"] = "修正草稿";
  if (typeof args.mode === "string" && modeLabels.has(args.mode))
    summary["操作"] = modeLabels.get(args.mode)!;
  for (const [field, label] of [
    ["path", "路径"],
    ["sourcePath", "源路径"],
    ["targetPath", "目标路径"],
    ["asset_id", "媒体资产 ID"],
    ["directoryPath", "搜索目录"],
    ["pattern", "文件名模式"],
  ]) {
    const value = args[field];
    if (typeof value === "string")
      summary[label] = clean(value, field === "pattern" ? 256 : 1024);
  }
  for (const [field, label] of [
    ["startLine", "起始行"],
    ["endLine", "结束行"],
    ["maxResults", "结果上限"],
  ]) {
    const value = args[field];
    if (typeof value === "number" && Number.isSafeInteger(value))
      summary[label] = value;
  }
  for (const [field, label] of [
    ["allowOverwrite", "允许覆盖"],
    ["recursive", "递归搜索"],
  ]) {
    if (typeof args[field] === "boolean")
      summary[label] = args[field] ? "是" : "否";
  }
  for (const [field, label] of [
    ["content", "内容字节数"],
    ["search", "搜索文本字节数"],
    ["replace", "替换文本字节数"],
  ]) {
    if (typeof args[field] === "string")
      summary[label] = Buffer.byteLength(args[field], "utf8");
  }
  const source = args.source;
  if (
    source &&
    typeof source === "object" &&
    !Array.isArray(source) &&
    source.type === "vcp" &&
    typeof source.serverId === "string"
  )
    summary["接收端"] = transferSourceLabel(source.serverId);
  return summary;
}
const failures: Record<string, string> = {
  FILE_PATH_CONFLICT: "源路径与目标路径重叠或指向同一位置，请选择独立位置",
  FILE_METADATA_UNSUPPORTED:
    "该文件或目标卷的存储属性暂不支持安全保留，请使用系统文件工具处理",
  FILE_METADATA_AUDIT_ACCESS_REQUIRED:
    "完整保留文件审计属性需要 Windows 审计权限，请使用具备该权限的身份重试",
  FILE_METADATA_CAPTURE_FAILED:
    "无法读取文件权限或扩展属性，请检查访问权限与目标卷能力后重试",
  FILE_METADATA_PRESERVATION_FAILED:
    "文件权限或扩展属性无法完整保留，请检查源文件与目标卷能力后重试",
  FILE_METADATA_RUNTIME_UNAVAILABLE:
    "文件元数据运行库不可用，请修复应用安装后重试",
  VCP_METHOD_NOT_EXPOSED: "分布式调用已关闭，请检查节点暴露设置",
  VCP_CONFIG_INVALID: "节点配置无效，请检查并重新保存",
  DISTRIBUTED_TOOL_TIMEOUT: "分布式调用超时，请确认文件状态后重试",
  FILE_TRANSFER_DISABLED: "节点已关闭外部文件传输",
  FILE_TRANSFER_TIMEOUT: "文件外传等待超时，请重新发起",
  FILE_TRANSFER_BUSY: "外传请求较多，请稍后重试",
  FILE_TRANSFER_RATE: "外传请求过于频繁，请稍后重试",
  FILE_POLICY_CHANGED: "文件安全规则已变更，请重新发起操作",
  FILE_PATH_CHANGED: "文件路径已变化，请重新发起操作",
  FILE_CHANGED: "文件内容已变化，请重新读取后重试",
  FILE_EXISTS: "目标已存在，请确认覆盖或选择其他路径",
  FILE_REPLACE_BACKUP_RETAINED: "旧目标已保留在保护区，请检查目标与保留路径",
  FILE_TRANSFER_RECOVERY_REQUIRED:
    "文件操作现场已保留，请检查源、目标、暂存与保护区",
  FILE_NOT_FOUND: "待操作的文件已不存在，请检查路径",
  FILE_MOVE_SOURCE_RETAINED: "目标已发布，部分源内容保留，请检查两处路径",
  FILE_PERMISSION_REQUIRED: "文件操作需要审批，请重新发起并确认",
  PERMISSION_DENIED: "文件访问被安全规则拦截，请检查允许目录和路径规则",
  APPROVAL_DENIED: "文件操作审批已拒绝",
  INVALID_FILE_PATH: "文件路径无效或过长，请检查路径",
  INVALID_FILE: "请选择普通文件后重试",
  BINARY_FILE: "请选择文本、文档或媒体文件",
  TASK_STATE_NOT_SAVED: "工具状态保存失败，请检查磁盘空间后再确认文件状态",
  RESULT_NOT_SAVED: "任务结果等待保存，请检查磁盘空间并保持应用运行",
};
function project(task: ToolTaskSnapshot): OperationLogEntry {
  // Old tasks had no argument summary; recover only approved path/size fields from their result.
  const value = task.result;
  const data =
    value && typeof value === "object" && !Array.isArray(value)
      ? value.data
      : undefined;
  const object =
    data && typeof data === "object" && !Array.isArray(data) ? data : {};
  const historical: ToolArguments = {};
  for (const field of [
    "path",
    "sourcePath",
    "targetPath",
    "directoryPath",
    "pattern",
  ])
    if (typeof object[field] === "string") historical[field] = object[field];
  const params = task.requestSummary ?? summarizeFileRequest(historical);
  const safeParams = { ...params };
  const recoveryCode = task.error?.code;
  const recoveryOutcome = hasFileRecoveryError(task);
  if (
    recoveryOutcome &&
    value &&
    typeof value === "object" &&
    !Array.isArray(value)
  ) {
    // Recovery errors carry only these actionable paths into the file-page projection.
    for (const [field, label] of [
      ["sourcePath", "源路径"],
      ["targetPath", "目标路径"],
      ["backupPath", "旧目标保护区"],
      ["stagePath", "暂存路径"],
    ])
      if (typeof value[field] === "string")
        safeParams[label] = clean(value[field]);
    if (
      Array.isArray(value.parentPaths) &&
      value.parentPaths.length <= 256 &&
      value.parentPaths.every((filename) => typeof filename === "string")
    )
      safeParams["本次创建的父目录"] = value.parentPaths.map((filename) =>
        clean(filename as string)
      );
  }
  if (
    typeof object.path === "string" &&
    safeParams["路径"] !== clean(object.path)
  )
    safeParams["实际路径"] = clean(object.path);
  if (
    task.status === "completed" &&
    typeof object.targetPath === "string" &&
    safeParams["目标路径"] !== clean(object.targetPath)
  )
    safeParams["实际目标路径"] = clean(object.targetPath);
  if (typeof object.size === "number" && Number.isSafeInteger(object.size))
    safeParams["文件字节数"] = object.size;
  const success = task.status === "completed";
  return {
    timestamp: task.updatedAt,
    method: fileAuditLabels.get(task.method) ?? "文件操作",
    params: safeParams,
    result: {
      success,
      message: success
        ? "操作已完成"
        : task.fileRecoveryResolvedAt !== undefined
          ? "文件恢复已确认处理"
          : recoveryOutcome
            ? failures[recoveryCode!]
            : task.status === "cancelled"
              ? "操作已取消"
              : task.status === "interrupted"
                ? "操作已中断，请确认文件状态后重试"
                : (failures[task.error?.code ?? ""] ??
                  "文件操作失败，请检查路径、权限和文件状态后重试"),
    },
  };
}
export function fileTaskAudit(
  tasks: readonly ToolTaskSnapshot[],
  position?: FileTaskAuditPosition,
  active: ReadonlySet<string> = new Set()
): Array<{ id: string; entry: OperationLogEntry }> {
  const through = position
    ? tasks.findIndex((task) => task.id === position.through)
    : -1;
  const pending = new Set(position?.pending);
  return tasks.flatMap((task, index) =>
    task.toolId === "aio-file-operator" &&
    !active.has(task.id) &&
    settled(task) &&
    task.requestSummary !== null &&
    (index > through || pending.has(task.id))
      ? [{ id: task.id, entry: project(task) }]
      : []
  );
}
export function clearedFileTaskAudit(
  tasks: readonly ToolTaskSnapshot[],
  active: ReadonlySet<string> = new Set()
): FileTaskAuditPosition | undefined {
  if (!tasks.length) return undefined;
  return {
    through: tasks[tasks.length - 1].id,
    pending: tasks
      .filter(
        (task) =>
          task.toolId === "aio-file-operator" &&
          (!settled(task) || active.has(task.id))
      )
      .map((task) => task.id),
  };
}
