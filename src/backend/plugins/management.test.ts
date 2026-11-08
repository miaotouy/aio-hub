// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PluginManagement } from "./management";
import type { PluginSettingsSave } from "../../shared/runtime/plugins";
let root: string, dev: string;
const owners: PluginManagement[] = [];
const manifest = (patch: Record<string, unknown> = {}) => ({
  id: "fixture",
  name: "Fixture",
  version: "1.0.0",
  description: "Fixture",
  author: "Fixture",
  type: "javascript",
  host: { appVersion: "*", apiVersion: 3 },
  main: "index.js",
  settingsSchema: {
    version: "1",
    properties: {
      name: { type: "string", default: "default", label: "Name" },
      count: { type: "number", default: 1, label: "Count" },
      flag: { type: "boolean", default: true, label: "Flag" },
      internal: {
        type: "string",
        default: "internal-default",
        internal: true,
        label: "Internal",
      },
      private: {
        type: "string",
        default: "private-default",
        secret: true,
        internal: true,
        label: "Private",
      },
    },
  },
  ...patch,
});
async function writeManifest(
  patch: Record<string, unknown> = {},
  base = root,
  folder = "plugins/fixture"
) {
  const file = path.join(base, folder, "manifest.json");
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(manifest(patch)));
  return file;
}
function owner(development?: string, changed?: () => void) {
  const p = new PluginManagement(root, development, changed);
  owners.push(p);
  return p;
}
const config = () => path.join(root, "plugins-config/fixture/config.json");
async function command(
  p: PluginManagement,
  values: Record<string, unknown>
): Promise<PluginSettingsSave> {
  const s = await p.readSettings("fixture");
  return {
    id: s.id,
    expectedRevision: s.revision,
    schemaRevision: s.schemaRevision,
    operationId: crypto.randomUUID(),
    values,
  };
}
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-plugin-settings-"));
  dev = path.join(root, "source");
  await writeManifest();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.allSettled(owners.splice(0).map((p) => p.shutdown()));
  const rel = path.relative(os.tmpdir(), root);
  if (rel && !rel.startsWith("..") && !path.isAbsolute(rel))
    await fs.rm(root, { recursive: true, force: true });
});
// Contracts: trusted discovery, durable settings/policy, conflict safety and lifecycle drain.
it("discovers installed and host-approved development manifests without executing code and isolates rejected metadata", async () => {
  await writeManifest({}, dev, "fixture");
  await fs.writeFile(
    path.join(root, "plugins/fixture/index.js"),
    "throw Error('must not execute')"
  );
  const bad = path.join(root, "plugins/broken/manifest.json");
  await fs.mkdir(path.dirname(bad), { recursive: true });
  await fs.writeFile(bad, "{private raw");
  await fs.symlink(
    path.join(root, "plugins/fixture"),
    path.join(root, "plugins/redirect"),
    process.platform === "win32" ? "junction" : "dir"
  );
  const p = owner(dev),
    catalog = await p.catalog.read();
  expect(catalog.entries.map((e) => e.id)).toEqual(["fixture", "fixture-dev"]);
  expect(catalog.failures.map((e) => e.id)).toEqual(["broken", "redirect"]);
  expect(JSON.stringify(catalog)).not.toContain("private-default");
  expect(JSON.stringify(catalog)).not.toContain("internal-default");
  expect((await p.readSettings("fixture-dev")).values.private).toBe(
    "private-default"
  );
  expect(await fs.readFile(bad, "utf8")).toBe("{private raw");
  await writeManifest(
    { id: "unsafe", main: "../outside.js" },
    root,
    "plugins/unsafe"
  );
  expect((await p.catalog.read()).failures.map((e) => e.id)).toContain(
    "unsafe"
  );
  await writeManifest({ id: "fixture-dev" }, root, "plugins/fixture-dev");
  await expect(p.catalog.read()).rejects.toMatchObject({
    code: "PLUGIN_ID_CONFLICT",
  });
});
it("preserves legacy bytes, unknown/private fields and typed empty values while backing up the first saved edit", async () => {
  const raw = Buffer.from(
    "\uFEFF" +
      JSON.stringify({
        version: "old",
        name: "saved",
        private: "saved-secret",
        future: { keep: true },
        offline: 7,
      })
  );
  await fs.mkdir(path.dirname(config()), { recursive: true });
  await fs.writeFile(config(), raw);
  const changed = vi.fn(),
    p = owner(undefined, changed),
    before = await p.readSettings("fixture");
  expect(before.publicValues).toEqual({ name: "saved", count: 1, flag: true });
  expect(before.values.future).toEqual({ keep: true });
  expect(await fs.readFile(config())).toEqual(raw);
  const saved = await p.saveSettings(
    await command(p, { name: "", count: 0, flag: false })
  );
  expect(saved.publicValues).toEqual({ name: "", count: 0, flag: false });
  expect(saved.values.private).toBe("saved-secret");
  expect(saved.values.offline).toBe(7);
  expect(changed).toHaveBeenCalledTimes(1);
  const backups = await fs.readdir(path.join(root, "backend/plugins/backups"));
  expect(backups).toHaveLength(1);
  expect(
    await fs.readFile(path.join(root, "backend/plugins/backups", backups[0]))
  ).toEqual(raw);
  if (process.platform !== "win32") {
    expect((await fs.stat(config())).mode & 0o777).toBe(0o600);
    expect(
      (await fs.stat(path.join(root, "backend/plugins/backups", backups[0])))
        .mode & 0o777
    ).toBe(0o600);
  }
  const updated = manifest().settingsSchema;
  updated.version = "2";
  updated.properties.name.default = "new default";
  await writeManifest({ settingsSchema: updated });
  expect((await owner().readSettings("fixture")).values).toMatchObject({
    name: "",
    future: { keep: true },
    private: "saved-secret",
  });
});
it("replays accepted saves across restart without overwriting later settings and rejects stale, rebound and old-schema edits", async () => {
  let p = owner();
  const original = await command(p, { name: "first", flag: false }),
    first = await p.saveSettings(original);
  await p.shutdown();
  p = owner();
  const later = await p.saveSettings(await command(p, { name: "later" }));
  expect(
    (
      await p.saveSettings({
        ...original,
        values: { flag: false, name: "first" },
      })
    ).values.name
  ).toBe("later");
  expect((await p.readSettings("fixture")).revision).toBe(later.revision);
  await expect(
    p.saveSettings({ ...original, operationId: crypto.randomUUID() })
  ).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
  await expect(
    p.saveSettings({ ...original, values: { name: "other" } })
  ).rejects.toMatchObject({ code: "OPERATION_CONFLICT" });
  const stale = await command(p, { name: "old editor" });
  const schema = manifest().settingsSchema;
  schema.version = "2";
  await writeManifest({ settingsSchema: schema });
  await expect(p.saveSettings(stale)).rejects.toMatchObject({
    code: "SCHEMA_CHANGED",
  });
  expect((await p.readSettings("fixture")).values.name).toBe("later");
  expect(first.revision).not.toBe(later.revision);
});
it("keeps malformed settings intact, recovers repaired files and validates config types and safe identities", async () => {
  const p = owner();
  await p.saveSettings(await command(p, { name: "preserved" }));
  const raw = await fs.readFile(config());
  await fs.writeFile(config(), "{broken");
  await expect(p.readSettings("fixture")).rejects.toMatchObject({
    code: "PLUGIN_DOCUMENT_INVALID",
  });
  expect(await fs.readFile(config(), "utf8")).toBe("{broken");
  await fs.writeFile(config(), raw);
  expect((await p.readSettings("fixture")).values.name).toBe("preserved");
  await expect(
    p.saveSettings(await command(p, { flag: "false" }))
  ).rejects.toMatchObject({ code: "INVALID_ARGUMENTS" });
  await expect(p.readSettings("../fixture")).rejects.toMatchObject({
    code: "INVALID_ARGUMENTS",
  });
  await expect(
    p.saveSettings(await command(p, { version: "override" }))
  ).rejects.toMatchObject({ code: "INVALID_ARGUMENTS" });
  expect(await fs.readFile(config())).toEqual(raw);
});
it("saves offline plugin policies atomically and preserves unrelated policy fields and original bytes", async () => {
  const file = path.join(root, "plugin-manager/plugin-states.json"),
    raw = Buffer.from(
      JSON.stringify({
        version: "1.0.0",
        future: { keep: true },
        enabledStates: { offline: false, fixture: true },
      })
    );
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, raw);
  const p = owner(),
    before = await p.readStates(),
    c = {
      operationId: crypto.randomUUID(),
      expectedRevision: before.revision,
      states: { fixture: false, "fixture-dev": true },
    };
  const saved = await p.saveStates(c);
  expect(saved.enabledStates).toEqual({
    offline: false,
    fixture: false,
    "fixture-dev": true,
  });
  await p.saveStates({
    operationId: crypto.randomUUID(),
    expectedRevision: saved.revision,
    states: { fixture: null },
  });
  expect((await owner().saveStates(c)).enabledStates).toEqual({
    offline: false,
    "fixture-dev": true,
  });
  await expect(
    p.saveStates({ ...c, operationId: crypto.randomUUID() })
  ).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
  expect(JSON.parse(await fs.readFile(file, "utf8")).future).toEqual({
    keep: true,
  });
  const backups = await fs.readdir(path.join(root, "backend/plugins/backups"));
  expect(
    await fs.readFile(path.join(root, "backend/plugins/backups", backups[0]))
  ).toEqual(raw);
});
it("serializes competing editors and drains an accepted filesystem commit before shutdown", async () => {
  const p = owner(),
    other = owner(),
    a = await command(p, { name: "one" }),
    b = { ...a, operationId: crypto.randomUUID(), values: { name: "two" } };
  const outcomes = await Promise.allSettled([
    p.saveSettings(a),
    other.saveSettings(b),
  ]);
  expect(outcomes.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  expect(outcomes.find((r) => r.status === "rejected")).toMatchObject({
    reason: { code: "VERSION_CONFLICT" },
  });
  let release!: () => void;
  const held = {
    promise: new Promise<void>((done) => {
      release = done;
    }),
    resolve: () => release(),
  };
  let publishing = false;
  const rename = fs.rename.bind(fs);
  vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
    if (String(to) === config()) {
      publishing = true;
      await held.promise;
    }
    return rename(from, to);
  });
  const writing = p.saveSettings(await command(p, { name: "drained" }));
  const deadline = Date.now() + 5000;
  while (!publishing && Date.now() < deadline)
    await new Promise((r) => setTimeout(r, 5));
  if (!publishing) {
    held.resolve();
    await writing;
    throw Error("plugin commit did not enter publication");
  }
  let stopped = false;
  const stopping = p.shutdown().then(() => {
    stopped = true;
  });
  await new Promise((r) => setTimeout(r, 15));
  expect(stopped).toBe(false);
  held.resolve();
  await Promise.all([writing, stopping]);
  expect(JSON.parse(await fs.readFile(config(), "utf8")).name).toBe("drained");
});
