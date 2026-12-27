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
export type WorkflowSpec = {
  workflow: string;
  summary: string;
  guide?: string;
  inputs: Record<
    string,
    {
      node: string;
      widget: string;
      description?: string;
      required?: boolean;
      randomValue?: -1;
    }
  >;
  outputs: string[];
};
export type WorkflowFields = {
  inputs: {
    node: string;
    widget: string;
    label: string;
    kind?: AppInput["kind"];
    selected: boolean;
  }[];
  outputs: { node: string; label: string; selected: boolean }[];
};
export type ComfyApp = {
  agent?: WorkflowSpec;
  appId: string;
  /** 删除连接后仍保留引用；在 connections 中找不到时请重新选择。 */
  defaultConnectionId: string;
  editorConnectionId?: string;
  hasWorkflow?: boolean;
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
export type ComfyAuthMode = "bearer" | "api-key" | "basic";
export const desktopStartup = {
  min: 10,
  max: 600,
  defaultSeconds: 120,
} as const;
export type ComfyConnection = {
  connectionId: string;
  kind: ComfyConnectionKind;
  name: string;
  apiBaseUrl: string;
  editorUrl?: string;
  authRef?: string;
  authMode?: ComfyAuthMode;
  adapter: "native";
  port?: number; // 仅本机
  desktopStartupSeconds?: number; // 仅本机，省略时由用户手动启动
};
/** 新建省略 connectionId；编辑传完整配置。本机名称留空时按端口命名，编辑器地址自动生成。 */
export type ComfyConnectionInput = { connectionId?: string } & (
  | {
      kind: "local";
      port: number;
      name?: string;
      desktopStartupSeconds?: number;
    }
  | {
      kind: Exclude<ComfyConnectionKind, "local">;
      name: string;
      apiBaseUrl: string;
      editorUrl?: string;
      /** 仅保存时传入。省略保留同址认证；null 仅清除所填地址的认证。 */
      auth?: { mode: ComfyAuthMode; value: string } | null;
    }
);
export type ComfyProbe = { ok: boolean; message: string };
export type ComfyConnectionTest = { api: ComfyProbe; editor?: ComfyProbe };
export type ComfyLocalInstance = {
  name: string;
  kind: "desktop" | "portable" | "source" | "service";
  path?: string;
  port: number;
  defaultPort?: boolean;
  desktopAutoLaunch?: boolean;
  online: boolean;
};
export type ComfyRun = {
  agentId?: string;
  runId: string;
  appName: string;
  created: number; // 毫秒
  target: ComfyConnection;
  promptId: string;
} & (
  | { appId: string }
  // 编辑器任务只在手动收录成功后记入历史。
  | { editorAssetIds: string[] }
);

/** 仅用于主窗口和发起选图的编辑页之间。 */
export type ComfyImageRequest = {
  connectionId: string;
  editorUrl: string;
  requestId: string;
};

type EditorMessage = {
  connectionId: string;
  editorUrl: string;
  content: string;
};
/** content 为 JSON.stringify({ workflow, output })。 */
export type ComfyPublication = EditorMessage;
/** content 仅含本页提交回执；API 地址由宿主在启用工具栏时固定。 */
export type ComfyEditorOutputs = EditorMessage & {
  sourceApiBaseUrl: string;
};
export type EditorReceipt = {
  promptId: string;
  clientId: string;
  created: number;
};
export type EditorOutputRequest = Omit<ComfyEditorOutputs, "content"> &
  EditorReceipt;

/** comfyui 工具调用。查询方法见 comfyClient.ts 的 Query。
 * 标准 ComfyUI API 支持远程执行；纯画布转换需要本机编辑器。
 * run 省略 connectionId 走应用默认；等待阶段进度 data 含 runId、promptId。
 * runs 返回已取得任务号的记录，最新在前。refetch 仅用于应用运行，沿用原目标。
 */
export type ComfyMethods = {
  workflowFields: [{ appId: string }, WorkflowFields];
  configureWorkflow: [{ appId: string; spec: WorkflowSpec }, ComfyApp];
  connections: [Record<string, never>, ComfyConnection[]];
  scanLocal: [{ directory?: string }, ComfyLocalInstance[]];
  saveConnection: [ComfyConnectionInput, ComfyConnection];
  removeConnection: [{ connectionId: string }, boolean];
  testConnection: [{ connectionId: string }, ComfyConnectionTest];
  library: [Record<string, never>, ComfyApp[]];
  workflow: [{ appId: string }, string];
  uploadEditorImage: [
    {
      connectionId: string;
      editorUrl: string;
      confirmedApiBaseUrl: string;
      assetId: string;
    },
    string,
  ];
  previewEditorOutputs: [
    EditorOutputRequest,
    { connectionName: string; files: string[]; collected: boolean },
  ];
  collectEditorOutputs: [EditorOutputRequest, string[]];
  previewPublish: [
    ComfyPublication,
    {
      connectionName: string;
      apiBaseUrl: string;
      inputs: string[];
      outputs: string[];
      linkableApps?: { appId: string; name: string }[];
    },
  ];
  publish: [
    ComfyPublication & {
      name: string;
      confirmedApiBaseUrl: string;
      /** 指定时仅为匹配的应用补充画布，沿用原名称和运行配置。 */
      linkAppId?: string;
    },
    ComfyApp,
  ];
  recent: [{ connectionId: string }, AppCandidate[]];
  capture: [{ connectionId: string; promptId: string; name: string }, ComfyApp];
  importFile: [
    { connectionId: string; content: string; name: string },
    ComfyApp,
  ];
  setDefault: [{ appId: string; connectionId: string }, ComfyApp];
  remove: [{ appId: string }, boolean];
  run: [
    {
      appId: string;
      connectionId?: string;
      values: AppValue[];
      confirmedApiBaseUrl?: string;
    },
    string[],
  ];
  runs: [{ appId?: string }, ComfyRun[]];
  refetch: [{ runId: string }, string[]];
};
