// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PluginPackageStore } from "./package-store";
import { PluginManagement } from "./management";
let root: string;
const signal = () => new AbortController().signal;
const manifest = (id: string, version: string) => ({
  id,
  version,
  name: id,
  description: "Fixture",
  author: "AIO",
  type: "javascript",
  host: { appVersion: "*", apiVersion: 3 },
  main: "index.js",
  settingsSchema: {
    version: "1",
    properties: {
      label: {
        id: "label",
        label: "Label",
        component: "ElInput",
        modelPath: "label",
        defaultValue: version,
      },
    },
  },
});
async function seed(relative: string, version: string, id = "fixture") {
  const directory = path.join(root, relative);
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(
    path.join(directory, "manifest.json"),
    JSON.stringify(manifest(id, version))
  );
  return directory;
}
async function version(relative = "plugins/fixture") {
  return JSON.parse(
    await fs.readFile(path.join(root, relative, "manifest.json"), "utf8")
  ).version;
}
async function interrupted(boundary: string) {
  const child = spawn(
    "bun",
    [
      fileURLToPath(new URL("./fixtures/package-crash.ts", import.meta.url)),
      root,
      boundary,
    ],
    {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    }
  );
  let stderr = "";
  child.stderr.on("data", (data) => {
    stderr += data;
  });
  const closed = new Promise<void>((resolve) =>
    child.once("close", () => resolve())
  );
  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(Error("Crash boundary timed out: " + stderr)),
        7000
      );
      child.once("error", (error) => {
        clearTimeout(timeout);
        reject(error);
      });
      child.once("close", () => {
        clearTimeout(timeout);
        reject(Error("Crash fixture exited: " + stderr));
      });
      let output = "";
      child.stdout.on("data", (data) => {
        output += data;
        if (output.includes("boundary\n")) {
          clearTimeout(timeout);
          resolve();
        }
      });
    });
  } finally {
    child.kill("SIGKILL");
    await closed;
  }
}
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aiohub-package-recovery-"));
});
afterEach(async () => {
  vi.restoreAllMocks();
  // root is the absolute mkdtemp workspace created above, with no user-owned files.
  await fs.rm(root, {
    recursive: true,
    force: true,
    maxRetries: 6,
    retryDelay: 100,
  });
});
it.each([
  ["backup", "1"],
  ["published", "2"],
  ["rollback", "1"],
])(
  "recovers after a process kill at %s and exposes version %s",
  async (boundary, expected) => {
    await seed("plugins/fixture", "1");
    await interrupted(boundary);
    const management = new PluginManagement(root);
    try {
      expect((await management.readCatalog()).entries[0].manifest.version).toBe(
        expected
      );
      expect(management.packageStore.failures()).toEqual([]);
      expect(await version()).toBe(expected);
      expect(
        await fs.readdir(
          path.join(root, "backend/plugins/package-transactions")
        )
      ).toEqual([]);
    } finally {
      await management.shutdown();
    }
  }
);
it("resumes interrupted removal against its holding directory and preserves a new installation", async () => {
  await seed("plugins/fixture", "1");
  await interrupted("removal");
  await seed("plugins/fixture", "new-install");
  const recycle = vi.fn(async (request) => {
    expect(path.dirname(request.path)).toBe(
      path.join(root, "backend/plugins/package-removals")
    );
    expect(
      JSON.parse(
        await fs.readFile(path.join(request.path, "manifest.json"), "utf8")
      ).version
    ).toBe("1");
    await fs.rename(request.path, path.join(root, "recycled"));
  });
  const management = new PluginManagement(root, undefined, undefined, recycle);
  try {
    expect((await management.readCatalog()).entries[0].manifest.version).toBe(
      "new-install"
    );
    expect(recycle).toHaveBeenCalledOnce();
    expect(await version()).toBe("new-install");
    expect(management.packageStore.failures()).toEqual([]);
  } finally {
    await management.shutdown();
  }
});
it("holds catalog and settings reads until a replacement publishes one complete version", async () => {
  await seed("plugins/fixture", "1");
  const management = new PluginManagement(root);
  await management.packageStore.initialize();
  const stage = await seed(".plugin-install/package-next", "2");
  let reached!: () => void, release!: () => void;
  const entered = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const resume = new Promise<void>((resolve) => {
    release = resolve;
  });
  const rename = fs.rename.bind(fs);
  vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
    await rename(from, to);
    if (String(from) === path.join(root, "plugins/fixture")) {
      reached();
      await resume;
    }
  });
  const install = management.packageStore.install("fixture", stage, signal());
  try {
    await entered;
    let finished = 0;
    const catalog = management.readCatalog().finally(() => finished++);
    const settings = management
      .readSettings("fixture")
      .finally(() => finished++);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(finished).toBe(0);
    release();
    await install;
    expect((await catalog).entries[0].manifest.version).toBe("2");
    expect((await settings).values.label).toBe("2");
  } finally {
    release();
    await install.catch(() => {});
    await management.shutdown();
  }
});
it("preserves conflicting recovery files, isolates the affected plugin and retries after repair", async () => {
  await seed("plugins/fixture", "1");
  await seed("plugins/healthy", "ok", "healthy");
  await interrupted("backup");
  await seed("plugins/fixture", "foreign");
  const management = new PluginManagement(root);
  try {
    const snapshot = await management.readCatalog();
    expect(snapshot.entries.map((e) => e.id)).toEqual(["healthy"]);
    expect(snapshot.failures).toEqual([
      expect.objectContaining({ id: "fixture" }),
    ]);
    expect(await version()).toBe("foreign");
    const stage = await seed(".plugin-install/package-other", "3");
    await expect(
      management.packageStore.install("fixture", stage, signal())
    ).rejects.toMatchObject({ code: "PLUGIN_PACKAGE_RECOVERY_REQUIRED" });
    await fs.rename(
      path.join(root, "plugins/fixture"),
      path.join(root, "foreign-retained")
    );
    await management.packageStore.retryRecovery();
    expect((await management.readCatalog()).entries.map((e) => e.id)).toEqual([
      "fixture",
      "healthy",
    ]);
    expect(await version()).toBe("1");
    expect(await version("foreign-retained")).toBe("foreign");
  } finally {
    await management.shutdown();
  }
});
it("restores a package after a rejected recycle and treats a lost reply after recycling as committed", async () => {
  await seed("plugins/fixture", "1");
  const recycle = vi.fn(async () => {
    throw Error("Host recycle failed");
  });
  const store = new PluginPackageStore(root, recycle);
  await expect(store.remove("fixture", signal())).rejects.toThrow(
    "Host recycle failed"
  );
  expect(await version()).toBe("1");
  expect(store.failures()).toEqual([]);
  store.setRecyclePort(async (request) => {
    await fs.rename(request.path, path.join(root, "recycled"));
    throw Error("Host reply lost");
  });
  await store.remove("fixture", signal());
  expect(await version("recycled")).toBe("1");
  await expect(
    fs.stat(path.join(root, "plugins/fixture"))
  ).rejects.toMatchObject({ code: "ENOENT" });
  await store.close();
});
it("retains the two newest owned backups and leaves legacy backups intact", async () => {
  await seed("backend/plugins/package-backups/legacy", "legacy");
  const store = new PluginPackageStore(root);
  await store.initialize();
  for (let i = 1; i <= 5; i++) {
    const stage = await seed(`.plugin-install/package-${i}`, String(i));
    await store.install("fixture", stage, signal());
  }
  const backups = (
    await fs.readdir(path.join(root, "backend/plugins/package-backups"))
  ).filter((name) => name !== "legacy" && !name.endsWith(".json"));
  expect(
    (
      await Promise.all(
        backups.map((name) =>
          version("backend/plugins/package-backups/" + name)
        )
      )
    ).sort()
  ).toEqual(["3", "4"]);
  expect(await version("backend/plugins/package-backups/legacy")).toBe(
    "legacy"
  );
  expect(await version()).toBe("5");
  await store.close();
});
it("keeps malformed or conflicting journals observable and prevents their cleanup from masking a recovery failure", async () => {
  await seed("plugins/fixture", "1");
  await interrupted("backup");
  const directory = path.join(root, "backend/plugins/package-transactions");
  const filename = path.join(directory, (await fs.readdir(directory))[0]);
  const original = JSON.parse(await fs.readFile(filename, "utf8"));
  const id = crypto.randomUUID();
  await fs.writeFile(
    path.join(directory, id + ".json"),
    JSON.stringify({ ...original, id })
  );
  const store = new PluginPackageStore(root);
  await store.initialize();
  expect(store.failures()).toEqual([
    expect.objectContaining({ id: "fixture" }),
  ]);
  expect(await fs.readdir(directory)).toHaveLength(2);
  await fs.rm(path.join(directory, id + ".json"));
  await fs.writeFile(path.join(directory, "malformed.json"), "broken");
  await store.retryRecovery();
  expect(store.failures()).toContainEqual(
    expect.objectContaining({ id: "plugin-package-recovery" })
  );
  await fs.rm(path.join(directory, "malformed.json"));
  await store.retryRecovery();
  expect(await version()).toBe("1");
  expect(store.failures()).toEqual([]);
  await store.close();
});
it("cleans abandoned preparation workspaces while preserving redirected and unrecognized directories", async () => {
  await seed(".plugin-install/package-orphan", "orphan");
  await seed(".plugin-install/manual-files", "manual");
  const protectedDirectory = await seed("protected", "protected");
  const redirected = path.join(root, ".plugin-install/package-redirected");
  await fs.symlink(
    protectedDirectory,
    redirected,
    process.platform === "win32" ? "junction" : "dir"
  );
  const store = new PluginPackageStore(root);
  await store.initialize();
  expect(await version("protected")).toBe("protected");
  expect((await fs.lstat(redirected)).isSymbolicLink()).toBe(true);
  expect(await version(".plugin-install/manual-files")).toBe("manual");
  await expect(
    fs.stat(path.join(root, ".plugin-install/package-orphan"))
  ).rejects.toMatchObject({ code: "ENOENT" });
  await store.close();
});
it.skipIf(process.platform !== "win32")(
  "finishes removal after a transient Windows package-directory sharing failure",
  async () => {
    const installed = await seed("plugins/fixture", "1");
    const rename = fs.rename.bind(fs);
    const recycle = vi.fn(async (request) => {
      await rename(request.path, path.join(root, "recycled"));
    });
    const store = new PluginPackageStore(root, recycle);
    await store.initialize();
    let busy = true;
    vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      if (String(from) === installed && busy) {
        busy = false;
        throw Object.assign(Error("fixture sharing violation"), {
          code: "EPERM",
        });
      }
      await rename(from, to);
    });
    try {
      await store.remove("fixture", signal());
      expect(await version("recycled")).toBe("1");
      expect(recycle).toHaveBeenCalledOnce();
      await expect(fs.stat(installed)).rejects.toMatchObject({
        code: "ENOENT",
      });
      expect(store.failures()).toEqual([]);
    } finally {
      await store.close();
    }
  }
);
it.skipIf(process.platform !== "win32").each(["source", "destination"])(
  "preserves a foreign %s introduced while a Windows package move waits for sharing access",
  async (changed) => {
    const installed = await seed("plugins/fixture", "1");
    const rename = fs.rename.bind(fs);
    const recycle = vi.fn();
    const store = new PluginPackageStore(root, recycle);
    await store.initialize();
    let injected = false;
    let foreign: string | undefined;
    vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      if (String(from) === installed && !injected) {
        injected = true;
        expect(path.dirname(String(to))).toBe(
          path.join(root, "backend/plugins/package-removals")
        );
        if (changed === "source") {
          await rename(installed, path.join(root, "detached-original"));
          foreign = "plugins/fixture";
        } else {
          foreign = path.relative(root, String(to));
        }
        await seed(foreign, "foreign");
        throw Object.assign(Error("fixture sharing violation"), {
          code: "EPERM",
        });
      }
      await rename(from, to);
    });
    try {
      await expect(store.remove("fixture", signal())).rejects.toMatchObject({
        code: "PLUGIN_PACKAGE_RECOVERY_REQUIRED",
      });
      expect(await version(foreign!)).toBe("foreign");
      expect(
        await version(
          changed === "source" ? "detached-original" : "plugins/fixture"
        )
      ).toBe("1");
      expect(recycle).not.toHaveBeenCalled();
    } finally {
      await store.close();
    }
  }
);
