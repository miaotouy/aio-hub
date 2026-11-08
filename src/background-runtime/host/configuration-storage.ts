// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import { lock } from "proper-lockfile";
import { applicationPath, writeAtomic } from "./application-files";
import type {
  LlmConfigurationFile,
  ChannelFileStorage,
} from "../../llm-apis/configuration/configurationStorage";

const queues = new Map<string, Promise<unknown>>();

/** Root comes from the desktop host; RPC callers never choose filesystem paths. */
export class NodeChannelFileStorage<
  Name extends string,
> implements ChannelFileStorage<Name> {
  constructor(
    private root: string,
    private files: readonly Name[],
    private lockName: string
  ) {}
  private assertFile(name: Name) {
    if (!this.files.includes(name)) throw new Error("渠道文件访问未授权");
  }
  transaction<T>(
    operation: (check: () => Promise<void>) => Promise<T>
  ): Promise<T> {
    const root =
      process.platform === "win32"
        ? path.resolve(this.root).toLowerCase()
        : path.resolve(this.root);
    const key = root + "/" + this.lockName;
    const task = (queues.get(key) ?? Promise.resolve())
      .catch(() => {})
      .then(async () => {
        const dir = await applicationPath(this.root, "llm-service");
        await fs.mkdir(dir, { recursive: true });
        const lockfilePath = await applicationPath(
          this.root,
          "llm-service/" + this.lockName
        );
        let compromised: Error | undefined;
        // proper-lockfile keys in-process ownership by this target, even with a custom lockfilePath.
        const release = await lock(lockfilePath, {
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
          for (const name of [...this.files, this.lockName])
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
  async readOptional(name: Name): Promise<string | undefined> {
    this.assertFile(name);
    const target = await applicationPath(this.root, "llm-service/" + name);
    try {
      return await fs.readFile(target, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
  }
  async writeAtomic(name: Name, content: string): Promise<void> {
    this.assertFile(name);
    await writeAtomic(
      await applicationPath(this.root, "llm-service/" + name),
      content
    );
  }
}

export class NodeConfigurationStorage extends NodeChannelFileStorage<LlmConfigurationFile> {
  constructor(root: string) {
    super(
      root,
      ["profiles.json", "secrets.dat", "secrets.dat.bak"],
      "profiles.electron-lock"
    );
  }
}
export class NodeKeyStateStorage extends NodeChannelFileStorage<"key-states.json"> {
  constructor(root: string) {
    super(root, ["key-states.json"], "key-states.electron-lock");
  }
}
