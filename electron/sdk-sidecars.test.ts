// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { prepareElectronSidecars } from "../scripts/prepare-electron-sidecars";
import { resolveSdkSidecar } from "./sdk-sidecars";
import { ShellProcesses } from "./shell-processes";
let root: string, config: string, output: string;
const target = `${process.arch === "arm64" ? "aarch64" : "x86_64"}-${process.platform === "win32" ? "pc-windows-msvc" : process.platform === "darwin" ? "apple-darwin" : "unknown-linux-gnu"}`;
const suffix = "-" + target + (process.platform === "win32" ? ".exe" : "");
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-sdk-sidecar-"));
  config = path.join(root, "src-tauri");
  output = path.join(root, "app");
  await fs.mkdir(path.join(config, "binaries"), { recursive: true });
  await fs.writeFile(
    path.join(config, "tauri.conf.json"),
    JSON.stringify({ bundle: { externalBin: ["binaries/fixture"] } })
  );
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});
it("stages Tauri target-suffixed binaries and resolves only the declared program to executable resources", async () => {
  await fs.copyFile(
    process.execPath,
    path.join(config, "binaries/fixture" + suffix)
  );
  const result = await prepareElectronSidecars({ repoRoot: root, output });
  const executable = await resolveSdkSidecar(
    path.join(output, "sidecars"),
    "binaries/fixture"
  );
  expect(executable).toBe(
    path.join(
      output,
      "sidecars/0/fixture" + (process.platform === "win32" ? ".exe" : "")
    )
  );
  expect(result.inputs).toEqual([
    path.join(config, "binaries/fixture" + suffix),
  ]);
  const host = new ShellProcesses(vi.fn(), (program) =>
    resolveSdkSidecar(path.join(output, "sidecars"), program)
  );
  try {
    const response = await host.start(
      1,
      {
        program: "binaries/fixture",
        sidecar: true,
        args: [
          "-e",
          "process.stdout.write(process.argv[1]);process.exitCode=7",
          "中文 & argument",
        ],
      },
      true
    );
    expect(response).toMatchObject({ stdout: "中文 & argument", code: 7 });
    await expect(
      host.start(1, { program: process.execPath, sidecar: true }, true)
    ).rejects.toMatchObject({ code: "SIDECAR_NOT_REGISTERED" });
    await expect(
      resolveSdkSidecar(path.join(output, "sidecars"), "fixture")
    ).rejects.toMatchObject({ code: "SIDECAR_NOT_REGISTERED" });
  } finally {
    host.shutdown();
  }
});
it("fails a declared missing artifact and clears old registrations when the declaration is removed", async () => {
  await expect(
    prepareElectronSidecars({ repoRoot: root, output })
  ).rejects.toThrow("缺少当前平台");
  await fs.writeFile(path.join(config, "binaries/fixture" + suffix), "fixture");
  await prepareElectronSidecars({ repoRoot: root, output });
  await fs.writeFile(
    path.join(config, "tauri.conf.json"),
    JSON.stringify({ bundle: {} })
  );
  await prepareElectronSidecars({ repoRoot: root, output });
  expect(await fs.readdir(path.join(output, "sidecars"))).toEqual([
    "registry.json",
  ]);
  await expect(
    resolveSdkSidecar(path.join(output, "sidecars"), "binaries/fixture")
  ).rejects.toMatchObject({ code: "SIDECAR_NOT_REGISTERED" });
});
it("rejects malformed or escaped registry artifacts including junctions", async () => {
  const domain = path.join(output, "sidecars");
  await fs.mkdir(domain, { recursive: true });
  await fs.writeFile(path.join(root, "outside.exe"), "outside");
  for (const value of ["../outside.exe", path.join(root, "outside.exe")]) {
    await fs.writeFile(
      path.join(domain, "registry.json"),
      JSON.stringify({ version: 1, programs: { fixture: value } })
    );
    await expect(resolveSdkSidecar(domain, "fixture")).rejects.toThrow();
  }
  await fs.symlink(
    root,
    path.join(domain, "linked"),
    process.platform === "win32" ? "junction" : "dir"
  );
  await fs.writeFile(
    path.join(domain, "registry.json"),
    JSON.stringify({ version: 1, programs: { fixture: "linked/outside.exe" } })
  );
  await expect(resolveSdkSidecar(domain, "fixture")).rejects.toThrow("超出");
});
it("cancels a sidecar still resolving when its source page is disposed", async () => {
  let done!: (value: string) => void;
  const host = new ShellProcesses(
    vi.fn(),
    () =>
      new Promise((resolve) => {
        done = resolve;
      })
  );
  const task = host.start(
    1,
    { program: "fixture", sidecar: true, args: ["-e", "process.exit(99)"] },
    true
  );
  host.disposeOwner(1);
  done(process.execPath);
  await expect(task).rejects.toThrow("已取消");
  host.shutdown();
});
