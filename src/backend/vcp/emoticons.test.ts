// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { VcpEmoticonIndex } from "./emoticons";
import { VcpSettingsRepository } from "./settings";
import {
  defaultVcpConfig,
  type VcpSettingsSnapshot,
} from "../../shared/vcp/settings";
let root: string, source: string, saved: VcpSettingsSnapshot<"connection">;
let index: VcpEmoticonIndex;
const cache = () => path.join(root, "vcp-connector/emoticon_library.json");
async function image(
  dir: string,
  category = "猫猫表情包",
  filename = "盯.PNG"
) {
  const folder = path.join(dir, "image", category);
  await fs.mkdir(folder, { recursive: true });
  await fs.writeFile(path.join(folder, filename), "unused image bytes");
}
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-vcp-emoticons-"));
  source = path.join(root, "server");
  await fs.mkdir(path.dirname(cache()), { recursive: true });
  await image(source);
  saved = {
    config: {
      ...defaultVcpConfig(),
      vcpPath: source,
      wsUrl: "ws://localhost:6005",
      vcpImageKey: "secret-image-key",
    },
    revision: "one",
  };
  const settings = { read: async () => structuredClone(saved) } as Pick<
    VcpSettingsRepository,
    "read"
  >;
  index = new VcpEmoticonIndex(root, settings);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await index.shutdown();
  const relative = path.relative(os.tmpdir(), root);
  if (relative && !relative.startsWith("..") && !path.isAbsolute(relative))
    await fs.rm(root, { recursive: true, force: true });
});
// Protects migration bytes/unknown fields and key-free public index; stable across storage refactors.
it("migrates legacy URLs to a source-bound relative index and preserves the original private bytes", async () => {
  const original =
    "\uFEFF" +
    JSON.stringify({
      items: [
        {
          url: "http://localhost/pw=secret-image-key/images/old",
          category: "旧表情包",
          filename: "旧.png",
          searchKey: "旧",
        },
      ],
      future: { keep: true },
    });
  await fs.writeFile(cache(), original);
  await fs.writeFile(
    path.join(source, "image", "猫猫表情包", "ignored.txt"),
    "text"
  );
  await index.start();
  expect(index.snapshot()).toMatchObject({
    status: "ready",
    configRevision: "one",
    items: [{ category: "猫猫表情包", filename: "盯.PNG", searchKey: "盯" }],
  });
  expect(JSON.stringify(index.snapshot())).not.toContain("secret-image-key");
  const content = await fs.readFile(cache(), "utf8");
  expect(JSON.parse(content)).toMatchObject({
    future: { keep: true },
    items: index.snapshot().items,
  });
  expect(content).not.toContain("secret-image-key");
  const backup = (await fs.readdir(path.dirname(cache()))).find((v) =>
    v.startsWith("emoticon_library.before-backend-")
  )!;
  expect(
    await fs.readFile(path.join(path.dirname(cache()), backup), "utf8")
  ).toBe(original);
  if (process.platform !== "win32") {
    expect((await fs.stat(cache())).mode & 0o777).toBe(0o600);
    expect(
      (await fs.stat(path.join(path.dirname(cache()), backup))).mode & 0o777
    ).toBe(0o600);
  }
  // Key/endpoint changes rebind rendering, while an already successful source index remains usable.
  await fs.rename(path.join(source, "image"), path.join(source, "moved-image"));
  saved.config.vcpImageKey = "new-key";
  saved.revision = "two";
  await index.settingsChanged();
  expect(index.snapshot()).toMatchObject({
    status: "ready",
    configRevision: "two",
    items: [{ filename: "盯.PNG" }],
  });
});
it("keeps a successful index and disk cache on scan failure, then retries and rejects external overwrites", async () => {
  await index.start();
  const original = await fs.readFile(cache(), "utf8");
  await fs.rename(path.join(source, "image"), path.join(source, "moved-image"));
  await index.refresh();
  expect(index.snapshot()).toMatchObject({
    status: "error",
    items: [{ filename: "盯.PNG" }],
  });
  expect(await fs.readFile(cache(), "utf8")).toBe(original);
  await fs.rename(path.join(source, "moved-image"), path.join(source, "image"));
  await index.refresh();
  expect(index.snapshot().status).toBe("ready");
  await fs.writeFile(cache(), "external edit");
  await index.refresh();
  expect(index.snapshot().error).toContain("外部修改");
  expect(await fs.readFile(cache(), "utf8")).toBe("external edit");
});
it("preserves malformed cache bytes and excludes an unbound legacy index when its source is unavailable", async () => {
  await fs.writeFile(cache(), "{broken");
  await index.start();
  expect(index.snapshot().status).toBe("error");
  expect(await fs.readFile(cache(), "utf8")).toBe("{broken");
  await fs.writeFile(
    cache(),
    JSON.stringify({
      items: [
        {
          category: "旧表情包",
          filename: "旧.png",
          searchKey: "旧",
          url: "http://old/pw=old",
        },
      ],
    })
  );
  saved.config.vcpPath = path.join(root, "missing");
  saved.revision = "two";
  await index.settingsChanged();
  expect(index.snapshot()).toMatchObject({ status: "error", items: [] });
  expect(await fs.readFile(cache(), "utf8")).toContain("http://old/pw=old");
});
it("coalesces concurrent refreshes and retires an obsolete scan before publishing a newly saved source", async () => {
  let entered!: () => void, unblock!: () => void;
  const pending = new Promise<void>((resolve) => {
    unblock = resolve;
  });
  const reached = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const opendir = fs.opendir.bind(fs);
  let blocked = false;
  vi.spyOn(fs, "opendir").mockImplementation((async (
    ...args: Parameters<typeof fs.opendir>
  ) => {
    if (!blocked) {
      blocked = true;
      entered();
      await pending;
    }
    return opendir(...args);
  }) as typeof fs.opendir);
  const first = index.start();
  await reached;
  const shared = index.refresh();
  const second = path.join(root, "second-server");
  await image(second, "狗狗表情包", "汪.gif");
  saved.config.vcpPath = second;
  saved.revision = "two";
  const changed = index.settingsChanged();
  unblock();
  await Promise.all([first, shared, changed]);
  expect(index.snapshot()).toMatchObject({
    status: "ready",
    configRevision: "two",
    items: [{ category: "狗狗表情包", filename: "汪.gif" }],
  });
  expect(JSON.parse(await fs.readFile(cache(), "utf8")).items).toEqual(
    index.snapshot().items
  );
});
it("rejects redirected category traversal and a competing cache owner", async () => {
  await index.start();
  const second = new VcpEmoticonIndex(root, {
    read: async () => structuredClone(saved),
  } as Pick<VcpSettingsRepository, "read">);
  try {
    await second.start();
    expect(second.snapshot().error).toContain("其他实例");
    await expect(
      second.archiveScope(async () => {}, true)
    ).rejects.toMatchObject({ code: "VCP_EMOTICONS_FAILED" });
  } finally {
    await second.shutdown();
  }
  const outside = path.join(root, "outside");
  await fs.mkdir(outside);
  await fs.symlink(
    outside,
    path.join(source, "image", "重定向表情包"),
    process.platform === "win32" ? "junction" : "dir"
  );
  const prior = await fs.readFile(cache(), "utf8");
  await index.refresh();
  expect(index.snapshot().error).toContain("重定向");
  expect(await fs.readFile(cache(), "utf8")).toBe(prior);
});
it("freezes refresh writes for a held archive and reloads imported metadata before subsequent scanning", async () => {
  await index.start();
  const original = await fs.readFile(cache(), "utf8");
  let entered!: () => void, release!: () => void;
  const reached = new Promise<void>((done) => {
    entered = done;
  });
  const gate = new Promise<void>((done) => {
    release = done;
  });
  const capture = index.archiveScope(async () => {
    entered();
    await gate;
  }, false);
  await reached;
  await image(source, "狗狗表情包", "汪.gif");
  let refreshed = false;
  const refreshing = index.refresh().then(() => {
    refreshed = true;
  });
  try {
    await new Promise((done) => setImmediate(done));
    expect(refreshed).toBe(false);
    expect(await fs.readFile(cache(), "utf8")).toBe(original);
  } finally {
    release();
    await capture;
    await refreshing;
  }
  expect(index.snapshot().items).toHaveLength(2);
  const restored = { ...JSON.parse(original), future: { imported: true } };
  await index.archiveScope(async () => {
    await fs.writeFile(cache(), JSON.stringify(restored));
    await index.validateArchive(["vcp-connector/emoticon_library.json"]);
  }, true);
  await index.refresh();
  expect(index.snapshot().status).toBe("ready");
  expect(JSON.parse(await fs.readFile(cache(), "utf8")).future).toEqual({
    imported: true,
  });
});
it("waits for accepted scanning before archive entry and defers a concurrent config notification", async () => {
  let entered!: () => void, release!: () => void;
  const reached = new Promise<void>((done) => {
    entered = done;
  });
  const gate = new Promise<void>((done) => {
    release = done;
  });
  const opendir = fs.opendir.bind(fs);
  vi.spyOn(fs, "opendir").mockImplementationOnce((async (
    ...args: Parameters<typeof fs.opendir>
  ) => {
    entered();
    await gate;
    return opendir(...args);
  }) as typeof fs.opendir);
  const scanning = index.start();
  await reached;
  let captured = false;
  const capture = index.archiveScope(async () => {
    captured = true;
    expect(index.snapshot().status).toBe("ready");
  }, false);
  const changed = index.settingsChanged();
  try {
    await new Promise((done) => setImmediate(done));
    expect(captured).toBe(false);
  } finally {
    release();
    await Promise.all([scanning, capture, changed]);
  }
  expect(index.snapshot().status).toBe("ready");
});
