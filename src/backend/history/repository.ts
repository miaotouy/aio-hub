// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import {
  applicationPath,
  writeAtomic,
} from "../../background-runtime/host/application-files";
import { isEntityId } from "../../shared/runtime/entity-id";
import type {
  HistoryModule,
  HistoryItem,
  HistoryIndex,
} from "../../shared/runtime/tool-history";
import { dataObject, JsonDocumentFile } from "../storage/json-document";
import { assertJson } from "../tools/types";
import { createModuleLogger } from "../logging";

const logger = createModuleLogger("ToolHistory");

/** The index queue owns detail mutations and last-reference asset release across windows. */
export class ToolHistoryRepository {
  private file: JsonDocumentFile;
  constructor(
    private root: string,
    private module: HistoryModule,
    private releaseAsset: (
      id: string,
      module: HistoryModule
    ) => Promise<unknown>,
    private retainAsset: (id: string, module: HistoryModule) => Promise<unknown>
  ) {
    this.file = new JsonDocumentFile({
      root,
      file: `${module}/history-index.json`,
      code: "HISTORY",
      label: "历史记录索引",
      limit: 32 * 1024 ** 2,
    });
  }
  private item(value: unknown): HistoryItem {
    if (
      !dataObject(value) ||
      !isEntityId(value.id) ||
      typeof value.assetId !== "string" ||
      !value.assetId
    )
      this.file.fail("INVALID", "历史记录标识或图片引用无效，请检查原文件");
    return value as HistoryItem;
  }
  private index(
    value: Record<string, unknown>,
    raw: Buffer | null
  ): HistoryIndex {
    if (raw === null) return { version: "1.0.0", records: [] };
    if (!Array.isArray(value.records))
      this.file.fail("INVALID", "历史记录索引格式无效，请检查原文件");
    const records = value.records.map((item) => this.item(item));
    if (new Set(records.map((item) => item.id)).size !== records.length)
      this.file.fail("INVALID", "历史记录索引包含重复标识，请检查原文件");
    return {
      ...value,
      version: typeof value.version === "string" ? value.version : "1.0.0",
      records,
    };
  }
  private recordPath(id: unknown) {
    if (!isEntityId(id)) this.file.fail("INVALID", "历史记录标识无效");
    return applicationPath(this.root, `${this.module}/history/${id}.json`);
  }
  private async readRecord(id: string) {
    try {
      const record = this.item(
        JSON.parse(await fs.readFile(this.recordPath(id), "utf8"))
      );
      if (record.id !== id)
        this.file.fail("INVALID", "历史记录内容与文件标识不一致");
      return record;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }
  private async cleanup(removed: HistoryItem[], remaining: HistoryItem[]) {
    for (const item of removed) {
      try {
        await fs.rm(this.recordPath(item.id), { force: true });
      } catch (error) {
        logger.warn("清理历史详情失败", { id: item.id, error });
      }
    }
    const retained = new Set(remaining.map((item) => item.assetId));
    for (const id of new Set(removed.map((item) => item.assetId))) {
      if (retained.has(id)) continue;
      try {
        await this.releaseAsset(id, this.module);
      } catch (error) {
        logger.warn("移除历史图片来源失败", { id, error });
      }
    }
  }
  async call(input: unknown): Promise<unknown> {
    assertJson(input);
    if (!dataObject(input)) this.file.fail("INVALID", "历史记录操作无效");
    const command = input;
    if (command.module !== this.module)
      this.file.fail("INVALID", "历史记录工具无效");
    if (command.action === "list") {
      const { value, raw } = await this.file.read();
      return this.index(value, raw);
    }
    if (command.action === "read") {
      const id = command.id;
      this.recordPath(id);
      return this.file.transact(async () => ({
        result: await this.readRecord(id as string),
      }));
    }
    let detail: { id: string; content: string } | undefined;
    let removed: HistoryItem[] = [];
    let remaining: HistoryItem[] = [];
    return this.file.transact(
      async (value, raw) => {
        const index = this.index(value, raw);
        switch (command.action) {
          case "add": {
            const record = this.item(command.record),
              item = this.item(command.item);
            if (
              record.id !== item.id ||
              record.assetId !== item.assetId ||
              index.records.some((entry) => entry.id === item.id)
            )
              this.file.fail("INVALID", "历史记录内容与索引不一致或标识重复");
            await this.retainAsset(record.assetId, this.module);
            detail = {
              id: record.id,
              content: JSON.stringify(record, null, 2),
            };
            index.records.unshift(item);
            if (this.module === "color-picker")
              removed = index.records.splice(50);
            break;
          }
          case "update": {
            if (this.module !== "color-picker")
              this.file.fail("INVALID", "该历史记录不支持更新");
            const id = command.id;
            this.recordPath(id);
            const item = index.records.find((entry) => entry.id === id);
            if (!item) return { result: null };
            const record = await this.readRecord(id as string);
            if (!record)
              this.file.fail("MISSING", "历史记录详情缺失，请重新加载");
            if (
              !dataObject(command.updates) ||
              (command.itemUpdates !== undefined &&
                !dataObject(command.itemUpdates))
            )
              this.file.fail("INVALID", "历史记录更新内容无效");
            const updated = this.item({
              ...record,
              ...command.updates,
              id: record.id,
              createdAt: record.createdAt,
            });
            // 图片归属固定，编辑只更新分析结果和手动取色。
            if (updated.assetId !== record.assetId)
              this.file.fail("INVALID", "更新历史记录时请保留原图片引用");
            detail = {
              id: record.id,
              content: JSON.stringify(updated, null, 2),
            };
            Object.assign(item, command.itemUpdates, {
              id: record.id,
              assetId: record.assetId,
            });
            break;
          }
          case "delete": {
            this.recordPath(command.id);
            removed = index.records.filter((item) => item.id === command.id);
            if (!removed.length) return { result: null };
            index.records = index.records.filter(
              (item) => item.id !== command.id
            );
            break;
          }
          case "clear":
            removed = index.records;
            index.records = [];
            break;
          default:
            this.file.fail("INVALID", "历史记录操作无效");
        }
        remaining = index.records;
        return {
          result: null,
          next: index as unknown as Record<string, unknown>,
        };
      },
      {
        publish: async (prepared) => {
          if (!prepared) return;
          if (detail)
            await writeAtomic(this.recordPath(detail.id), detail.content);
          await writeAtomic(
            applicationPath(this.root, prepared.relative),
            prepared.content
          );
          await this.cleanup(removed, remaining);
        },
      }
    );
  }
  archiveScope<T>(action: () => Promise<T>, restoring: boolean) {
    return this.file.archiveScope(action, restoring);
  }
  validateArchive(paths?: readonly string[]) {
    return this.file.validateArchive(paths, (value) => {
      if (Object.keys(value).length) this.index(value, Buffer.from("existing"));
    });
  }
  shutdown() {
    return this.file.shutdown();
  }
}
