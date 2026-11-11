// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { withinPath } from "../../background-runtime/host/file-security";
import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { lock } from "proper-lockfile";
import {
  containedApplicationPath,
  applicationPath,
  canonicalPath,
  relativeApplicationPath,
  writeAtomic,
} from "../../background-runtime/host/application-files";
import type { VcpSettingsRepository } from "./settings";
import type {
  VcpEmoticonEntry,
  VcpEmoticonSnapshot,
} from "../../shared/vcp/emoticons";
import { ToolRuntimeError } from "../tools/types";
const FILE = "vcp-connector/emoticon_library.json",
  META = "__vcpEmoticonsBackend";
const LIMIT = 8 * 1024 * 1024,
  MAX_ITEMS = 20000,
  MAX_ENTRIES = 100000;
const hash = (v: string) => createHash("sha256").update(v).digest("hex");
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
function fail(message: string): never {
  throw new ToolRuntimeError("VCP_EMOTICONS_FAILED", message);
}
function segment(v: unknown): v is string {
  if (typeof v !== "string" || v.length > 255 || v.includes("/")) return false;
  try {
    relativeApplicationPath(v);
    return true;
  } catch {
    return false;
  }
}
function entry(v: unknown): v is VcpEmoticonEntry {
  return (
    object(v) &&
    segment(v.category) &&
    v.category.endsWith("表情包") &&
    segment(v.filename) &&
    typeof v.searchKey === "string" &&
    v.searchKey === v.filename.replace(/\.[^.]+$/, "").toLowerCase()
  );
}
async function read(filename: string): Promise<string | null> {
  let file;
  try {
    file = await fs.open(filename, "r");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > LIMIT)
      fail("表情包索引超过大小限制，请整理后重试");
    const chunks: Buffer[] = [];
    let size = 0;
    while (size <= LIMIT) {
      const buf = Buffer.alloc(Math.min(65536, LIMIT + 1 - size));
      const { bytesRead } = await file.read(buf, 0, buf.length, null);
      if (!bytesRead) break;
      chunks.push(buf.subarray(0, bytesRead));
      size += bytesRead;
    }
    if (size > LIMIT) fail("表情包索引超过大小限制，请整理后重试");
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      Buffer.concat(chunks)
    );
  } finally {
    await file.close();
  }
}
function parseIndex(raw: string | null): Record<string, unknown> {
  let document: Record<string, unknown>;
  try {
    document =
      raw === null ? { items: [] } : JSON.parse(raw.replace(/^\uFEFF/, ""));
    if (
      !object(document) ||
      !Array.isArray(document.items) ||
      document.items.length > MAX_ITEMS ||
      !document.items.every(entry)
    )
      fail("表情包索引格式无效，原文件已保留，请修复后刷新");
    const meta = document[META];
    if (
      meta !== undefined &&
      (!object(meta) ||
        meta.version !== 1 ||
        typeof meta.source !== "string" ||
        !/^[a-f0-9]{64}$/.test(meta.source))
    )
      fail("表情包索引保存记录无效，原文件已保留，请修复后刷新");
  } catch {
    fail("表情包索引格式无效，原文件已保留，请修复后刷新");
  }
  return document;
}
/** Owns directory traversal and cache writes independently of WebSocket/page lifetime. */
export class VcpEmoticonIndex {
  private state: VcpEmoticonSnapshot = {
    generation: randomUUID(),
    revision: 0,
    configRevision: "",
    status: "idle",
    error: "",
    items: [],
  };
  private source = "";
  private scanned = false;
  private raw: string | null = null;
  private document: Record<string, unknown> = { items: [] };
  private loaded = false;
  private release?: () => Promise<void>;
  private compromised = false;
  private closing = false;
  private running?: Promise<void>;
  private requested = false;
  private force = false;
  private scan?: AbortController;
  private archiveBarrier?: Promise<void>;
  constructor(
    private root: string,
    private settings: Pick<VcpSettingsRepository, "read">,
    private changed?: () => void
  ) {}
  private publish() {
    this.state.revision++;
    try {
      this.changed?.();
    } catch {
      /* Observer only. */
    }
  }
  snapshot(): VcpEmoticonSnapshot {
    return structuredClone(this.state);
  }
  async read() {
    // Startup is normally already running; first callers get a coherent saved-config revision.
    if (!this.state.configRevision) await this.start();
    return this.snapshot();
  }
  start() {
    return this.request(false);
  }
  settingsChanged(): Promise<void> {
    if (this.closing) return Promise.resolve();
    if (this.archiveBarrier)
      return this.archiveBarrier.then(() => this.settingsChanged());
    this.scan?.abort();
    return this.request(false);
  }
  async refresh() {
    await this.request(true);
    return this.snapshot();
  }
  private request(force: boolean): Promise<void> {
    if (this.closing) return Promise.resolve();
    if (this.archiveBarrier)
      return this.archiveBarrier.then(() => this.request(force));
    // Identical refreshes share the same scan; config notifications always request reconciliation.
    if (
      this.running &&
      force &&
      this.state.status === "scanning" &&
      !this.scan?.signal.aborted
    )
      return this.running;
    this.requested = true;
    this.force ||= force;
    if (this.running) return this.running;
    this.running = (async () => {
      while (this.requested && !this.closing && !this.archiveBarrier) {
        this.requested = false;
        const rescan = this.force;
        this.force = false;
        const controller = (this.scan = new AbortController());
        try {
          await this.reconcile(rescan, controller.signal);
        } catch (e) {
          if (!controller.signal.aborted && !this.closing) {
            this.state.status = "error";
            this.state.error =
              e instanceof ToolRuntimeError
                ? e.message
                : "表情包索引读取或扫描失败，请检查目录与文件权限后刷新";
            this.publish();
          }
        }
      }
    })().finally(() => {
      this.running = undefined;
      this.scan = undefined;
      // A notification may land between loop settlement and this finalizer.
      if (this.requested && !this.closing && !this.archiveBarrier)
        return this.request(false);
    });
    return this.running;
  }
  async archiveScope<T>(
    action: () => Promise<T>,
    restoring: boolean
  ): Promise<T> {
    const previous = this.archiveBarrier;
    let release!: () => void;
    const barrier = new Promise<void>((done) => {
      release = done;
    });
    this.archiveBarrier = barrier;
    try {
      await previous;
      await this.running;
      await this.ensureOwner();
      return await action();
    } finally {
      if (restoring) {
        this.source = "";
        this.scanned = false;
        this.loaded = false;
        this.raw = null;
        this.document = { items: [] };
        this.state.generation = randomUUID();
        this.state.items = [];
        this.state.configRevision = "";
        this.state.status = "idle";
        this.state.error = "";
        this.publish();
      }
      if (this.archiveBarrier === barrier) this.archiveBarrier = undefined;
      release();
      if (this.requested && !this.closing && !this.archiveBarrier)
        void this.request(false);
    }
  }
  async validateArchive(paths?: readonly string[]) {
    if (paths && !paths.some((path) => path.toLowerCase() === FILE)) return;
    parseIndex(await read(applicationPath(this.root, FILE)));
  }
  private async ensureOwner() {
    if (this.compromised) fail("表情包索引写锁失效，请重新启动应用");
    const target = applicationPath(this.root, "vcp-connector/emoticons.lock");
    await fs.mkdir(path.dirname(target), { recursive: true });
    try {
      this.release ??= await lock(target, {
        realpath: false,
        lockfilePath: target,
        stale: 30000,
        update: 5000,
        retries: 0,
        onCompromised: () => {
          this.compromised = true;
          this.scan?.abort();
          this.state.status = "error";
          this.state.error = "表情包索引写锁失效，请重新启动应用";
          this.publish();
        },
      });
    } catch {
      fail("表情包索引正在由其他实例使用，请关闭该实例后刷新");
    }
  }
  private async load() {
    if (this.loaded) return;
    await this.ensureOwner();
    try {
      this.raw = await read(applicationPath(this.root, FILE));
      this.document = parseIndex(this.raw);
      this.loaded = true;
    } catch (e) {
      await this.release?.();
      this.release = undefined;
      throw e;
    }
  }
  private async reconcile(force: boolean, signal: AbortSignal) {
    const saved = await this.settings.read("connection");
    signal.throwIfAborted();
    const source = saved.config.vcpPath
      ? path.resolve(saved.config.vcpPath)
      : "";
    if (saved.config.vcpPath && !path.isAbsolute(saved.config.vcpPath))
      fail("请为 VCP 配置绝对目录后刷新表情包索引");
    if (source !== this.source) {
      this.source = source;
      this.state.items = [];
      this.scanned = false;
    }
    if (this.state.configRevision !== saved.revision) {
      this.state.configRevision = saved.revision;
      this.publish();
    }
    if (!source) {
      this.state.items = [];
      this.state.status = "idle";
      this.state.error = "";
      this.publish();
      return;
    }
    await this.load();
    signal.throwIfAborted();
    const fingerprint = hash(source);
    const meta = this.document[META];
    if (!this.scanned && object(meta) && meta.source === fingerprint) {
      this.state.items = (this.document.items as VcpEmoticonEntry[]).map(
        ({ category, filename, searchKey }) => ({
          category,
          filename,
          searchKey,
        })
      );
    }
    if (this.scanned && !force) return;
    this.state.status = "scanning";
    this.state.error = "";
    this.publish();
    const items = await this.walk(source, signal);
    signal.throwIfAborted();
    // External config edits and late saves cannot publish a scan for an obsolete root.
    if ((await this.settings.read("connection")).revision !== saved.revision) {
      this.requested = true;
      return;
    }
    await this.persist(items, fingerprint, signal);
    signal.throwIfAborted();
    this.state.items = items;
    this.scanned = true;
    this.state.status = "ready";
    this.state.error = "";
    this.publish();
  }
  private async walk(source: string, signal: AbortSignal) {
    const image = await canonicalPath(path.join(source, "image"));
    const verify = async (p: string) => {
      signal.throwIfAborted();
      const resolved = await canonicalPath(p);
      if (!withinPath(resolved, image))
        fail("表情包路径超出图片目录，请检查目录中的链接");
      const st = await fs.stat(p);
      if (!st.isDirectory()) fail("表情包路径需要为真实目录，请处理后刷新");
    };
    await verify(image);
    const items: VcpEmoticonEntry[] = [];
    const categories: string[] = [];
    let count = 0;
    const check = () => {
      signal.throwIfAborted();
      if (++count > MAX_ENTRIES) fail("表情包目录条目过多，请整理后刷新");
    };
    const dir = await fs.opendir(image);
    for await (const item of dir) {
      check();
      if (!item.name.endsWith("表情包")) continue;
      if (!segment(item.name))
        fail("表情包分类名称无法安全解析，请重命名后刷新");
      const candidate = await containedApplicationPath(image, item.name);
      if ((await fs.stat(candidate)).isDirectory()) categories.push(item.name);
    }
    categories.sort();
    for (const category of categories) {
      const folder = await containedApplicationPath(image, category);
      await verify(folder);
      for await (const file of await fs.opendir(folder)) {
        check();
        if (!/\.(jpg|jpeg|png|webp|bmp|gif|avif)$/i.test(file.name)) continue;
        const candidate = await containedApplicationPath(
          image,
          category + "/" + file.name
        );
        if (!(await fs.stat(candidate)).isFile()) continue;
        if (!segment(file.name))
          fail("表情包文件名称无法安全解析，请重命名后刷新");
        items.push({
          category,
          filename: file.name,
          searchKey: file.name.replace(/\.[^.]+$/, "").toLowerCase(),
        });
        if (items.length > MAX_ITEMS) fail("表情包图片过多，请整理后刷新");
      }
      await verify(folder);
    }
    await verify(image);
    return items.sort((a, b) =>
      a.category < b.category
        ? -1
        : a.category > b.category
          ? 1
          : a.filename < b.filename
            ? -1
            : a.filename > b.filename
              ? 1
              : 0
    );
  }
  private async persist(
    items: VcpEmoticonEntry[],
    source: string,
    signal: AbortSignal
  ) {
    if (this.compromised) fail("表情包索引写锁失效，请重新启动应用");
    const filename = applicationPath(this.root, FILE);
    if ((await read(filename)) !== this.raw)
      fail("表情包索引已有外部修改，请保留文件并重新启动应用");
    const document = {
      ...this.document,
      items,
      [META]: { version: 1, source },
    };
    const content = JSON.stringify(document);
    if (Buffer.byteLength(content) > LIMIT)
      fail("表情包索引超过大小限制，请整理后刷新");
    if (this.raw !== null && this.document[META] === undefined) {
      await writeAtomic(
        applicationPath(
          this.root,
          `vcp-connector/emoticon_library.before-backend-${hash(this.raw)}.json`
        ),
        this.raw,
        0o600
      );
    }
    signal.throwIfAborted();
    if (this.compromised) fail("表情包索引写锁失效，请重新启动应用");
    await writeAtomic(filename, content, 0o600);
    // Advance disk CAS even if cancellation arrived during the atomic write.
    this.raw = content;
    this.document = document;
  }
  async shutdown() {
    this.closing = true;
    this.scan?.abort();
    try {
      await this.running;
    } finally {
      await this.release?.();
      this.release = undefined;
    }
  }
}
