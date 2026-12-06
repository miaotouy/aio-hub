// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createModuleLogger } from "../../backend/logging";
import type {
  Asset,
  AssetImportTiming,
  AssetImportTimingStage,
} from "../../types/asset-management";

const logger = createModuleLogger("backend/assets/import");
const MAX_BYTES = 2 * 1024 * 1024;
const milliseconds = (value: number) => Math.round(value * 100) / 100;

export function writeAssetImportDiagnostic(
  root: string,
  entry: Record<string, unknown>
) {
  try {
    const file = path.join(root, "logs/asset-import.log");
    const line =
      JSON.stringify({ timestamp: new Date().toISOString(), ...entry }) + "\n";
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const size = fs.existsSync(file) ? fs.statSync(file).size : 0;
    if (size + Buffer.byteLength(line) > MAX_BYTES) {
      fs.rmSync(file + ".1", { force: true });
      if (size) fs.renameSync(file, file + ".1");
    }
    fs.appendFileSync(file, line, "utf8");
  } catch (error) {
    logger.warn("资产导入耗时日志写入失败", error);
  }
}

/** One bounded record per attempt; diagnostics never change an import result. */
export class AssetImportTrace {
  readonly started = performance.now();
  readonly importId = randomUUID();
  readonly startedAt = new Date().toISOString();
  readonly stagesMs: AssetImportTiming["stagesMs"] = {};
  inputKind: AssetImportTiming["inputKind"] = "path";
  sourceSize?: number;
  sourceName?: string;
  sourceModule?: string;
  catalogEntries = 0;
  converted = false;
  deduplicationEnabled = true;
  thumbnailRequested = true;
  asset?: Asset;
  outcome: "created" | "deduplicated" | "failed" = "failed";
  private processingStarted?: number;
  private failedStage?: AssetImportTimingStage;

  beginProcessing() {
    this.processingStarted = performance.now();
  }
  add(stage: AssetImportTimingStage, elapsed: number) {
    this.stagesMs[stage] = (this.stagesMs[stage] ?? 0) + elapsed;
  }
  async measure<T>(
    stage: AssetImportTimingStage,
    action: () => Promise<T>
  ): Promise<T> {
    const started = performance.now();
    try {
      return await action();
    } catch (error) {
      this.failedStage ??= stage;
      throw error;
    } finally {
      this.add(stage, performance.now() - started);
    }
  }
  snapshot(): AssetImportTiming {
    return {
      importId: this.importId,
      startedAt: this.startedAt,
      inputKind: this.inputKind,
      sourceSize: this.sourceSize,
      catalogEntries: this.catalogEntries,
      converted: this.converted,
      deduplicationEnabled: this.deduplicationEnabled,
      thumbnailRequested: this.thumbnailRequested,
      prepareMs: milliseconds(
        performance.now() - (this.processingStarted ?? this.started)
      ),
      stagesMs: Object.fromEntries(
        Object.entries(this.stagesMs).map(([stage, elapsed]) => [
          stage,
          milliseconds(elapsed!),
        ])
      ),
    };
  }
  record(root: string, error?: unknown) {
    const { prepareMs: _prepareMs, ...timing } = this.snapshot();
    const entry = {
      event: "import",
      ...timing,
      timestamp: new Date().toISOString(),
      totalMs: milliseconds(performance.now() - this.started),
      outcome: error === undefined ? this.outcome : "failed",
      failedStage: error === undefined ? undefined : this.failedStage,
      assetId: this.asset?.id,
      type: this.asset?.type,
      mimeType: this.asset?.mimeType,
      storedSize: this.asset?.size,
      sourceName: this.sourceName,
      sourceModule: this.sourceModule,
      width: this.asset?.metadata?.width,
      height: this.asset?.metadata?.height,
      duration: this.asset?.metadata?.duration,
      hasThumbnail: Boolean(this.asset?.thumbnailPath),
      platform: process.platform,
      error:
        error === undefined
          ? undefined
          : {
              name: error instanceof Error ? error.name : "Error",
              code:
                error && typeof error === "object" && "code" in error
                  ? String(error.code)
                  : undefined,
            },
    };
    writeAssetImportDiagnostic(root, entry);
  }
}
