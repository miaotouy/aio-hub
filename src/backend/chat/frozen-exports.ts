// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createHash, randomUUID } from "node:crypto";
import { ToolRuntimeError } from "../tools/types";
const TTL = 10 * 60_000;
const MAX_BYTES = 128 * 1024 ** 2;
interface FrozenExport {
  owner?: string;
  content: string;
  digest: string;
  bytes: number;
  expires: number;
  released: boolean;
  taskId?: string;
}
/** Bounded preview bytes outlive UI release only while an accepted task owns them. */
export class FrozenExports {
  private cache = new Map<string, FrozenExport>();
  private timer?: ReturnType<typeof setTimeout>;
  constructor(private code: string) {}
  private fail(suffix: string, message: string): never {
    throw new ToolRuntimeError(this.code + "_" + suffix, message);
  }
  private prune() {
    for (const [id, entry] of this.cache)
      if (!entry.taskId && (entry.released || entry.expires <= Date.now()))
        this.cache.delete(id);
    clearTimeout(this.timer);
    const expiry = Math.min(
      ...[...this.cache.values()]
        .filter((entry) => !entry.taskId)
        .map((entry) => entry.expires)
    );
    if (Number.isFinite(expiry)) {
      this.timer = setTimeout(
        () => this.prune(),
        Math.max(1, expiry - Date.now())
      );
      this.timer.unref();
    }
  }
  capture(content: string, owner?: string) {
    this.prune();
    const bytes = Buffer.byteLength(content);
    if (
      this.cache.size >= 8 ||
      [...this.cache.values()].reduce(
        (sum, entry) => sum + entry.bytes,
        bytes
      ) > MAX_BYTES
    )
      this.fail("BUSY", "导出预览占用较多，请关闭已有预览后重试");
    const previewId = randomUUID(),
      digest = createHash("sha256").update(content).digest("hex");
    this.cache.set(previewId, {
      owner,
      content,
      digest,
      bytes,
      expires: Date.now() + TTL,
      released: false,
    });
    this.prune();
    return { previewId, content, digest };
  }
  private get(id: string, digest: string) {
    this.prune();
    const entry = this.cache.get(id);
    if (!entry || entry.digest !== digest)
      this.fail("PREVIEW_EXPIRED", "导出预览已失效，请刷新预览后重试");
    return entry;
  }
  reserve(id: string, digest: string, taskId: string) {
    const entry = this.get(id, digest);
    if (entry.taskId) this.fail("BUSY", "此预览正在保存，请等待导出结果");
    entry.taskId = taskId;
    return () => {
      if (entry.taskId === taskId) entry.taskId = undefined;
      this.prune();
    };
  }
  reserved(id: string, digest: string, taskId: string) {
    const entry = this.get(id, digest);
    if (entry.taskId !== taskId)
      this.fail("PREVIEW_EXPIRED", "导出预览尚未受理，请重新提交");
    return entry;
  }
  release(id: string) {
    const entry = this.cache.get(id);
    if (entry) entry.released = true;
    this.prune();
  }
  releaseOwner(owner: string) {
    for (const entry of this.cache.values())
      if (entry.owner === owner) entry.released = true;
    this.prune();
  }
  clear() {
    clearTimeout(this.timer);
    this.cache.clear();
  }
}
