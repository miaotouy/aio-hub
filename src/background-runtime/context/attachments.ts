// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import {
  AttachmentSizeError,
  ContextDependencyError,
} from "../../shared/chat/context-errors";
import {
  containedApplicationPath,
  applicationPath,
  relativeApplicationPath,
} from "../host/application-files";
import { sessionWorkspaces } from "../host/tool-work-directory";
import { assetPath } from "../host/asset-path";
import { FileSecurity, type AgentFileSecurity } from "../host/file-security";
import { AsyncOperationOwner } from "../../utils/asyncOperationOwner";
import type { PipelineAttachment } from "../../shared/chat/pipeline-attachment";
import type { VcpLocalMediaBinding } from "../../types/local-media";

const MAX_BYTES = 64 * 1024 * 1024;
const digest = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

export interface ContextAttachmentHost {
  sessionId?: string;
  root: string;
  getAssetRoot(): Promise<string>;
  getLocalSecurity(): Promise<AgentFileSecurity>;
  authorizeAgentAsset?(
    source: Extract<PipelineAttachment["source"], { kind: "agent-private" }>
  ): Promise<void>;
  resolveVcpToolMedia?(location: {
    path: string;
    vcpLocal: VcpLocalMediaBinding;
  }): Promise<string>;
}

/** Task-scoped immutable byte snapshots. Every local access rechecks current path policy. */
export class NodeContextAttachments {
  private snapshots = new Map<string, Promise<ArrayBuffer>>();
  private cachedImages = new Map<string, ArrayBuffer>();
  private evictedImages = new Map<string, string>();
  private bytes = 0;
  private closed = false;
  private owner: AsyncOperationOwner;
  private signal: AbortSignal;
  private disposal?: Promise<void>;
  constructor(
    private host: ContextAttachmentHost,
    signal?: AbortSignal
  ) {
    this.owner = new AsyncOperationOwner(signal);
    this.signal = this.owner.signal;
  }
  private check() {
    this.signal?.throwIfAborted();
    if (this.closed) throw new Error("上下文附件已释放");
  }
  read(attachment: PipelineAttachment): Promise<ArrayBuffer> {
    return this.owner.observe(() => this.readSnapshot(attachment));
  }
  // Only library images can be reloaded. Keep local files pinned and preserve
  // the content used by earlier token estimates and slice plans on a cache miss.
  private makeRoom(size: number) {
    for (const [key, image] of this.cachedImages) {
      if (this.bytes + size <= MAX_BYTES) break;
      this.evictedImages.set(key, digest(new Uint8Array(image)));
      this.cachedImages.delete(key);
      this.snapshots.delete(key);
      this.bytes -= image.byteLength;
    }
  }
  private async readSnapshot(
    attachment: PipelineAttachment
  ): Promise<ArrayBuffer> {
    this.check();
    const source = attachment.source;
    let file: string | undefined, security: FileSecurity | undefined;
    if (source.kind === "local-file") {
      const config = await this.host.getLocalSecurity();
      this.check();
      security = new FileSecurity({
        ...config,
        ...(this.host.sessionId && {
          sessionWorkspaces: await sessionWorkspaces(
            this.host.root,
            this.host.sessionId
          ),
        }),
        maxFileSize: Math.min(config.maxFileSize ?? MAX_BYTES, MAX_BYTES),
        approvalGranted: !source.vcpLocal && source.approvalGranted === true,
      });
      if (source.vcpLocal) {
        if (!this.host.resolveVcpToolMedia) throw Error("VCP 附件服务尚未就绪");
        file = await this.host.resolveVcpToolMedia({
          path: source.path,
          vcpLocal: source.vcpLocal,
        });
      } else file = source.path;
      await security.ensurePath(file);
    } else if (source.kind === "asset-library") {
      file = await assetPath(await this.host.getAssetRoot(), source.path);
    } else if (source.kind === "agent-private") {
      if (!this.host.authorizeAgentAsset)
        throw new ContextDependencyError("请在角色聊天中读取预设附件");
      await this.host.authorizeAgentAsset(source);
      this.check();
      const id = relativeApplicationPath(source.agentId);
      if (id.includes("/")) throw new Error("智能体标识无效");
      file = await containedApplicationPath(
        applicationPath(this.host.root, "agent-manager/agents/" + id),
        relativeApplicationPath(source.relativePath.replace(/\\/g, "/"))
      );
    }
    this.check();
    const key = JSON.stringify(source);
    let pending = this.snapshots.get(key);
    if (!pending) {
      pending = (async () => {
        const tooLarge = () =>
          new AttachmentSizeError(
            `附件「${attachment.name}」超过单文件读取上限 64 MiB，请压缩后重试。`
          );
        let data: Uint8Array;
        if (source.kind === "message-text") {
          if (source.text.length > MAX_BYTES) throw tooLarge();
          data = new TextEncoder().encode(source.text);
        } else if (source.kind === "inline") {
          if (source.base64.length > Math.ceil(MAX_BYTES / 3) * 4)
            throw tooLarge();
          if (
            !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
              source.base64
            )
          )
            throw new Error("附件 Base64 数据无效");
          data = Buffer.from(source.base64, "base64");
        } else if (security) data = await security.readBytes(file!);
        else {
          const handle = await fs.open(file!, "r");
          try {
            const stat = await handle.stat();
            if (!stat.isFile()) throw new Error("附件需为普通文件");
            if (stat.size > MAX_BYTES) throw tooLarge();
            data = await handle.readFile();
          } finally {
            await handle.close();
          }
        }
        this.check();
        if (data.byteLength > MAX_BYTES) throw tooLarge();
        const previous = this.evictedImages.get(key);
        if (previous && previous !== digest(data))
          throw new ContextDependencyError(
            `附件「${attachment.name}」内容已变化，请重新发送。`
          );
        const reloadable =
          source.kind === "asset-library" && attachment.type === "image";
        this.makeRoom(data.byteLength);
        const fits = this.bytes + data.byteLength <= MAX_BYTES;
        if (!fits && !reloadable)
          throw new AttachmentSizeError(
            `加入「${attachment.name}」后，上下文附件总量超过 64 MiB，请减少附件后重试。`
          );
        const snapshot = new ArrayBuffer(data.byteLength);
        new Uint8Array(snapshot).set(data);
        if (fits) {
          this.bytes += snapshot.byteLength;
          if (reloadable) this.cachedImages.set(key, snapshot);
          this.evictedImages.delete(key);
        } else {
          // Pinned files occupy the cache; process this image without retaining it.
          this.evictedImages.set(key, previous ?? digest(data));
          this.snapshots.delete(key);
        }
        return snapshot;
      })();
      this.snapshots.set(key, pending);
      void pending.catch(() => {
        if (this.snapshots.get(key) === pending) this.snapshots.delete(key);
      });
    }
    const snapshot = await pending;
    this.check();
    // Cached bytes are immutable, but the current policy may have tightened since the first read.
    security?.ensureSize(snapshot.byteLength);
    return snapshot;
  }
  /** Reopen derived transcription bytes after send preparation; preserve source media identity. */
  async invalidateTranscriptions() {
    await Promise.all(
      [...this.snapshots].map(async ([key, pending]) => {
        const source = JSON.parse(key) as PipelineAttachment["source"];
        if (
          source.kind !== "asset-library" ||
          !/^derived\/.*\/transcription\.md$/.test(source.path)
        )
          return;
        const bytes = await pending.catch(() => undefined);
        if (this.snapshots.get(key) !== pending) return;
        this.snapshots.delete(key);
        if (bytes) this.bytes -= bytes.byteLength;
      })
    );
  }
  dispose() {
    this.closed = true;
    return (this.disposal ??= this.owner.dispose().then(() => {
      this.snapshots.clear();
      this.cachedImages.clear();
      this.evictedImages.clear();
      this.bytes = 0;
    }));
  }
}
