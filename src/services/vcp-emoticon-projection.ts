// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { shallowRef, ref } from "vue";
import type {
  VcpEmoticonEntry,
  VcpEmoticonSnapshot,
} from "@/shared/vcp/emoticons";
import type { VcpSettingsSnapshot } from "@/shared/vcp/settings";
export interface VcpEmoticonView {
  baseUrl: string;
  imageKey: string;
  items: VcpEmoticonEntry[];
}
export interface VcpEmoticonProjectionPorts {
  read(): Promise<VcpEmoticonSnapshot>;
  settings(): Promise<VcpSettingsSnapshot<"connection">>;
  refresh(): Promise<VcpEmoticonSnapshot>;
  listen(event: string, changed: () => void): Promise<() => void>;
}
export function vcpHttpBase(wsUrl: string): string {
  try {
    const url = new URL(wsUrl);
    if (
      !["ws:", "wss:", "http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password
    )
      return "";
    url.protocol = ["wss:", "https:"].includes(url.protocol)
      ? "https:"
      : "http:";
    url.pathname = url.pathname.replace(
      /\/(?:vcpinfo|VCPlog|vcp-distributed-server)(?:\/VCP_Key=.*)?\/?$/i,
      ""
    );
    url.search = "";
    url.hash = "";
    return url.toString().replace(/\/+$/, "");
  } catch {
    return "";
  }
}
/** Pair the credential-free index with a dedicated settings reply of exactly the same revision. */
export function createVcpEmoticonProjection(ports: VcpEmoticonProjectionPorts) {
  const view = shallowRef<VcpEmoticonView>({
    baseUrl: "",
    imageKey: "",
    items: [],
  });
  const snapshot = shallowRef<VcpEmoticonSnapshot | null>(null),
    error = ref("");
  let stopped = false,
    epoch = 0,
    wanted = false,
    reading: Promise<void> | undefined,
    started: Promise<void> | undefined;
  const unlisten: Array<() => void> = [];
  function reload(): Promise<void> {
    if (stopped) return Promise.resolve();
    wanted = true;
    if (reading) return reading;
    reading = (async () => {
      while (wanted && !stopped) {
        wanted = false;
        const version = epoch;
        try {
          let paired = false;
          for (
            let attempt = 0;
            attempt < 3 && !stopped && version === epoch;
            attempt++
          ) {
            const [index, saved] = await Promise.all([
              ports.read(),
              ports.settings(),
            ]);
            if (stopped || version !== epoch) break;
            if (index.configRevision !== saved.revision) continue;
            snapshot.value = index;
            view.value = {
              baseUrl: vcpHttpBase(saved.config.wsUrl),
              imageKey: saved.config.vcpImageKey || saved.config.vcpKey,
              items: index.items,
            };
            error.value = index.error;
            paired = true;
            break;
          }
          if (!paired && !stopped && version === epoch)
            error.value = "表情包配置正在同步，请稍后刷新索引";
        } catch {
          if (!stopped && version === epoch)
            error.value = "表情包索引加载失败，请刷新重试";
        }
      }
    })()
      .catch(() => {
        if (!stopped) error.value = "表情包索引加载失败，请刷新重试";
      })
      .finally(() => {
        reading = undefined;
        if (wanted && !stopped) return reload();
      });
    return reading;
  }
  function invalidate(clear: boolean) {
    epoch++;
    // Drop obsolete credentials immediately, before the asynchronous settings pair arrives.
    if (clear) view.value = { baseUrl: "", imageKey: "", items: [] };
    void reload();
  }
  function start() {
    return (started ??= (async () => {
      try {
        for (const event of [
          "vcp-settings://changed",
          "vcp-emoticons://changed",
        ]) {
          const stop = await ports.listen(event, () =>
            invalidate(event === "vcp-settings://changed")
          );
          if (stopped) stop();
          else unlisten.push(stop);
        }
        await reload();
      } catch {
        if (!stopped) error.value = "表情包索引订阅失败，请重新打开窗口";
      }
    })());
  }
  async function refresh() {
    try {
      await ports.refresh();
      await reload();
    } catch {
      if (!stopped) error.value = "表情包索引刷新失败，请稍后重试";
    }
  }
  function stop() {
    stopped = true;
    epoch++;
    unlisten.splice(0).forEach((fn) => fn());
    view.value = { baseUrl: "", imageKey: "", items: [] };
  }
  return { view, snapshot, error, start, reload, refresh, stop };
}
