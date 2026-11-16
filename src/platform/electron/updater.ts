// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { ElectronChannel } from "./channel";
import { request } from "./client";
import { listen } from "./events";
import type {
  CheckOptions,
  DownloadEvent,
  DownloadOptions,
  Update,
} from "../native/updater";
interface Metadata {
  id: string;
  currentVersion: string;
  version: string;
  date?: string;
  body?: string;
  rawJson: Record<string, unknown>;
}
class ElectronUpdate {
  readonly available = true;
  constructor(private metadata: Metadata) {}
  get rid() {
    return 0;
  }
  get currentVersion() {
    return this.metadata.currentVersion;
  }
  get version() {
    return this.metadata.version;
  }
  get date() {
    return this.metadata.date;
  }
  get body() {
    return this.metadata.body;
  }
  get rawJson() {
    return this.metadata.rawJson;
  }
  async download(
    onEvent?: (event: DownloadEvent) => void,
    options?: DownloadOptions
  ) {
    if (options && Object.keys(options).length)
      throw new Error("Electron 更新下载使用系统网络与发布配置");
    const event = "updater:" + crypto.randomUUID();
    const stop = await listen<DownloadEvent>(event, (message) =>
      onEvent?.(message.payload)
    );
    try {
      await request("command", {
        command: "download_app_update",
        args: { id: this.metadata.id, event },
        __eventDrain: new ElectronChannel(),
      });
    } finally {
      stop();
    }
  }
  install() {
    return request<void>("updater.install", { id: this.metadata.id });
  }
  async downloadAndInstall(
    onEvent?: (event: DownloadEvent) => void,
    options?: DownloadOptions
  ) {
    await this.download(onEvent, options);
    await this.install();
  }
  close() {
    return request<void>("updater.close", { id: this.metadata.id });
  }
}
export async function checkElectronUpdate(
  channel: "stable" | "prerelease",
  options: CheckOptions = {}
): Promise<Update | null> {
  if (
    options.headers ||
    options.proxy ||
    options.target ||
    options.allowDowngrades
  )
    throw new Error("Electron 更新检查使用系统网络与发布配置");
  const result = await request<Metadata | null>("updater.check", {
    channel,
    timeout: options.timeout,
  });
  return result ? (new ElectronUpdate(result) as unknown as Update) : null;
}

export interface ElectronUpdateTarget {
  platform: string;
  arch: string;
  kind: "nsis" | "portable" | "dmg" | "appimage" | "deb";
}
export const getElectronUpdateTarget = () =>
  request<ElectronUpdateTarget>("updater.target");
