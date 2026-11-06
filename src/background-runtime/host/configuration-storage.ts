// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import { lock } from "proper-lockfile";
import { applicationPath, writeAtomic } from "./application-files";
import type {
  LlmConfigurationFile,
  LlmConfigurationStorage,
} from "../../llm-apis/configuration/configurationStorage";

const queues = new Map<string, Promise<unknown>>();

/** Root comes from the desktop host; RPC callers never choose filesystem paths. */
export class NodeConfigurationStorage implements LlmConfigurationStorage {
  constructor(private root: string) {}
  transaction<T>(
    operation: (check: () => Promise<void>) => Promise<T>
  ): Promise<T> {
    const key =
      process.platform === "win32"
        ? path.resolve(this.root).toLowerCase()
        : path.resolve(this.root);
    const task = (queues.get(key) ?? Promise.resolve())
      .catch(() => {})
      .then(async () => {
        const dir = await applicationPath(this.root, "llm-service");
        await fs.mkdir(dir, { recursive: true });
        const lockfilePath = await applicationPath(
          this.root,
          "llm-service/profiles.electron-lock"
        );
        let compromised: Error | undefined;
        const release = await lock(dir, {
          realpath: false,
          lockfilePath,
          stale: 30000,
          update: 5000,
          retries: { retries: 200, factor: 1, minTimeout: 25, maxTimeout: 25 },
          onCompromised: (error) => {
            compromised = error;
          },
        });
        const check = async () => {
          if (compromised)
            throw Object.assign(new Error("渠道配置保存锁已失效，请重试"), {
              cause: compromised,
            });
          for (const name of [
            "profiles.json",
            "secrets.dat",
            "secrets.dat.bak",
            "profiles.electron-lock",
          ])
            await applicationPath(this.root, "llm-service/" + name);
        };
        try {
          await check();
          return await operation(check);
        } finally {
          await release().catch((error) => {
            if (!compromised) throw error;
          });
        }
      });
    queues.set(key, task);
    const settled = () => {
      if (queues.get(key) === task) queues.delete(key);
    };
    void task.then(settled, settled);
    return task;
  }
  async readOptional(name: LlmConfigurationFile): Promise<string | undefined> {
    const target = await applicationPath(this.root, "llm-service/" + name);
    try {
      return await fs.readFile(target, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
  }
  async writeAtomic(
    name: LlmConfigurationFile,
    content: string
  ): Promise<void> {
    await writeAtomic(
      await applicationPath(this.root, "llm-service/" + name),
      content
    );
  }
}
