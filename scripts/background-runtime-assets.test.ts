// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { zipSync } from "fflate";
import { afterEach, expect, it, vi } from "vitest";
import { installBunExecutable } from "./background-runtime-assets";

const directories: string[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true }))
  );
});
async function fixture(platform = "windows-x64", entry?: string) {
  const root = await mkdtemp(path.join(os.tmpdir(), "aio-bun-assets-"));
  directories.push(root);
  const executable = platform.startsWith("windows") ? "bun.exe" : "bun";
  const archiveName = `bun-${platform}.zip`;
  const options = {
    version: "1.4.4",
    target: "x86_64-pc-windows-msvc",
    output: path.join(root, "output"),
    cache: path.join(root, "cache"),
  };
  let payload = Buffer.from("release one");
  const archive = () =>
    zipSync(
      {
        [entry ?? `bun-${platform}/${executable}`]: payload,
        "unrelated.txt": Buffer.from("ignored"),
      },
      { mtime: new Date("2026-01-01T00:00:00Z") }
    );
  let corruptDownload = false;
  const downloads: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.includes("api.github.com"))
        return Response.json({
          assets: [
            {
              name: archiveName,
              browser_download_url:
                "https://fixture.invalid/" + options.version,
              digest:
                "sha256:" +
                createHash("sha256").update(archive()).digest("hex"),
            },
          ],
        });
      downloads.push(url);
      return new Response(
        corruptDownload ? Buffer.from("broken download") : archive()
      );
    })
  );
  return {
    options,
    executable,
    downloads,
    archiveName,
    setPayload(value: string) {
      payload = Buffer.from(value);
    },
    corruptDownload() {
      corruptDownload = true;
    },
  };
}

// Protect package upgrades and cache reuse without touching a real release or the repository's runtime.
it("installs a new version without reusing the previous version's archive", async () => {
  const f = await fixture();
  await installBunExecutable(f.options);
  await installBunExecutable(f.options);
  expect(f.downloads).toHaveLength(1);
  f.options.version = "1.4.5";
  f.setPayload("release two");
  await installBunExecutable(f.options);
  expect(
    await readFile(path.join(f.options.output, f.executable), "utf8")
  ).toBe("release two");
  expect(f.downloads).toHaveLength(2);
});

it("repairs a corrupt cache and preserves the installed runtime when a replacement fails verification", async () => {
  const f = await fixture();
  await installBunExecutable(f.options);
  const cache = path.join(f.options.cache, f.options.version, f.archiveName);
  await writeFile(cache, "incomplete cache");
  await installBunExecutable(f.options);
  expect(f.downloads).toHaveLength(2);
  await writeFile(cache, "incomplete cache");
  f.corruptDownload();
  await expect(installBunExecutable(f.options)).rejects.toThrow("归档校验失败");
  expect(
    await readFile(path.join(f.options.output, f.executable), "utf8")
  ).toBe("release one");
  expect(await readFile(cache, "utf8")).toBe("incomplete cache");
});

it.each([
  ["x86_64-pc-windows-msvc", "windows-x64"],
  ["aarch64-pc-windows-msvc", "windows-aarch64"],
  ["x86_64-unknown-linux-gnu", "linux-x64"],
  ["aarch64-unknown-linux-gnu", "linux-aarch64"],
  ["x86_64-apple-darwin", "darwin-x64"],
  ["aarch64-apple-darwin", "darwin-aarch64"],
])("stages only the selected executable for %s", async (target, platform) => {
  const f = await fixture(platform);
  f.options.target = target;
  await installBunExecutable(f.options);
  const obsolete = f.executable === "bun" ? "bun.exe" : "bun";
  await writeFile(path.join(f.options.output, obsolete), "previous target");
  await installBunExecutable(f.options);
  expect(
    await readFile(path.join(f.options.output, f.executable), "utf8")
  ).toBe("release one");
  await expect(
    stat(path.join(f.options.output, obsolete))
  ).rejects.toMatchObject({ code: "ENOENT" });
  if (process.platform !== "win32" && f.executable === "bun")
    expect(
      (await stat(path.join(f.options.output, f.executable))).mode & 0o777
    ).toBe(0o755);
});

it("rejects an archive missing the selected executable before replacing resources", async () => {
  const f = await fixture("windows-x64", "wrong/bun.exe");
  await expect(installBunExecutable(f.options)).rejects.toThrow(
    "归档缺少可执行文件"
  );
  await expect(stat(f.options.output)).rejects.toMatchObject({
    code: "ENOENT",
  });
});

it("reuses a verified legacy archive during the cache layout upgrade", async () => {
  const f = await fixture();
  await installBunExecutable(f.options);
  const current = path.join(f.options.cache, f.options.version, f.archiveName);
  await writeFile(
    path.join(f.options.cache, f.archiveName),
    await readFile(current)
  );
  await rm(current);
  await installBunExecutable(f.options);
  expect(f.downloads).toHaveLength(1);
  expect(
    await readFile(path.join(f.options.output, f.executable), "utf8")
  ).toBe("release one");
  f.options.version = "1.4.5";
  f.setPayload("release two");
  await installBunExecutable(f.options);
  expect(f.downloads).toHaveLength(2);
  expect(
    await readFile(path.join(f.options.output, f.executable), "utf8")
  ).toBe("release two");
});
