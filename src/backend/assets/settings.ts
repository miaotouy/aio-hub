// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import {
  JsonDocumentFile,
  dataObject,
  documentHash,
  dataRevision,
} from "../storage/json-document";
import { isEntityId } from "../../shared/runtime/entity-id";
import {
  normalizeAssetSettings,
  type AssetSettingsDomain,
  type AssetSettingsDomains,
  type AssetSettingsSnapshot,
  type AssetSettingsSave,
} from "../../shared/runtime/asset-manager-settings";
import { assertJson } from "../tools/types";
const META = "__assetManagerSettingsBackend";
interface State {
  version: 1;
  generations: Partial<Record<AssetSettingsDomain, string>>;
  operations: { id: string; fingerprint: string; revision: string }[];
}
/** One file owner, with independent view and document-conversion edit generations. */
export class AssetManagerSettingsRepository {
  private file: JsonDocumentFile;
  constructor(
    root: string,
    private changed?: () => void
  ) {
    this.file = new JsonDocumentFile(
      root,
      "asset-manager/config.json",
      META,
      "ASSET_SETTINGS",
      "资产管理设置"
    );
  }
  private state(value: Record<string, unknown>): State {
    const v = value[META];
    if (v === undefined) return { version: 1, generations: {}, operations: [] };
    if (
      !dataObject(v) ||
      v.version !== 1 ||
      !dataObject(v.generations) ||
      Object.entries(v.generations).some(
        ([k, id]) => !["view", "conversion"].includes(k) || !isEntityId(id)
      ) ||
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
        "资产管理保存记录损坏，原文件已保留，请检查后重新加载"
      );
    return structuredClone(v) as unknown as State;
  }
  private config<D extends AssetSettingsDomain>(
    domain: D,
    value: unknown,
    full = false
  ): AssetSettingsDomains[D] {
    try {
      return normalizeAssetSettings(domain, value, full);
    } catch {
      return this.file.fail(
        "INVALID",
        "资产管理设置字段无效，原文件已保留，请检查后重试"
      );
    }
  }
  private snapshot<D extends AssetSettingsDomain>(
    domain: D,
    value: Record<string, unknown>
  ): AssetSettingsSnapshot<AssetSettingsDomains[D]> {
    const config = this.config(
      domain,
      domain === "view"
        ? value
        : value.documentConversion === undefined
          ? {}
          : value.documentConversion
    );
    return {
      config,
      revision: documentHash([
        domain,
        config,
        this.state(value).generations[domain] ?? null,
      ]),
    };
  }
  async read<D extends AssetSettingsDomain>(domain: D) {
    return this.snapshot(domain, (await this.file.read()).value);
  }
  async readForExecution() {
    const { value } = await this.file.read();
    this.state(value);
    // Keep the established opt-in: a missing conversion section leaves legacy documents unchanged.
    return value.documentConversion === undefined
      ? undefined
      : this.config("conversion", value.documentConversion);
  }
  async save<D extends AssetSettingsDomain>(domain: D, input: unknown) {
    assertJson(input);
    if (
      !dataObject(input) ||
      Object.keys(input).some(
        (k) => !["operationId", "expectedRevision", "config"].includes(k)
      ) ||
      !isEntityId(input.operationId) ||
      !dataRevision(input.expectedRevision)
    )
      return this.file.fail("INVALID", "请完整加载资产管理设置后保存");
    const command = structuredClone(input) as unknown as AssetSettingsSave<
      AssetSettingsDomains[D]
    >;
    command.config = this.config(domain, command.config, true);
    return this.file.transact((value) => {
      const before = this.snapshot(domain, value),
        state = this.state(value),
        fingerprint = documentHash([
          domain,
          command.expectedRevision,
          command.config,
        ]);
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
          "此项设置已在其他窗口更新，请保留当前编辑并重新加载"
        );
      state.generations[domain] = randomUUID();
      const next: Record<string, unknown> = {
        ...value,
        version: value.version ?? "1.0.0",
        ...(domain === "view"
          ? command.config
          : {
              documentConversion: {
                ...(dataObject(value.documentConversion)
                  ? value.documentConversion
                  : {}),
                ...command.config,
              },
            }),
        [META]: state,
      };
      const result = { revision: this.snapshot(domain, next).revision };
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
    return this.file.validateArchive(paths, (value) => {
      this.snapshot("view", value);
      this.snapshot("conversion", value);
    });
  }
  shutdown() {
    return this.file.shutdown();
  }
}
/** Read-only execution access shares the same schema, physical-file queue and archive lock. */
export async function readDocumentConversionSettings(root: string) {
  const repository = new AssetManagerSettingsRepository(root);
  try {
    return await repository.readForExecution();
  } finally {
    await repository.shutdown();
  }
}
