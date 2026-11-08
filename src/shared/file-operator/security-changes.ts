// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type {
  AioFileOperatorConfig,
  OperationLogEntry,
  SecurityRule,
} from "../../tools/aio-file-operator/types";
type SecurityChange = Pick<OperationLogEntry, "method" | "params">;

export function getSecurityChanges(
  before: AioFileOperatorConfig,
  after: AioFileOperatorConfig
): SecurityChange[] {
  const changes: SecurityChange[] = [];
  const ruleLabel = (rule?: SecurityRule) =>
    rule ? (rule.type === "block" ? "禁止" : "审批") : "无规则";
  const previousRules = new Map(
    before.blackListRules.map((rule) => [rule.id, rule])
  );
  const nextRules = new Map(
    after.blackListRules.map((rule) => [rule.id, rule])
  );
  for (const rule of after.blackListRules) {
    const previous = previousRules.get(rule.id);
    if (
      !previous ||
      previous.type !== rule.type ||
      previous.path !== rule.path
    ) {
      changes.push({
        method: previous ? "更新安全规则" : "新增安全规则",
        params: {
          path: rule.path,
          ...(previous && previous.path !== rule.path
            ? { previousPath: previous.path }
            : {}),
          before: ruleLabel(previous),
          after: ruleLabel(rule),
        },
      });
    }
  }
  for (const rule of before.blackListRules) {
    if (!nextRules.has(rule.id)) {
      changes.push({
        method: "删除安全规则",
        params: { path: rule.path, before: ruleLabel(rule), after: "无规则" },
      });
    }
  }
  if (before.sandboxMode !== after.sandboxMode) {
    const modeLabel = (mode: AioFileOperatorConfig["sandboxMode"]) =>
      mode === "blacklist" ? "黑名单" : "白名单";
    changes.push({
      method: "切换沙箱模式",
      params: {
        before: modeLabel(before.sandboxMode),
        after: modeLabel(after.sandboxMode),
      },
    });
  }
  for (const path of after.allowedDirectories) {
    if (!before.allowedDirectories.includes(path)) {
      changes.push({
        method: "新增白名单目录",
        params: { path, before: "未列入", after: "允许访问" },
      });
    }
  }
  for (const path of before.allowedDirectories) {
    if (!after.allowedDirectories.includes(path)) {
      changes.push({
        method: "删除白名单目录",
        params: { path, before: "允许访问", after: "未列入" },
      });
    }
  }
  return changes;
}
