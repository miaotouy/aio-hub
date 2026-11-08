// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
/** The legacy action suites exercise compatibility I/O; backend settings contracts have disk-backed tests. */
import {
  DEFAULT_CONFIG,
  getDefaultAllowedDirectories,
} from "../tools/aio-file-operator/config";
import type { FileOperatorSettingsSnapshot } from "../shared/file-operator/settings";
import type { AioFileOperatorConfig } from "../tools/aio-file-operator/types";
let snapshot: FileOperatorSettingsSnapshot | undefined;
let revision = 0;
async function read() {
  snapshot ??= {
    config: {
      ...DEFAULT_CONFIG,
      allowedDirectories: await getDefaultAllowedDirectories(),
      blackListRules: [],
    },
    revision: String(revision),
    workspace: "C:/aio-file-settings-fixture/workspace",
    securityAudit: [],
    auditRevision: "0",
  };
  return JSON.parse(JSON.stringify(snapshot)) as FileOperatorSettingsSnapshot;
}
export const fileOperatorSettingsClient = {
  read,
  async save(command: {
    expectedRevision: string;
    config: AioFileOperatorConfig;
  }) {
    await read();
    if (command.expectedRevision !== snapshot!.revision)
      throw Error("配置已更新");
    snapshot!.config = JSON.parse(JSON.stringify(command.config));
    snapshot!.revision = String(++revision);
    return { revision: snapshot!.revision };
  },
  defaultDirectories: getDefaultAllowedDirectories,
  clearSecurityAudit: async () => null,
};
