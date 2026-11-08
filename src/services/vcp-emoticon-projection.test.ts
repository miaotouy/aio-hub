// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { computed, nextTick, watch } from "vue";
import { expect, it, vi } from "vitest";
import {
  createVcpEmoticonProjection,
  type VcpEmoticonProjectionPorts,
  vcpHttpBase,
} from "./vcp-emoticon-projection";
import { resolveVcpEmoticons } from "@/tools/vcp-connector/utils/emoticonFixer";
import {
  defaultVcpConfig,
  type VcpSettingsSnapshot,
} from "@/shared/vcp/settings";
import type { VcpEmoticonSnapshot } from "@/shared/vcp/emoticons";
function fixture() {
  let saved: VcpSettingsSnapshot<"connection"> = {
    revision: "one",
    config: {
      ...defaultVcpConfig(),
      wsUrl: "wss://assets.test/vcp",
      vcpImageKey: "image/key ?#",
    },
  };
  let index: VcpEmoticonSnapshot = {
    generation: "first",
    revision: 1,
    configRevision: "one",
    status: "ready",
    error: "",
    items: [{ category: "猫猫表情包", filename: "盯.png", searchKey: "盯" }],
  };
  const callbacks = new Map<string, () => void>(),
    released = vi.fn();
  const ports: VcpEmoticonProjectionPorts = {
    settings: async () => structuredClone(saved),
    read: async () => structuredClone(index),
    refresh: async () => structuredClone(index),
    listen: async (event, changed) => {
      callbacks.set(event, changed);
      return released;
    },
  };
  return {
    ports,
    callbacks,
    released,
    set: (revision: string) => {
      saved = {
        ...saved,
        revision,
        config: { ...saved.config, vcpImageKey: "rotated" },
      };
      index = {
        ...index,
        configRevision: revision,
        revision: index.revision + 1,
      };
    },
  };
}
// Protects late index loading / credential rotation for synchronous rich-text consumers.
it("updates existing reactive asset consumers after loading and settings invalidation", async () => {
  const f = fixture(),
    p = createVcpEmoticonProjection(f.ports);
  const original = "https://assets.test/vcp/images/猫猫表情包/盯.png";
  const resolved = computed(() => resolveVcpEmoticons(original, p.view.value));
  const changes: string[] = [];
  const stop = watch(resolved, (value) => changes.push(value), {
    immediate: true,
  });
  expect(resolved.value).toBe(original);
  await p.start();
  await nextTick();
  expect(decodeURIComponent(resolved.value)).toContain(
    "pw=image/key ?#/images/"
  );
  f.set("two");
  f.callbacks.get("vcp-settings://changed")!();
  expect(p.view.value.imageKey).toBe("");
  await p.reload();
  await nextTick();
  expect(resolved.value).toContain("/pw=rotated/images/");
  expect(changes.length).toBeGreaterThan(1);
  stop();
  p.stop();
  expect(f.released).toHaveBeenCalledTimes(2);
});
it("discards obsolete replies and continues a queued invalidation even when the old read rejects", async () => {
  const f = fixture();
  let reject!: (reason: Error) => void;
  f.ports.read = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise((_, r) => {
          reject = r;
        })
    )
    .mockImplementation(async () => ({
      generation: "second",
      revision: 2,
      configRevision: "two",
      status: "ready",
      error: "",
      items: [],
    }));
  const p = createVcpEmoticonProjection(f.ports);
  const starting = p.start();
  await vi.waitFor(() => expect(reject).toBeTypeOf("function"));
  f.set("two");
  f.callbacks.get("vcp-settings://changed")!();
  reject(new Error("old worker retired"));
  await starting;
  expect(p.view.value.imageKey).toBe("rotated");
  expect(p.error.value).toBe("");
  p.stop();
});
it("keeps unpaired index/config replies out of rendering and releases late subscriptions on disposal", async () => {
  const f = fixture();
  f.set("two");
  f.ports.read = async () => ({
    generation: "old",
    revision: 1,
    configRevision: "one",
    status: "ready",
    error: "",
    items: [],
  });
  const p = createVcpEmoticonProjection(f.ports);
  await p.start();
  expect(p.view.value.imageKey).toBe("");
  expect(p.error.value).toBeTruthy();
  p.stop();
  let resolve!: (value: () => void) => void;
  const release = vi.fn();
  const late = createVcpEmoticonProjection({
    ...f.ports,
    listen: () =>
      new Promise((r) => {
        resolve = r;
      }),
  });
  const started = late.start();
  late.stop();
  resolve(release);
  // Both listeners may complete after disposal; each must be released.
  await Promise.resolve();
  resolve(release);
  await started;
  expect(release).toHaveBeenCalledTimes(2);
  expect(late.view.value.imageKey).toBe("");
});
it("binds secrets to exact origin and base-path boundaries while preserving fuzzy/fallback URL repair", () => {
  const view = {
    baseUrl: "https://assets.test/vcp",
    imageKey: "secret/key?",
    items: [{ category: "猫猫表情包", filename: "盯.png", searchKey: "盯" }],
  };
  const repaired = resolveVcpEmoticons(
    "https://assets.test/vcp/pw=old/images/猫猫表情包/盯着.png?size=2#image",
    view
  );
  expect(repaired).toContain("/vcp/pw=secret%2Fkey%3F/images/");
  expect(decodeURIComponent(repaired)).toContain(
    "猫猫表情包/盯.png?size=2#image"
  );
  const fallback = resolveVcpEmoticons(
    "https://assets.test/vcp/images/新表情包/new.gif",
    { ...view, items: [] }
  );
  expect(fallback).toContain("/pw=secret%2Fkey%3F/images/");
  for (const url of [
    "https://assets.test.evil/vcp/images/猫猫表情包/盯.png",
    "https://assets.test:444/vcp/images/猫猫表情包/盯.png",
    "https://assets.test/vcp-other/images/猫猫表情包/盯.png",
    "https://assets.test@evil.test/vcp/images/猫猫表情包/盯.png",
    "https://assets.test/vcp/images/猫猫表情包/a%2Fb.png",
    "https://assets.test/vcp/images/猫猫表情包/%GG.png",
  ])
    expect(resolveVcpEmoticons(url, view)).toBe(url);
  expect(
    resolveVcpEmoticons(
      `![ok](https://assets.test/vcp/images/猫猫表情包/盯.png)`,
      view
    )
  ).toContain("pw=secret%2Fkey%3F");
  expect(vcpHttpBase("wss://assets.test/vcp/?x=1#hash")).toBe(view.baseUrl);
  expect(vcpHttpBase("wss://assets.test/vcp/vcpinfo/VCP_Key=old")).toBe(
    view.baseUrl
  );
  expect(vcpHttpBase("wss://name:secret@assets.test")).toBe("");
});
