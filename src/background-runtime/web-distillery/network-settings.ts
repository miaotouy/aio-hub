// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
export interface DistilleryNetwork {
  mode: "system" | "none" | "custom";
  customUrl?: string;
}
/** Only the network projection is returned; settings/credentials are never logged. */
export async function distilleryNetworkOptions(
  userData: string
): Promise<DistilleryNetwork> {
  const file = path.join(userData, "app-settings", "settings.json");
  let proxy: DistilleryNetwork | undefined;
  try {
    if ((await fs.stat(file)).size > 4 * 1024 ** 2) throw Error("size");
    proxy = JSON.parse(await fs.readFile(file, "utf8"))?.proxy;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return { mode: "system" };
    throw new Error("无法读取网络设置，请在设置中重新保存代理配置");
  }
  if (!proxy || proxy.mode === "system") return { mode: "system" };
  if (proxy.mode === "none") return { mode: "none" };
  if (
    proxy.mode === "custom" &&
    typeof proxy.customUrl === "string" &&
    !/[\r\n\0]/.test(proxy.customUrl)
  ) {
    try {
      const url = new URL(proxy.customUrl);
      if (
        [
          "http:",
          "https:",
          "socks5:",
          "socks5h:",
          "socks4:",
          "socks4a:",
        ].includes(url.protocol)
      )
        return { mode: "custom", customUrl: proxy.customUrl };
    } catch {}
  }
  throw new Error("代理设置无效，请检查网络配置");
}
