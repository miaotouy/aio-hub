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

/** Release builds use verified archives; development may reuse the matching running Bun. */
export async function installBunExecutable(options: {
  version: string;
  target: string;
  output: string;
  cache: string;
  preferLocal?: boolean;
}) {
  const { version, target, output } = options;
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Bun runtime 版本无效");
  const platform = platforms.get(target);
  if (!platform) throw new Error(`Bun runtime 不支持构建目标: ${target}`);
  const windows = platform.startsWith("windows-");
  const executableName = windows ? "bun.exe" : "bun";
  if (
    options.preferLocal &&
    process.versions.bun === version &&
    platform ===
      `${process.platform === "win32" ? "windows" : process.platform}-${process.arch === "arm64" ? "aarch64" : process.arch}`
  ) {
    await stageExecutable(await readFile(process.execPath), output, windows);
    return;
  }

  const archiveName = `bun-${platform}.zip`;
  const cache = path.join(options.cache, version);
  const archivePath = path.join(cache, archiveName);
  const digestPath = archivePath + ".sha256";
  const readCache = (file: string) =>
    readFile(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
  let expectedHash = (await readCache(digestPath))?.toString("utf8").trim();
  const matches = (bytes: Uint8Array) =>
    !!expectedHash &&
    /^[a-f0-9]{64}$/.test(expectedHash) &&
    createHash("sha256").update(bytes).digest("hex") === expectedHash;
  let bytes = await readCache(archivePath);
  let cacheUpdated = false;
  if (!bytes || !matches(bytes)) {
    let response: Response;
    try {
      response = await fetch(
        `https://api.github.com/repos/oven-sh/bun/releases/tags/bun-v${version}`,
        { headers: { Accept: "application/vnd.github+json" } }
      );
    } catch (cause) {
      throw new Error(
        `本地缺少 Bun ${version} (${platform}) 的已校验缓存，读取 GitHub 发布信息失败。请检查网络或设置 HTTPS_PROXY 后重试。Electron 开发模式也可使用同版本的本机 Bun。`,
        { cause }
      );
    }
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
    expectedHash = /^sha256:([a-f0-9]{64})$/i
      .exec(asset?.digest ?? "")?.[1]
      ?.toLowerCase();
    if (!asset || !expectedHash)
      throw new Error(`Bun 发布信息缺少 ${archiveName} 或 SHA-256`);
    if (!bytes || !matches(bytes)) {
      // Migrate the flat cache only after checking it against this release.
      const legacy = await readCache(path.join(options.cache, archiveName));
      if (legacy && matches(legacy)) bytes = legacy;
      else {
        const download = await fetch(asset.browser_download_url);
        if (!download.ok)
          throw new Error(`下载 Bun ${version} 失败: ${download.status}`);
        bytes = Buffer.from(await download.arrayBuffer());
        if (!matches(bytes))
          throw new Error(`Bun 归档校验失败: ${archiveName}`);
      }
    }
    cacheUpdated = true;
  }

  const entry = `bun-${platform}/${executableName}`;
  const executable = unzipSync(bytes, {
    filter: (file) => file.name === entry,
  })[entry];
  if (!executable?.length) throw new Error(`Bun 归档缺少可执行文件: ${entry}`);
  if (cacheUpdated) {
    await mkdir(cache, { recursive: true });
    const temporary = archivePath + "." + randomUUID() + ".partial";
    try {
      await writeFile(temporary, bytes);
      await rename(temporary, archivePath);
      // Keep the release-provided digest beside the versioned archive for offline reuse.
      await writeFile(digestPath, expectedHash!, "utf8");
    } finally {
      await rm(temporary, { force: true });
    }
  }
  await stageExecutable(executable, output, windows);
}

async function stageExecutable(
  executable: Uint8Array,
  output: string,
  windows: boolean
) {
  await mkdir(output, { recursive: true });
  const executableTarget = path.join(output, windows ? "bun.exe" : "bun");
  const installed = await readFile(executableTarget).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    }
  );
  // Windows locks running executables. Keep an identical binary in place.
  if (!installed?.equals(executable))
    await writeFile(executableTarget, executable);
  if (!windows) await chmod(executableTarget, 0o755);
  for (const obsolete of [windows ? "bun" : "bun.exe", "node", "node.exe"])
    await rm(path.join(output, obsolete), { force: true });
}
