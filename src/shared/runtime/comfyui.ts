// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
export type AppValue = string | number | boolean;
export type AppInput = {
  label: string;
  kind: "image" | "text" | "integer" | "number" | "boolean" | "choice";
  initial: AppValue;
  options?: AppValue[];
  multiline?: boolean;
  min?: number;
  max?: number;
  step?: number;
};
export type ComfyApp = {
  appId: string;
  /** 删除连接后仍保留引用；在 connections 中找不到时请重新选择。 */
  defaultConnectionId: string;
  editorConnectionId?: string;
  history?: { connectionId: string; promptId: string };
  name: string;
  inputs: AppInput[];
};
export type AppCandidate = {
  id: string;
  name: string;
  created: number;
  count: number;
  issue: string;
};

export type ComfyConnectionKind = "local" | "lan" | "remote" | "cloud";
export type ComfyConnection = {
  connectionId: string;
  kind: ComfyConnectionKind;
  name: string;
  apiBaseUrl: string;
  editorUrl?: string;
  authRef?: string;
  adapter: "native";
  port?: number; // 仅本机
};
/** 新建省略 connectionId；编辑传完整配置。本机名称留空时按端口命名，编辑器地址自动生成。 */
export type ComfyConnectionInput = { connectionId?: string } & (
  | { kind: "local"; port: number; name?: string }
  | {
      kind: Exclude<ComfyConnectionKind, "local">;
      name: string;
      apiBaseUrl: string;
      editorUrl?: string;
      authRef?: string;
    }
);
export type ComfyProbe = { ok: boolean; message: string };
export type ComfyConnectionTest = { api: ComfyProbe; editor?: ComfyProbe };
export type ComfyRun = {
  runId: string;
  appId: string;
  appName: string;
  created: number; // 毫秒
  target: ComfyConnection;
  promptId: string;
};

/** comfyui 工具调用。library/connections/runs/recent 用 query，其余用 execute。
 * 当前仅 local 可 recent/capture/importFile/run；远端可管理、测试、设默认。
 * run 省略 connectionId 走应用默认；等待阶段进度 data 含 runId、promptId。
 * runs 返回已取得任务号的记录，最新在前。refetch 只取结果，沿用原目标。
 */
export type ComfyMethods = {
  connections: [Record<string, never>, ComfyConnection[]];
  saveConnection: [ComfyConnectionInput, ComfyConnection];
  removeConnection: [{ connectionId: string }, boolean];
  testConnection: [{ connectionId: string }, ComfyConnectionTest];
  library: [Record<string, never>, ComfyApp[]];
  recent: [{ connectionId: string }, AppCandidate[]];
  capture: [{ connectionId: string; promptId: string; name: string }, ComfyApp];
  importFile: [
    { connectionId: string; content: string; name: string },
    ComfyApp,
  ];
  setDefault: [{ appId: string; connectionId: string }, ComfyApp];
  remove: [{ appId: string }, boolean];
  run: [{ appId: string; connectionId?: string; values: AppValue[] }, string[]];
  runs: [{ appId?: string }, ComfyRun[]];
  refetch: [{ runId: string }, string[]];
};
