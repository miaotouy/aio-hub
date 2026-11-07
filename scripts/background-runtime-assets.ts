// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { createHash, randomUUID } from "node:crypto";
import {
  chmod,
  mkdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { unzipSync } from "fflate";

const platforms = new Map([
  ["x86_64-pc-windows-msvc", "windows-x64"],
  ["aarch64-pc-windows-msvc", "windows-aarch64"],
  ["x86_64-unknown-linux-gnu", "linux-x64"],
  ["aarch64-unknown-linux-gnu", "linux-aarch64"],
  ["x86_64-apple-darwin", "darwin-x64"],
  ["aarch64-apple-darwin", "darwin-aarch64"],
]);

/** Install only a release-verified executable; a failed download preserves the installed runtime. */
export async function installBunExecutable(options: {
  version: string;
  target: string;
  output: string;
  cache: string;
}) {
  const { version, target, output } = options;
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Bun runtime 版本无效");
  const platform = platforms.get(target);
  if (!platform) throw new Error(`Bun runtime 不支持构建目标: ${target}`);
  const archiveName = `bun-${platform}.zip`;
  const response = await fetch(
    `https://api.github.com/repos/oven-sh/bun/releases/tags/bun-v${version}`,
    { headers: { Accept: "application/vnd.github+json" } }
  );
  if (!response.ok)
    throw new Error(`读取 Bun 发布信息失败: ${response.status}`);
  const release = (await response.json()) as {
    assets: Array<{
      name: string;
      browser_download_url: string;
      digest: string | null;
    }>;
  };
  const asset = release.assets.find((entry) => entry.name === archiveName);
  const expectedHash = /^sha256:([a-f0-9]{64})$/i
    .exec(asset?.digest ?? "")?.[1]
    ?.toLowerCase();
  if (!asset || !expectedHash)
    throw new Error(`Bun 发布信息缺少 ${archiveName} 或 SHA-256`);
  const matches = (bytes: Uint8Array) =>
    createHash("sha256").update(bytes).digest("hex") === expectedHash;
  const cache = path.join(options.cache, version);
  await mkdir(cache, { recursive: true });
  const archivePath = path.join(cache, archiveName);
  const readCache = (file: string) =>
    readFile(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
  let bytes = await readCache(archivePath);
  if (!bytes || !matches(bytes)) {
    // Reuse the previous flat cache only when it matches this release exactly.
    const legacy = await readCache(path.join(options.cache, archiveName));
    if (legacy && matches(legacy)) bytes = legacy;
    else {
      const download = await fetch(asset.browser_download_url);
      if (!download.ok)
        throw new Error(`下载 Bun ${version} 失败: ${download.status}`);
      bytes = Buffer.from(await download.arrayBuffer());
      if (!matches(bytes)) throw new Error(`Bun 归档校验失败: ${archiveName}`);
    }
    const temporary = archivePath + "." + randomUUID() + ".partial";
    try {
      await writeFile(temporary, bytes);
      await rename(temporary, archivePath);
    } finally {
      await rm(temporary, { force: true });
    }
  }

  const windows = platform.startsWith("windows-");
  const executableName = windows ? "bun.exe" : "bun";
  const entry = `bun-${platform}/${executableName}`;
  const executable = unzipSync(bytes, {
    filter: (file) => file.name === entry,
  })[entry];
  if (!executable?.length) throw new Error(`Bun 归档缺少可执行文件: ${entry}`);
  await mkdir(output, { recursive: true });
  const executableTarget = path.join(output, executableName);
  const installed = await readFile(executableTarget).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    }
  );
  // Windows locks running executables. Keep an identical verified binary in place.
  if (!installed?.equals(executable))
    await writeFile(executableTarget, executable);
  if (!windows) await chmod(executableTarget, 0o755);
  for (const obsolete of [windows ? "bun" : "bun.exe", "node", "node.exe"])
    await rm(path.join(output, obsolete), { force: true });
}
