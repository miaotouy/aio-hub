// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import type { PluginStorageAPI } from "../../services/plugin-types";
import {
  applicationPath,
  relativeApplicationPath,
  writeAtomic,
} from "./application-files";
/** Bulk plugin data stays local to the owned process, outside the control protocol. */
export class PluginStorage {
  private closing = false;
  private queue: Promise<unknown> = Promise.resolve();
  readonly api: PluginStorageAPI;
  constructor(
    private root: string,
    private id: string
  ) {
    this.api = {
      getDataDir: () => this.run(() => this.dataDirectory()),
      readText: (filename) =>
        this.run(async () =>
          new TextDecoder("utf-8", { fatal: true }).decode(
            await fs.readFile(await this.target(filename))
          )
        ),
      readBinary: (filename) =>
        this.run(
          async () =>
            new Uint8Array(await fs.readFile(await this.target(filename)))
        ),
      writeText: (filename, data) =>
        this.run(async () => {
          if (typeof data !== "string") throw new Error("插件文本写入参数无效");
          await this.write(filename, data);
        }),
      writeBinary: (filename, data) =>
        this.run(async () => {
          if (!(data instanceof Uint8Array) && !(data instanceof ArrayBuffer))
            throw new Error("插件二进制写入参数无效");
          await this.write(
            filename,
            data instanceof ArrayBuffer ? new Uint8Array(data) : data
          );
        }),
      exists: (filename) =>
        this.run(async () =>
          fs.stat(await this.target(filename)).then(
            () => true,
            (error) => {
              if (error.code === "ENOENT") return false;
              throw error;
            }
          )
        ),
      remove: (filename) =>
        this.run(async () => {
          const target = await this.target(filename);
          if (target === (await this.dataDirectory()))
            throw new Error("请指定插件数据目录中的文件或子目录");
          await fs.rm(target, { recursive: true, force: true });
        }),
      readDir: (filename) =>
        this.run(async () =>
          (
            await fs.readdir(await this.target(filename), {
              withFileTypes: true,
            })
          ).map((e) => ({ name: e.name, isDirectory: e.isDirectory() }))
        ),
    };
  }
  private run<T>(work: () => Promise<T>): Promise<T> {
    if (this.closing) return Promise.reject(new Error("插件存储正在退出"));
    const task = this.queue.catch(() => {}).then(work);
    this.queue = task;
    return task;
  }
  private async dataDirectory() {
    const target = await applicationPath(this.root, `plugins-data/${this.id}`);
    await fs.mkdir(target, { recursive: true });
    return target;
  }
  private async target(filename: string) {
    const directory = `plugins-data/${this.id}`;
    await this.dataDirectory();
    return applicationPath(
      this.root,
      filename === "" || filename === "."
        ? directory
        : directory + "/" + relativeApplicationPath(filename)
    );
  }
  private async write(filename: string, data: string | Uint8Array) {
    const target = await this.target(filename);
    if (target === (await this.dataDirectory()))
      throw new Error("请指定插件数据文件");
    await fs.mkdir(path.dirname(target), { recursive: true });
    await this.target(filename);
    await writeAtomic(target, data, 0o600);
  }
  async close() {
    this.closing = true;
    await this.queue.catch(() => {});
  }
}
