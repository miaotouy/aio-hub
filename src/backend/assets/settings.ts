// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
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
/** View and document-conversion revisions are independently derived from saved business content. */
export class AssetManagerSettingsRepository {
  private file: JsonDocumentFile;
  constructor(
    root: string,
    private changed?: () => void
  ) {
    this.file = new JsonDocumentFile({
      root,
      file: "asset-manager/config.json",
      code: "ASSET_SETTINGS",
      label: "资产管理设置",
    });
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
      revision: documentHash(config),
    };
  }
  async read<D extends AssetSettingsDomain>(domain: D) {
    return this.snapshot(domain, (await this.file.read()).value);
  }
  async readForExecution() {
    const { value } = await this.file.read();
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
    return this.file.transact(
      (value) => {
        const before = this.snapshot(domain, value);
        if (before.revision !== command.expectedRevision)
          return this.file.fail(
            "CONFLICT",
            "此项设置已在其他窗口更新，请保留当前编辑并重新加载"
          );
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
        };
        const result = { revision: this.snapshot(domain, next).revision };
        return { result, next };
      },
      {
        committed: this.changed,
        operation: {
          id: command.operationId,
          fingerprint: documentHash([
            domain,
            command.expectedRevision,
            command.config,
          ]),
        },
      }
    );
  }
  archiveScope<T>(action: () => Promise<T>, restoring: boolean) {
    return this.file.archiveScope(action, restoring, this.changed);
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
/** Read-only execution access shares the same schema and physical-file queue. */
export async function readDocumentConversionSettings(root: string) {
  const repository = new AssetManagerSettingsRepository(root);
  try {
    return await repository.readForExecution();
  } finally {
    await repository.shutdown();
  }
}
