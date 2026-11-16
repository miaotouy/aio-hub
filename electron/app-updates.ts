// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import type { AppUpdater, UpdateCheckResult } from "electron-updater";
import type { DownloadEvent } from "../src/platform/native/updater";
export interface UpdateResource {
  id: string;
  currentVersion: string;
  version: string;
  date?: string;
  body?: string;
  rawJson: Record<string, unknown>;
}
interface Entry {
  owner: number;
  result: UpdateCheckResult;
  value: UpdateResource;
  downloaded: boolean;
}
interface Host {
  available(): Promise<boolean>;
  create(): AppUpdater;
  version: string;
  emit(owner: number, event: string, payload: DownloadEvent): unknown;
  report(error: Error): void;
}
/** One updater per application, with window-owned handles and explicit installation. */
export class AppUpdates {
  private updater?: AppUpdater;
  private entries = new Map<string, Entry>();
  private checking?: { owner: number; detached: boolean };
  private downloading?: Entry;
  private pendingInstall?: () => void;
  private closing = false;
  constructor(private host: Host) {}
  private native() {
    if (!this.updater) {
      const updater = this.host.create();
      updater.autoDownload = false;
      updater.autoInstallOnAppQuit = false;
      updater.disableWebInstaller = true;
      updater.on("error", (error) => this.host.report(error));
      this.updater = updater;
    }
    return this.updater;
  }
  private entry(owner: number, id: unknown) {
    const entry = typeof id === "string" ? this.entries.get(id) : undefined;
    if (!entry || entry.owner !== owner)
      throw new Error("更新已失效，请重新检查更新");
    return entry;
  }
  async check(
    owner: number,
    args: Record<string, unknown>
  ): Promise<UpdateResource | null> {
    if (this.closing) throw new Error("应用正在退出");
    if (this.checking || this.downloading || this.pendingInstall)
      throw new Error("更新操作正在进行，请稍后重试");
    if (args.channel !== "stable" && args.channel !== "prerelease")
      throw new Error("更新渠道无效");
    const timeout = args.timeout ?? 15000;
    if (
      typeof timeout !== "number" ||
      !Number.isFinite(timeout) ||
      timeout <= 0
    )
      throw new Error("更新检查超时设置无效");
    const check = { owner, detached: false };
    this.checking = check;
    this.entries.clear();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pending: Promise<UpdateCheckResult | null> | undefined;
    try {
      if (!(await this.host.available()))
        throw Object.assign(new Error("当前安装方式请从发布页下载更新"), {
          code: "UPDATER_MANUAL_DOWNLOAD",
        });
      if (check.detached || this.closing)
        throw new Error("更新页面已关闭，请重新检查更新");
      const updater = this.native();
      updater.channel = null;
      updater.allowPrerelease = args.channel === "prerelease";
      updater.allowDowngrade = false;
      pending = updater.checkForUpdates();
      const result = await Promise.race([
        pending,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("检查更新超时，请稍后重试")),
            timeout
          );
        }),
      ]);
      if (check.detached || this.closing)
        throw new Error("更新页面已关闭，请重新检查更新");
      if (!result?.isUpdateAvailable) return null;
      const info = result.updateInfo;
      const body =
        typeof info.releaseNotes === "string"
          ? info.releaseNotes
          : info.releaseNotes?.map((note) => note.note).join("\n\n");
      const value: UpdateResource = {
        id: randomUUID(),
        currentVersion: this.host.version,
        version: info.version,
        date: info.releaseDate,
        body,
        rawJson: JSON.parse(JSON.stringify(info)),
      };
      this.entries.set(value.id, { owner, value, result, downloaded: false });
      return value;
    } finally {
      if (timer) clearTimeout(timer);
      const release = () => {
        if (this.checking === check) this.checking = undefined;
      };
      // A caller timeout cannot cancel the provider's metadata request; keep it reserved until it settles.
      if (pending) void pending.then(release, release);
      else release();
    }
  }
  async download(owner: number, args: Record<string, unknown>) {
    const entry = this.entry(owner, args.id);
    if (
      this.closing ||
      this.checking ||
      this.downloading ||
      this.pendingInstall
    )
      throw new Error("更新操作正在进行，请稍后重试");
    if (entry.downloaded) return;
    if (typeof args.event !== "string" || !args.event.startsWith("updater:"))
      throw new Error("更新进度订阅无效");
    const event = args.event;
    const updater = this.native();
    let sent = 0,
      started = false;
    const publish = (payload: DownloadEvent) => {
      if (this.entries.get(entry.value.id) === entry && !this.closing)
        this.host.emit(owner, event, payload);
    };
    const progress = (info: { total: number; transferred: number }) => {
      if (!started) {
        publish({ event: "Started", data: { contentLength: info.total } });
        started = true;
      }
      const bytes = Math.max(0, info.transferred - sent);
      sent = Math.max(sent, info.transferred);
      if (bytes) publish({ event: "Progress", data: { chunkLength: bytes } });
    };
    this.downloading = entry;
    updater.on("download-progress", progress);
    try {
      // electron-updater verifies package hashes and the configured platform signature.
      await updater.downloadUpdate(entry.result.cancellationToken);
      if (this.entries.get(entry.value.id) !== entry || this.closing)
        throw new Error("更新下载已取消");
      if (!started) publish({ event: "Started", data: {} });
      entry.downloaded = true;
      publish({ event: "Finished" });
    } catch (error) {
      this.entries.delete(entry.value.id);
      throw error;
    } finally {
      updater.removeListener("download-progress", progress);
      this.downloading = undefined;
    }
  }
  install(owner: number, id: unknown) {
    const entry = this.entry(owner, id);
    if (!entry.downloaded) throw new Error("请先下载更新");
    const updater = this.native();
    // The host drains persistence and workers before handing exit to the installer.
    this.pendingInstall = () => updater.quitAndInstall(false, true);
  }
  get hasPendingInstall() {
    return !!this.pendingInstall;
  }
  takeInstallation() {
    const install = this.pendingInstall;
    this.pendingInstall = undefined;
    return install;
  }
  close(owner: number, id: unknown) {
    if (typeof id !== "string") return;
    const entry = this.entries.get(id);
    if (entry?.owner !== owner) return;
    entry.result.cancellationToken?.cancel();
    this.entries.delete(id);
  }
  disposeOwner(owner: number) {
    if (this.checking?.owner === owner) this.checking.detached = true;
    for (const [id, entry] of this.entries)
      if (entry.owner === owner) this.close(owner, id);
  }
  shutdown() {
    this.closing = true;
    if (this.checking) this.checking.detached = true;
    for (const entry of this.entries.values())
      entry.result.cancellationToken?.cancel();
    this.entries.clear();
  }
}
