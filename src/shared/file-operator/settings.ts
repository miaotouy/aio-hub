// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type {
  AioFileOperatorConfig,
  OperationLogEntry,
} from "../../tools/aio-file-operator/types";
export interface FileOperatorSettingsSnapshot {
  config: AioFileOperatorConfig;
  revision: string;
  workspace: string;
  securityAudit: OperationLogEntry[];
  auditRevision: string;
}
export interface FileOperatorAuditSnapshot {
  entries: OperationLogEntry[];
  revision: string;
}
export interface FileOperatorSettingsSave {
  operationId: string;
  expectedRevision: string;
  config: AioFileOperatorConfig;
}
export interface FileOperatorSettingsRpc {
  "fileOperator.readAudit": { params: null; result: FileOperatorAuditSnapshot };
  "fileOperator.clearAudit": {
    params: { operationId: string; expectedAuditRevision: string };
    result: null;
  };
  "fileOperator.readSettings": {
    params: null;
    result: FileOperatorSettingsSnapshot;
  };
  "fileOperator.saveSettings": {
    params: FileOperatorSettingsSave;
    result: { revision: string };
  };
  "fileOperator.defaultDirectories": { params: null; result: string[] };
  "fileOperator.clearSecurityAudit": {
    params: { operationId: string; expectedAuditRevision: string };
    result: null;
  };
}
export const FILE_OPERATOR_SETTINGS_METHODS = [
  "fileOperator.readAudit",
  "fileOperator.clearAudit",
  "fileOperator.readSettings",
  "fileOperator.saveSettings",
  "fileOperator.defaultDirectories",
  "fileOperator.clearSecurityAudit",
] as const satisfies readonly (keyof FileOperatorSettingsRpc)[];
export function createFileOperatorSettingsClient(transport: {
  call<M extends keyof FileOperatorSettingsRpc>(
    method: M,
    payload: FileOperatorSettingsRpc[M]["params"]
  ): Promise<FileOperatorSettingsRpc[M]["result"]>;
}) {
  return {
    readAudit: () => transport.call("fileOperator.readAudit", null),
    clearAudit: (
      command: FileOperatorSettingsRpc["fileOperator.clearAudit"]["params"]
    ) => transport.call("fileOperator.clearAudit", command),
    read: () => transport.call("fileOperator.readSettings", null),
    save: (command: FileOperatorSettingsSave) =>
      transport.call("fileOperator.saveSettings", command),
    defaultDirectories: () =>
      transport.call("fileOperator.defaultDirectories", null),
    clearSecurityAudit: (
      command: FileOperatorSettingsRpc["fileOperator.clearSecurityAudit"]["params"]
    ) => transport.call("fileOperator.clearSecurityAudit", command),
  };
}
