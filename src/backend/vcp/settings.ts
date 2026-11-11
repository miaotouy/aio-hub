// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  JsonSettingsRepository,
  JsonDocumentError,
  dataObject,
  dataRevision,
} from "../storage/json-document";
import { readVcpConfig, VCP_SETTINGS_FILES } from "./config";
import { assertJson } from "../tools/types";
import { isEntityId } from "../../shared/runtime/entity-id";
import type {
  VcpSettingsConfig,
  VcpSettingsScope,
  VcpSettingsSnapshot,
} from "../../shared/vcp/settings";
/** Both domains share file queues with execution reads and archive publication. */
export class VcpSettingsRepository {
  private files;
  constructor(root: string, changed?: () => void) {
    const create = <S extends VcpSettingsScope>(scope: S) =>
      new JsonSettingsRepository<VcpSettingsConfig[S]>({
        root,
        file: VCP_SETTINGS_FILES[scope],
        code: "VCP_SETTINGS",
        label: "VCP 配置",
        limit: 1024 ** 2,
        normalize: (value, full) => readVcpConfig(scope, value, full),
        changed,
      });
    this.files = {
      connection: create("connection"),
      distributed: create("distributed"),
    };
  }
  read<S extends VcpSettingsScope>(
    scope: S,
    signal?: AbortSignal
  ): Promise<VcpSettingsSnapshot<S>> {
    return this.files[scope].read(signal) as Promise<VcpSettingsSnapshot<S>>;
  }
  async save(value: unknown) {
    assertJson(value);
    if (
      !dataObject(value) ||
      Object.keys(value).some(
        (key) =>
          !["scope", "operationId", "expectedRevision", "config"].includes(key)
      ) ||
      !["connection", "distributed"].includes(value.scope as string) ||
      !isEntityId(value.operationId) ||
      !dataRevision(value.expectedRevision)
    )
      throw new JsonDocumentError(
        "VCP_SETTINGS_INVALID",
        "请完整加载 VCP 配置后保存"
      );
    const { scope, ...command } = value;
    return this.files[scope as VcpSettingsScope].save(command);
  }
  archiveScope<T>(action: () => Promise<T>, restoring: boolean): Promise<T> {
    return this.files.connection.archiveScope(
      () => this.files.distributed.archiveScope(action, restoring),
      restoring
    );
  }
  async validateArchive(paths?: readonly string[]) {
    for (const file of Object.values(this.files))
      await file.validateArchive(paths);
  }
  async shutdown() {
    await Promise.all(Object.values(this.files).map((file) => file.shutdown()));
  }
}
