// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import { lock } from "proper-lockfile";
import { applicationPath } from "../../background-runtime/host/application-files";
import { pluginError } from "./catalog";
/** Settings precede packages whenever both namespaces are held. */
export async function withPluginRepositoryLock<T>(
  root: string,
  namespace: "settings" | "packages",
  action: () => Promise<T>
): Promise<T> {
  const target = await applicationPath(
    root,
    "backend/plugins/" + namespace + "-owner.lock"
  );
  await fs.mkdir(path.dirname(target), { recursive: true });
  let compromised = false;
  const release = await lock(target, {
    realpath: false,
    lockfilePath: target,
    stale: 30000,
    update: 5000,
    retries: { retries: 100, factor: 1, minTimeout: 25, maxTimeout: 25 },
    onCompromised: () => {
      compromised = true;
    },
  }).catch(() =>
    pluginError(
      "PLUGIN_REPOSITORY_BUSY",
      "插件文件正在由其他后台处理，请稍后重试"
    )
  );
  try {
    const result = await action();
    if (compromised)
      pluginError("PLUGIN_LOCK_LOST", "插件文件写锁已失效，请重新启动应用");
    return result;
  } finally {
    await release().catch((error) => {
      if (!compromised) throw error;
    });
  }
}
