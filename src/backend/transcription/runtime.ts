// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  resultSave,
  resultDelete,
} from "../../background-runtime/assets/transcription-results";
import type { TranscriptionResultsPort } from "../../shared/transcription/results";
import { createHash, randomUUID } from "node:crypto";
import { ChatTranscriptionTasks } from "../chat/transcription-tasks";
import {
  transcriptionJobTerminal,
  type TranscriptionJob,
} from "../chat/transcription-journal";
import { ToolRuntimeError, assertJson } from "../tools/types";
import type { BackgroundContextHostCapabilities } from "../../background-runtime/host/capabilities";
import {
  normalizeTranscriptionSettings,
  createDefaultTranscriptionConfig,
} from "../../shared/transcription/settings";
import { mergeContextDefaults } from "../../shared/chat/settings";
import type {
  TranscriptionRpc,
  TranscriptionTaskRecord,
  TranscriptionSubmit,
} from "../../shared/transcription/runtime";
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const id = (value: unknown): value is string =>
  typeof value === "string" && /^[a-zA-Z0-9_-]{1,256}$/.test(value);
const invalid = (): never => {
  throw new ToolRuntimeError(
    "TRANSCRIPTION_INVALID_REQUEST",
    "转写任务参数无效，请重新加载后重试"
  );
};
function fields(
  value: unknown,
  keys: string[]
): asserts value is Record<string, unknown> {
  if (!object(value) || Object.keys(value).some((key) => !keys.includes(key)))
    invalid();
}
function override(value: unknown) {
  fields(
    value,
    Object.keys(createDefaultTranscriptionConfig()).concat(
      "additionalPrompt",
      "ffmpegPath"
    )
  );
  const safe = (entry: unknown): void => {
    if (entry === null) invalid();
    if (typeof entry === "object")
      for (const [key, child] of Object.entries(entry as object)) {
        if (["__proto__", "prototype", "constructor"].includes(key)) invalid();
        safe(child);
      }
  };
  safe(value);
  try {
    normalizeTranscriptionSettings(
      mergeContextDefaults(createDefaultTranscriptionConfig(), value),
      true
    );
  } catch {
    invalid();
  }
  return value as TranscriptionSubmit["overrideConfig"];
}
/** Shared public commands never execute in or borrow lifetime from a window. */
export class TranscriptionRuntime {
  private generation = randomUUID();
  constructor(
    private owner: ChatTranscriptionTasks,
    private host: Pick<BackgroundContextHostCapabilities, "getAssetById">,
    private results?: TranscriptionResultsPort
  ) {
    if (results) owner.connectResults(results);
  }
  private async view(
    job: TranscriptionJob,
    detail = false
  ): Promise<TranscriptionTaskRecord> {
    const {
      config: _config,
      fingerprint: _fingerprint,
      fallbackModelIdentifier: _fallback,
      resultReference: _result,
      legacyResultText,
      asset,
      ...snapshot
    } = job;
    const current = asset
      ? undefined
      : await this.host.getAssetById?.(job.assetId);
    return {
      ...snapshot,
      ...(asset ?? {
        assetType: (current?.type ??
          "document") as TranscriptionTaskRecord["assetType"],
        filename: current?.name ?? "资产已移除",
        path: current?.path ?? "",
        mimeType: current?.mimeType,
      }),
      ...(detail && legacyResultText !== undefined
        ? { resultText: legacyResultText }
        : {}),
    };
  }
  async call<M extends keyof TranscriptionRpc>(
    method: M,
    payload: unknown
  ): Promise<TranscriptionRpc[M]["result"]> {
    assertJson(payload);
    try {
      return (await this.dispatch(
        method,
        payload
      )) as TranscriptionRpc[M]["result"];
    } catch (error) {
      if (error instanceof ToolRuntimeError) throw error;
      if (error instanceof Error) {
        const code =
          error.message === "转写资产已删除"
            ? "TRANSCRIPTION_ASSET_MISSING"
            : error.message === "该资产格式暂不支持转写"
              ? "TRANSCRIPTION_UNSUPPORTED"
              : error.message === "该资产已有转写任务，请等待或取消当前任务"
                ? "TRANSCRIPTION_ACTIVE_TASK"
                : undefined;
        if (code) throw new ToolRuntimeError(code, error.message);
      }
      throw new ToolRuntimeError(
        "TRANSCRIPTION_FAILED",
        error instanceof Error &&
          !("code" in error) &&
          /^[\u4e00-\u9fff]/.test(error.message)
          ? error.message
          : "转写任务暂时无法读取或保存，请检查数据目录后重试"
      );
    }
  }
  private async dispatch(method: keyof TranscriptionRpc, payload: unknown) {
    if (
      method === "transcription.result.read" ||
      method === "transcription.result.save" ||
      method === "transcription.result.delete"
    ) {
      if (!this.results)
        throw new ToolRuntimeError(
          "TRANSCRIPTION_UNAVAILABLE",
          "转写结果服务尚未连接，请重新启动应用"
        );
      if (method === "transcription.result.read") {
        fields(payload, ["assetId"]);
        if (!id(payload.assetId)) invalid();
        return this.results.read(payload.assetId as string);
      }
      if (method === "transcription.result.delete") {
        fields(payload, ["assetId", "operationId", "expectedRevision"]);
        return this.owner.deleteResult(resultDelete(payload));
      }
      fields(payload, ["assetId", "operationId", "expectedRevision", "text"]);
      const command = resultSave(payload);
      return this.owner.withResultEdit(
        command.assetId,
        () => this.results!.save(command),
        () => this.results!.replay(command)
      );
    }
    if (method === "transcription.submit") {
      fields(payload, ["assetId", "operationId", "overrideConfig"]);
      if (!id(payload.assetId) || !id(payload.operationId)) invalid();
      if (payload.overrideConfig !== undefined)
        override(payload.overrideConfig);
      const receipt = await this.owner.admit(
        payload as unknown as TranscriptionSubmit
      );
      return this.view((await this.owner.journal.get(receipt.id))!);
    }
    if (method === "transcription.list") {
      fields(payload, ["version"]);
      if (
        payload.version !== undefined &&
        (typeof payload.version !== "string" || payload.version.length > 128)
      )
        invalid();
      await this.owner.ready();
      const versionOf = (entries: unknown[][]) =>
        createHash("sha256")
          .update(this.generation + JSON.stringify(entries))
          .digest("hex");
      if (
        payload.version !== undefined &&
        versionOf(await this.owner.journal.visibleVersions()) ===
          payload.version
      )
        return { version: payload.version };
      const jobs = (await this.owner.journal.list()).reverse();
      return {
        version: versionOf(jobs.map((job) => [job.id, job.revision])),
        tasks: await Promise.all(jobs.map((job) => this.view(job))),
      };
    }
    if (method === "transcription.hide") {
      fields(payload, ["ids"]);
      if (
        !Array.isArray(payload.ids) ||
        payload.ids.length < 1 ||
        payload.ids.length > 2000 ||
        !payload.ids.every(id)
      )
        invalid();
      await this.owner.hide([...new Set(payload.ids as string[])]);
      return null;
    }
    fields(payload, ["id"]);
    if (!id(payload.id)) invalid();
    if (method === "transcription.cancel") {
      const task = await this.owner.cancel(payload.id as string);
      if (!transcriptionJobTerminal(task)) await this.owner.wait(task.id);
    } else if (method !== "transcription.get") invalid();
    await this.owner.ready();
    const job = await this.owner.journal.get(payload.id as string);
    if (!job)
      throw new ToolRuntimeError(
        "TRANSCRIPTION_NOT_FOUND",
        "转写任务不存在，请刷新列表"
      );
    return this.view(job, true);
  }
}
