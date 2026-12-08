// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
/** Saved VCP configuration. Credentials travel only in direct settings requests/replies. */
export type VcpConnectionMode = "observer" | "distributed" | "both";
export type VcpNotificationMode = "off" | "floating" | "center" | "both";
export const VCP_MESSAGE_TYPES = [
  "RAG_RETRIEVAL_DETAILS",
  "META_THINKING_CHAIN",
  "AGENT_PRIVATE_CHAT_PREVIEW",
  "AI_MEMO_RETRIEVAL",
  "PLUGIN_STEP_STATUS",
  "vcp_log",
] as const;
export type VcpNotificationModeMap = Partial<
  Record<(typeof VCP_MESSAGE_TYPES)[number], VcpNotificationMode>
>;
export interface VcpConfig {
  wsUrl: string;
  vcpKey: string;
  vcpPath: string;
  adminPanelUrl: string;
  adminPanelAutoLogin: boolean;
  useLocalToolMedia: boolean;
  maxHistory: number;
  mode: VcpConnectionMode;
  vcpChatKey: string;
  vcpImageKey: string;
  vcpFileKey: string;
  notificationMode: VcpNotificationMode;
  notificationModes: VcpNotificationModeMap;
}
export interface VcpDistributedConfig {
  serverName: string;
  exposedToolIds: string[];
  disabledToolIds: string[];
  autoRegisterTools: boolean;
  externalFileTransferEnabled: boolean;
  enableBridge: boolean;
  disabledBridgeToolIds: string[];
}
export function defaultVcpConfig(): VcpConfig {
  return {
    wsUrl: "",
    vcpKey: "",
    vcpPath: "",
    adminPanelUrl: "",
    adminPanelAutoLogin: false,
    useLocalToolMedia: false,
    maxHistory: 500,
    mode: "both",
    vcpChatKey: "",
    vcpImageKey: "",
    vcpFileKey: "",
    notificationMode: "off",
    notificationModes: {
      AGENT_PRIVATE_CHAT_PREVIEW: "center",
      PLUGIN_STEP_STATUS: "center",
      vcp_log: "floating",
    },
  };
}
export function defaultVcpDistributedConfig(): VcpDistributedConfig {
  return {
    serverName: "AIO-Node",
    exposedToolIds: [],
    disabledToolIds: [],
    autoRegisterTools: true,
    externalFileTransferEnabled: true,
    enableBridge: true,
    disabledBridgeToolIds: [],
  };
}
export interface VcpSettingsConfig {
  connection: VcpConfig;
  distributed: VcpDistributedConfig;
}
export type VcpSettingsScope = keyof VcpSettingsConfig;
export interface VcpSettingsSnapshot<S extends VcpSettingsScope> {
  config: VcpSettingsConfig[S];
  revision: string;
}
export interface VcpSettingsSave<S extends VcpSettingsScope> {
  scope: S;
  operationId: string;
  expectedRevision: string;
  config: VcpSettingsConfig[S];
}
