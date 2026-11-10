// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import {
  JsonDocumentFile,
  dataObject,
  documentHash,
  dataRevision,
} from "../storage/json-document";
import {
  normalizeAssetDescriptionSettings,
  type AssetDescriptionSettingsSave,
  type AssetDescriptionSettingsSnapshot,
} from "../../shared/runtime/agent-asset-descriptions";
import { assertJson } from "../tools/types";
import { isEntityId } from "../../shared/runtime/entity-id";
const META = "__assetDescriptionSettingsBackend";
interface State {
  version: 1;
  generation?: string;
  operations: { id: string; fingerprint: string; revision: string }[];
}
/** Shared saved configuration for editors and new asset description batches. */
export class AssetDescriptionSettingsRepository {
  private file: JsonDocumentFile;
  constructor(
    root: string,
    private changed?: () => void
  ) {
    this.file = new JsonDocumentFile(
      root,
      "agent-manager/asset-description.json",
      META,
      "ASSET_DESCRIPTION_SETTINGS",
      "描述生成设置"
    );
  }
  private config(value: unknown, full = false) {
    try {
      return normalizeAssetDescriptionSettings(value, full);
    } catch {
      return this.file.fail("INVALID", "描述生成设置字段无效，请检查后重试");
    }
  }
  private state(value: Record<string, unknown>): State {
    const v = value[META];
    if (v === undefined) return { version: 1, operations: [] };
    if (
      !dataObject(v) ||
      v.version !== 1 ||
      (v.generation !== undefined && !isEntityId(v.generation)) ||
      !Array.isArray(v.operations) ||
      v.operations.length > 128 ||
      v.operations.some(
        (op) =>
          !dataObject(op) ||
          !isEntityId(op.id) ||
          !dataRevision(op.fingerprint) ||
          !dataRevision(op.revision)
      ) ||
      new Set(v.operations.map((op) => op.id)).size !== v.operations.length
    )
      return this.file.fail(
        "INVALID",
        "描述生成保存记录损坏，原文件已保留，请检查后重新加载"
      );
    return structuredClone(v) as unknown as State;
  }
  private revision(value: Record<string, unknown>) {
    const { [META]: _private, ...config } = value;
    return documentHash([config, this.state(value).generation ?? null]);
  }
  private snapshot(
    value: Record<string, unknown>
  ): AssetDescriptionSettingsSnapshot {
    return { config: this.config(value), revision: this.revision(value) };
  }
  async read(signal?: AbortSignal) {
    signal?.throwIfAborted();
    const { value } = await this.file.read();
    signal?.throwIfAborted();
    return this.snapshot(value);
  }
  async save(input: unknown) {
    assertJson(input);
    if (
      !dataObject(input) ||
      Object.keys(input).some(
        (key) => !["operationId", "expectedRevision", "config"].includes(key)
      ) ||
      !isEntityId(input.operationId) ||
      !dataRevision(input.expectedRevision)
    )
      return this.file.fail("INVALID", "请完整加载描述生成设置后保存");
    const command = structuredClone(
      input
    ) as unknown as AssetDescriptionSettingsSave;
    command.config = this.config(command.config, true);
    return this.file.transact((value) => {
      const before = this.snapshot(value),
        state = this.state(value),
        fingerprint = documentHash([command.expectedRevision, command.config]);
      const prior = state.operations.find(
        (op) => op.id === command.operationId
      );
      if (prior) {
        if (prior.fingerprint !== fingerprint)
          return this.file.fail(
            "OPERATION_CONFLICT",
            "该保存操作已用于其他内容，请重新加载后保存"
          );
        return { result: { revision: prior.revision } };
      }
      if (before.revision !== command.expectedRevision)
        return this.file.fail(
          "CONFLICT",
          "描述生成设置已在其他窗口更新，请保留当前编辑并重新加载"
        );
      state.generation = randomUUID();
      const next = {
        ...value,
        ...command.config,
        version: value.version ?? "1.0.0",
        [META]: state,
      };
      const result = { revision: this.revision(next) };
      state.operations = [
        ...state.operations,
        { id: command.operationId, fingerprint, ...result },
      ].slice(-128);
      return { result, next };
    }, this.changed);
  }
  archiveScope<T>(action: () => Promise<T>, restoring: boolean) {
    return this.file.archiveScope(action, restoring ? this.changed : undefined);
  }
  validateArchive(paths?: readonly string[]) {
    return this.file.validateArchive(paths, (value) => this.snapshot(value));
  }
  shutdown() {
    return this.file.shutdown();
  }
}
