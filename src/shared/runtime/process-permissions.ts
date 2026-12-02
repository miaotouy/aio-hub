// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import {
  bunSnippetMethod,
  sessionShellMethod,
  shellKinds,
  type ShellKind,
} from "./process-settings";

export const processRuleActions = ["allow", "ask", "deny"] as const;
export type ProcessRuleAction = (typeof processRuleActions)[number];
export type ProcessPermissionMode = "confirm" | "rules" | "full";
export type ProcessRuleTarget = { executable: string; cwd: string } & (
  | { method: "run"; args: string[] }
  | { method: "shell"; shell: ShellKind; script: string }
);
export type ProcessRule = { action: ProcessRuleAction; executable: string } & (
  | { method: "run"; args: string[]; cwd?: string }
  | { method: "shell"; shell: ShellKind; script: string; cwd: string }
);
export interface ProcessPermissions {
  mode: ProcessPermissionMode;
  rules: ProcessRule[];
}
export interface ProcessPermissionsSnapshot {
  agentId: string;
  agentName: string;
  revision: string;
  permissions: ProcessPermissions | null;
}
export interface ProcessPermissionsSave {
  agentId: string;
  expectedRevision: string;
  permissions: ProcessPermissions | null;
  confirmFullAccess?: boolean;
}
export const maxProcessRules = 64;

const validText = (value: unknown) =>
  typeof value === "string" && value.length <= 16000 && !value.includes("\0");
const absolutePath = (value: unknown) =>
  validText(value) && /^(\/|[a-z]:[\\/]|\\\\)/i.test(value as string);

export function isProcessRule(value: unknown): value is ProcessRule {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const rule = value as Record<string, unknown>;
  if (
    !processRuleActions.includes(rule.action as ProcessRuleAction) ||
    !absolutePath(rule.executable)
  )
    return false;
  if (rule.method === "run")
    return (
      (rule.cwd === undefined || absolutePath(rule.cwd)) &&
      Array.isArray(rule.args) &&
      rule.args.length <= 128 &&
      rule.args.every(validText) &&
      JSON.stringify(rule.args).length <= 16000
    );
  return (
    rule.method === "shell" &&
    absolutePath(rule.cwd) &&
    shellKinds.includes(rule.shell as ShellKind) &&
    validText(rule.script) &&
    !!rule.script
  );
}

export function isProcessPermissions(
  value: unknown
): value is ProcessPermissions {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const policy = value as ProcessPermissions;
  return (
    ["confirm", "rules", "full"].includes(policy.mode) &&
    Array.isArray(policy.rules) &&
    policy.rules.length <= maxProcessRules &&
    policy.rules.every(isProcessRule)
  );
}

export function matchesProcessRule(
  rule: ProcessRule,
  target: ProcessRuleTarget | ProcessRule
) {
  if (
    rule.executable !== target.executable ||
    (rule.cwd !== undefined && rule.cwd !== target.cwd)
  )
    return false;
  if (rule.method === "run" && target.method === "run")
    return (
      rule.args.length === target.args.length &&
      rule.args.every((arg, i) => arg === target.args[i])
    );
  return (
    rule.method === "shell" &&
    target.method === "shell" &&
    rule.shell === target.shell &&
    rule.script === target.script
  );
}

export function processDecision(
  policy: ProcessPermissions | undefined,
  target: ProcessRuleTarget
) {
  if (!policy) return "legacy";
  if (policy.mode === "confirm") return "manual";
  const matches = policy.rules.filter((rule) =>
    matchesProcessRule(rule, target)
  );
  if (matches.some((rule) => rule.action === "deny")) return "deny";
  if (policy.mode === "full") return "allow";
  const scoped = matches.filter((rule) => rule.cwd !== undefined);
  const applicable = scoped.length ? scoped : matches;
  if (applicable.some((rule) => rule.action === "ask")) return "ask";
  return applicable.some((rule) => rule.action === "allow") ? "allow" : "ask";
}

/** The approval card and runtime use the same exact scope for a remembered decision. */
export function ruleFromProcessApproval(
  method: string,
  details: Record<string, unknown>,
  action: "allow" | "deny"
): ProcessRule | undefined {
  const { executable, cwd, shell, script, args } = details;
  const rule =
    method === "shell" || method === sessionShellMethod
      ? { method: "shell" as const, executable, cwd, shell, script, action }
      : {
          method: method === bunSnippetMethod ? "run" : method,
          executable,
          cwd,
          args,
          action,
        };
  return isProcessRule(rule) && absolutePath(cwd) ? rule : undefined;
}
