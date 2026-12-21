// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createPluginPackageTool } from "./packages";
import { PluginManagement } from "./management";
import { BackendPluginRuntime } from "./runtime";
import { BackendToolRegistry } from "../tools/registry";
import { BackendToolRuntime } from "../tools/runtime";
import { NodeToolRuntimeStorage } from "../tools/node-storage";
import {
  PLUGIN_PACKAGE_TOOL_ID,
  type PluginPackagePreflight,
} from "../../shared/runtime/plugins";
import type {
  ToolArguments,
  ToolTaskSnapshot,
} from "../../shared/runtime/tools";
import type { ToolLogger } from "../tools/types";
let root: string,
  registry: BackendToolRegistry,
  tools: BackendToolRuntime,
  management: PluginManagement,
  runtime: BackendPluginRuntime;
const logger: ToolLogger = { info() {}, debug() {}, warn() {}, error() {} };
const recycle = vi.fn();
const manifest = (version = "1", extra = {}) => ({
  id: "fixture",
  name: "Fixture",
  version,
  description: "Fixture",
  author: "AIO",
  type: "javascript",
  main: "index.js",
  host: { appVersion: "*", apiVersion: 3 },
  settingsSchema: {
    version: "1",
    properties: {
      label: {
        id: "label",
        label: "Label",
        component: "ElInput",
        modelPath: "label",
        defaultValue: "default",
      },
    },
  },
  ...extra,
});
async function archive(version = "1", extra = {}) {
  const zip = new JSZip();
  zip.file("manifest.json", JSON.stringify(manifest(version, extra)));
  zip.file(
    "index.js",
    "export default { version: " + JSON.stringify(version) + " }"
  );
  const filename = path.join(root, crypto.randomUUID() + ".zip");
  await fs.writeFile(
    filename,
    await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" })
  );
  return filename;
}
async function preflight(zipPath: string) {
  return (await tools.query(
    PLUGIN_PACKAGE_TOOL_ID,
    "preflight_plugin_package",
    { zipPath }
  )) as unknown as PluginPackagePreflight;
}
async function terminal(id: string): Promise<ToolTaskSnapshot> {
  const end = Date.now() + 7000;
  while (Date.now() < end) {
    const task = (await tools.read(id)).snapshot;
    if (["completed", "failed", "cancelled"].includes(task.status)) return task;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw Error("task did not settle");
}
async function submit(
  method: string,
  args: ToolArguments,
  operationId = crypto.randomUUID()
) {
  return tools.submit({
    toolId: PLUGIN_PACKAGE_TOOL_ID,
    method,
    args,
    operationId,
  });
}
const installArgs = (zipPath: string, receipt: PluginPackagePreflight) => ({
  id: receipt.manifest.id,
  zipPath,
  archiveRevision: receipt.archiveRevision,
  expectedRevision: receipt.expectedRevision,
});
async function install(zipPath: string, receipt?: PluginPackagePreflight) {
  const checked = receipt ?? (await preflight(zipPath));
  return terminal(
    (await submit("install_plugin_from_zip", installArgs(zipPath, checked))).id
  );
}
function expectCompleted(task: ToolTaskSnapshot) {
  expect(task, JSON.stringify(task)).toMatchObject({ status: "completed" });
}
async function seedResident(development = false) {
  const folder = path.join(
    root,
    development ? "dev/fixture" : "plugins/fixture"
  );
  await fs.mkdir(path.join(folder, "bin"), { recursive: true });
  const executable = "bin/" + path.basename(process.execPath);
  await fs.copyFile(process.execPath, path.join(folder, executable));
  await fs.writeFile(
    path.join(folder, "worker.cjs"),
    `require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const p=JSON.parse(line);if(p.method==='shutdown')process.exit(0);process.stdout.write(JSON.stringify({id:p.id,type:'result',data:{pid:process.pid}})+'\\n');});`
  );
  await fs.writeFile(
    path.join(folder, "manifest.json"),
    JSON.stringify(
      manifest("old", {
        type: "sidecar",
        main: undefined,
        methods: [
          {
            name: "echo",
            agentCallable: true,
            parameters: [],
            returnType: "object",
          },
        ],
        sidecar: {
          resident: true,
          startupMethod: "initialize",
          executable: { [`${process.platform}-${process.arch}`]: executable },
          args: ["worker.cjs"],
        },
      })
    )
  );
  await runtime.refresh();
  const receipt = await tools.submitUser({
    toolId: development ? "fixture-dev" : "fixture",
    method: "echo",
    args: {},
    operationId: crypto.randomUUID(),
  });
  const task = await terminal(receipt.id);
  expectCompleted(task);
  return (task.result as { pid: number }).pid;
}
function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aiohub-package-owner-"));
  registry = new BackendToolRegistry(logger);
  management = new PluginManagement(root, path.join(root, "dev"));
  runtime = new BackendPluginRuntime(root, management, registry, undefined, {
    shutdownGraceMs: 100,
  });
  recycle.mockReset().mockImplementation(async (request) => {
    await fs.rename(request.path, path.join(root, "recycled"));
  });
  await registry.register(
    createPluginPackageTool(root, management, runtime, recycle)
  );
  tools = new BackendToolRuntime(registry, new NodeToolRuntimeStorage(root));
  await tools.initialize();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await runtime.shutdown();
  await tools.shutdown();
  await registry.shutdown();
  await management.shutdown();
  // root is an explicit mkdtemp fixture workspace, containing only this test's files.
  await fs.rm(root, {
    recursive: true,
    force: true,
    maxRetries: 6,
    retryDelay: 100,
  });
});
it("binds installation to the full preflighted ZIP and preserves an existing installation on changed or invalid input", async () => {
  const file = await archive();
  const checked = await preflight(file);
  expect(checked).toMatchObject({
    expectedRevision: null,
    archiveRevision: expect.stringMatching(/^[a-f0-9]{64}$/),
  });
  expectCompleted(await install(file, checked));
  const replacement = await archive("2");
  const next = await preflight(replacement);
  await fs.copyFile(await archive("3"), replacement);
  expect((await install(replacement, next)).error?.code).toBe(
    "PLUGIN_PACKAGE_CHANGED"
  );
  await fs.writeFile(replacement, "broken zip");
  expect((await install(replacement, next)).status).toBe("failed");
  expect((await management.readCatalog()).entries[0].manifest.version).toBe(
    "1"
  );
});
it("rejects stale confirmation after another install and keeps the newly installed version", async () => {
  const first = await archive();
  const stale = await preflight(first);
  expectCompleted(await install(await archive("2")));
  expect((await install(first, stale)).error?.code).toBe("VERSION_CONFLICT");
  expect((await management.readCatalog()).entries[0].manifest.version).toBe(
    "2"
  );
});
it("drains the old resident before replacing files and retains saved configuration and private data", async () => {
  const pid = await seedResident();
  expect(alive(pid)).toBe(true);
  const settings = await management.readSettings("fixture");
  await management.saveSettings({
    id: "fixture",
    operationId: crypto.randomUUID(),
    expectedRevision: settings.revision,
    schemaRevision: settings.schemaRevision,
    values: { label: "saved" },
  });
  await fs.mkdir(path.join(root, "plugins-data/fixture"), { recursive: true });
  await fs.writeFile(
    path.join(root, "plugins-data/fixture/private.txt"),
    "retained"
  );
  expectCompleted(await install(await archive("2")));
  expect(alive(pid)).toBe(false);
  expect((await management.readSettings("fixture")).values.label).toBe("saved");
  expect(
    await fs.readFile(
      path.join(root, "plugins-data/fixture/private.txt"),
      "utf8"
    )
  ).toBe("retained");
  const backups = (
    await fs.readdir(path.join(root, "backend/plugins/package-backups"))
  ).filter((name) => !name.endsWith(".json"));
  expect(backups).toHaveLength(1);
  expect(
    JSON.parse(
      await fs.readFile(
        path.join(
          root,
          "backend/plugins/package-backups",
          backups[0],
          "manifest.json"
        ),
        "utf8"
      )
    ).version
  ).toBe("old");
});
it("restores the previous package after a failed publication and makes it callable again", async () => {
  const oldPid = await seedResident();
  const file = await archive("2");
  const checked = await preflight(file);
  const rename = fs.rename.bind(fs);
  vi.spyOn(fs, "rename").mockImplementation(async (source, target) => {
    if (
      String(source).includes(".plugin-install") &&
      String(target) === path.join(root, "plugins/fixture")
    )
      throw Object.assign(Error("fixture publication failure"), {
        code: "EPERM",
      });
    await rename(source, target);
  });
  expect((await install(file, checked)).status).toBe("failed");
  expect(alive(oldPid)).toBe(false);
  expect((await management.readCatalog()).entries[0].manifest.version).toBe(
    "old"
  );
  const receipt = await tools.submitUser({
    toolId: "fixture",
    method: "echo",
    args: {},
    operationId: crypto.randomUUID(),
  });
  expectCompleted(await terminal(receipt.id));
});
it("recycles through the private host port after draining and deduplicates a repeated accepted uninstall", async () => {
  const pid = await seedResident();
  const revision = (await management.readCatalog()).entries[0].revision;
  const operationId = crypto.randomUUID();
  const args = { id: "fixture", expectedRevision: revision };
  const receipt = await submit("uninstall_plugin", args, operationId);
  const task = await terminal(receipt.id);
  expectCompleted(task);
  expect((await submit("uninstall_plugin", args, operationId)).id).toBe(
    receipt.id
  );
  expect(alive(pid)).toBe(false);
  expect(recycle).toHaveBeenCalledOnce();
  const [request, signal] = recycle.mock.calls[0];
  expect(request).toMatchObject({
    path: expect.any(String),
    security: {
      allowedDirectories: [request.path],
      approvalGranted: true,
    },
  });
  expect(path.dirname(request.path)).toBe(
    path.join(root, "backend/plugins/package-removals")
  );
  expect(signal).toBeInstanceOf(AbortSignal);
  expect((await management.readCatalog()).entries).toEqual([]);
});
it("restarts a declared resident through the task pipeline and honors saved disabled policy", async () => {
  const pid = await seedResident();
  const revision = (await management.readCatalog()).entries[0].revision;
  expect(
    (
      await terminal(
        (
          await submit("restart_plugin", {
            id: "fixture",
            expectedRevision: revision,
          })
        ).id
      )
    ).status
  ).toBe("completed");
  expect(alive(pid)).toBe(false);
  const states = await management.readStates();
  await management.saveStates({
    operationId: crypto.randomUUID(),
    expectedRevision: states.revision,
    states: { fixture: false },
  });
  const task = await terminal(
    (
      await submit("restart_plugin", {
        id: "fixture",
        expectedRevision: revision,
      })
    ).id
  );
  expect(task.error?.code).toBe("PLUGIN_DISABLED");
});

it("allows a development resident restart while protecting its source from package removal", async () => {
  const pid = await seedResident(true);
  const entry = (await management.readCatalog()).entries.find(
    (e) => e.id === "fixture-dev"
  )!;
  const args = { id: entry.id, expectedRevision: entry.revision };
  expect(
    (await terminal((await submit("restart_plugin", args)).id)).status
  ).toBe("completed");
  expect(alive(pid)).toBe(false);
  expect(
    (await terminal((await submit("uninstall_plugin", args)).id)).error?.code
  ).toBe("PLUGIN_DEVELOPMENT_SOURCE");
  expect(recycle).not.toHaveBeenCalled();
  expect(
    JSON.parse(
      await fs.readFile(path.join(root, "dev/fixture/manifest.json"), "utf8")
    ).id
  ).toBe("fixture");
});

it("invalidates stale confirmation even when a replacement keeps identical manifest bytes", async () => {
  const file = await archive();
  expectCompleted(await install(file));
  const stale = await preflight(file);
  const zip = await JSZip.loadAsync(await fs.readFile(file));
  zip.file("index.js", "export default { revised: true }");
  const revised = path.join(root, "revised.zip");
  await fs.writeFile(revised, await zip.generateAsync({ type: "nodebuffer" }));
  expectCompleted(await install(revised));
  expect((await management.readCatalog()).entries[0].revision).not.toBe(
    stale.expectedRevision
  );
  expect((await install(file, stale)).error?.code).toBe("VERSION_CONFLICT");
});
