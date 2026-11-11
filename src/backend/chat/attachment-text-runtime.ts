// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type {
  ChatAttachmentTextCommand,
  ChatAttachmentTextResult,
} from "../../shared/runtime/chat-attachment-text";
import type { BackgroundContextServices } from "../../background-runtime/context/services";
import type { LlmConfiguration } from "../../llm-apis/configuration/configurationRuntime";
import { isEntityId } from "../../shared/runtime/entity-id";
import { stripLlmSecrets } from "../../utils/llm-secret/profiles";
import { assertJson } from "../tools/types";
import { ChatContextError } from "./context-command";
import { ChatContextConfiguration } from "./context-configuration";
import { createContextAttachments } from "./context-attachments";
import { createModuleLogger } from "../logging";
import { waitForOwnerOperation } from "../../utils/waitForOwnerOperation";
import { textCharacterCount } from "../../tools/llm-chat/utils/virtualAttachments";
const logger = createModuleLogger("backend/chat/attachment-text");
function invalid(): never {
  throw new ChatContextError(
    "INVALID_ARGUMENTS",
    "附件读取参数无效，请重新打开消息或导出窗口"
  );
}
function requestId(value: unknown): string {
  if (
    typeof value !== "string" ||
    !value ||
    value.length > 128 ||
    /[\x00-\x1f]/.test(value)
  )
    invalid();
  return value;
}
function validate(value: unknown): ChatAttachmentTextCommand {
  assertJson(value);
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  const c = value as Record<string, unknown>;
  if (
    Object.keys(c).some(
      (k) =>
        ![
          "requestId",
          "assetIds",
          "modelId",
          "profileId",
          "messageDepth",
          "purpose",
        ].includes(k)
    ) ||
    !Array.isArray(c.assetIds) ||
    c.assetIds.length > 128 ||
    c.assetIds.some((id) => !isEntityId(id)) ||
    new Set(c.assetIds).size !== c.assetIds.length ||
    !["characters", "export"].includes(c.purpose as string) ||
    (c.modelId !== undefined &&
      (typeof c.modelId !== "string" ||
        !c.modelId ||
        c.modelId.length > 1024 ||
        /[\x00-\x1f]/.test(c.modelId))) ||
    (c.profileId !== undefined && !isEntityId(c.profileId)) ||
    (c.messageDepth !== undefined &&
      (!Number.isSafeInteger(c.messageDepth) || Number(c.messageDepth) < 0)) ||
    (c.purpose === "characters" && (!c.modelId || !c.profileId))
  )
    invalid();
  requestId(c.requestId);
  return structuredClone(c) as unknown as ChatAttachmentTextCommand;
}
interface Job {
  abort: AbortController;
  owner: Promise<ChatAttachmentTextResult>;
}
interface Waiting {
  ready: () => void;
  signal: AbortSignal;
  abort: () => void;
}
/** Read-only attachment owner: bounded physical work, prompt cancellation, no transcription task creation. */
export class ChatAttachmentTextRuntime {
  private configuration: ChatContextConfiguration;
  private active = new Map<string, Job>();
  private running = 0;
  private waiting: Waiting[] = [];
  private stopping?: Promise<void>;
  constructor(
    root: string,
    private resources: BackgroundContextServices,
    private llm: Pick<LlmConfiguration, "load">
  ) {
    this.configuration = new ChatContextConfiguration(root);
  }
  read(
    value: unknown,
    ownerSignal?: AbortSignal
  ): Promise<ChatAttachmentTextResult> {
    const command = validate(value);
    if (this.stopping)
      throw new ChatContextError("RUNTIME_STOPPED", "附件读取服务已退出");
    if (this.active.has(command.requestId))
      throw new ChatContextError(
        "ATTACHMENT_READ_CONFLICT",
        "此附件读取仍在处理中"
      );
    if (this.active.size >= 256)
      throw new ChatContextError(
        "ATTACHMENT_READ_BUSY",
        "附件读取较多，请稍后重试"
      );
    const abort = new AbortController();
    const cancelOwner = () => abort.abort(ownerSignal?.reason);
    if (ownerSignal?.aborted) cancelOwner();
    else ownerSignal?.addEventListener("abort", cancelOwner, { once: true });
    const timer = setTimeout(
      () =>
        abort.abort(
          new ChatContextError(
            "ATTACHMENT_READ_TIMEOUT",
            "附件读取超时，请检查文件后重试"
          )
        ),
      90000
    );
    timer.unref();
    const owner = this.execute(command, abort.signal)
      .catch((error) => {
        if (abort.signal.aborted) throw abort.signal.reason;
        throw error;
      })
      .finally(() => {
        clearTimeout(timer);
        ownerSignal?.removeEventListener("abort", cancelOwner);
        this.active.delete(command.requestId);
      });
    this.active.set(command.requestId, { abort, owner });
    return ownerSignal
      ? owner
      : waitForOwnerOperation(() => owner, abort.signal);
  }
  cancel(value: unknown): boolean {
    if (
      !value ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      Object.keys(value).some((k) => k !== "requestId")
    )
      invalid();
    const id = requestId((value as { requestId?: unknown }).requestId);
    const job = this.active.get(id);
    if (!job) return false;
    job.abort.abort(
      new ChatContextError("ATTACHMENT_READ_CANCELLED", "附件读取已取消")
    );
    return true;
  }
  private acquire(signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    if (this.running < 4) {
      this.running++;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const entry: Waiting = {
        signal,
        ready: resolve,
        abort: () => {
          this.waiting = this.waiting.filter((item) => item !== entry);
          reject(signal.reason);
        },
      };
      this.waiting.push(entry);
      signal.addEventListener("abort", entry.abort, { once: true });
    });
  }
  private release() {
    const next = this.waiting.shift();
    if (!next) {
      this.running--;
      return;
    }
    next.signal.removeEventListener("abort", next.abort);
    next.ready();
  }
  private async execute(
    command: ChatAttachmentTextCommand,
    signal: AbortSignal
  ): Promise<ChatAttachmentTextResult> {
    await this.acquire(signal);
    let scope:
      | Awaited<ReturnType<BackgroundContextServices["createAttachmentScope"]>>
      | undefined;
    try {
      signal.throwIfAborted();
      if (!command.assetIds.length) return { characterCount: 0, texts: [] };
      const [settings, saved] = await Promise.all([
        this.configuration.loadSettings(signal),
        this.llm.load(),
      ]);
      signal.throwIfAborted();
      const profiles = stripLlmSecrets(saved.profiles);
      if (
        command.purpose === "characters" &&
        !profiles.some(
          (p) =>
            p.id === command.profileId &&
            p.models.some((m) => m.id === command.modelId)
        )
      )
        throw new ChatContextError(
          "ATTACHMENT_MODEL_CHANGED",
          "统计使用的模型或渠道已变化，请重新选择模型"
        );
      scope = this.resources.createAttachmentScope({ signal });
      const resolver = createContextAttachments(
        scope,
        settings,
        profiles,
        logger
      );
      const result: ChatAttachmentTextResult = { characterCount: 0, texts: [] };
      let bytes = 0;
      for (const id of command.assetIds) {
        signal.throwIfAborted();
        const asset = await resolver.getAssetById(id);
        signal.throwIfAborted();
        if (!asset || asset.id !== id)
          throw new ChatContextError(
            "ASSET_NOT_FOUND",
            "附件已删除或无法读取，请在资产库检查文件"
          );
        const item = await resolver.resolveAttachmentContent(
          asset,
          command.modelId ?? "",
          command.profileId ?? "",
          {
            force: command.purpose === "export",
            silent: true,
            messageDepth: command.messageDepth,
          }
        );
        signal.throwIfAborted();
        if (item.type !== "text" || !item.content) continue;
        result.characterCount += textCharacterCount(item.content);
        if (command.purpose === "export") {
          bytes += Buffer.byteLength(item.content);
          if (bytes > 32 * 1024 * 1024)
            throw new ChatContextError(
              "ATTACHMENT_TEXT_TOO_LARGE",
              "附件文本超过 32 MiB，请分批导出"
            );
          result.texts.push({ assetId: id, content: item.content });
        }
      }
      return result;
    } finally {
      await scope?.dispose();
      this.release();
    }
  }
  shutdown(): Promise<void> {
    if (this.stopping) return this.stopping;
    for (const job of this.active.values())
      job.abort.abort(
        new ChatContextError("RUNTIME_STOPPED", "附件读取服务已退出")
      );
    return (this.stopping = Promise.allSettled(
      [...this.active.values()].map((job) => job.owner)
    ).then(() => {}));
  }
}
