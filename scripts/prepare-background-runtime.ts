import { createHash } from "node:crypto";
import { chmod, mkdir, rm, writeFile } from "node:fs/promises";
import { unzipSync } from "fflate";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export async function prepareBackgroundRuntime(options: {
  output: string;
  target?: string;
}) {
  const output = path.resolve(options.output);
  const cache = path.join(root, ".tmp", "bun-runtime-cache");
  const { packageManager } = await Bun.file(
    path.join(root, "package.json")
  ).json();
  const bunVersion = /^bun@(\d+\.\d+\.\d+)$/.exec(packageManager)?.[1];
  if (!bunVersion) throw new Error("packageManager 需指定 Bun 版本");
  const target =
    options.target ??
    process.env.AIO_TARGET_TRIPLE ??
    process.env.TAURI_ENV_TARGET_TRIPLE ??
    `${process.arch === "arm64" ? "aarch64" : "x86_64"}-${
      process.platform === "win32"
        ? "pc-windows-msvc"
        : process.platform === "darwin"
          ? "apple-darwin"
          : "unknown-linux-gnu"
    }`;

  const bunPlatform = new Map([
    ["x86_64-pc-windows-msvc", "windows-x64"],
    ["aarch64-pc-windows-msvc", "windows-aarch64"],
    ["x86_64-unknown-linux-gnu", "linux-x64"],
    ["aarch64-unknown-linux-gnu", "linux-aarch64"],
    ["x86_64-apple-darwin", "darwin-x64"],
    ["aarch64-apple-darwin", "darwin-aarch64"],
  ]).get(target);

  if (!bunPlatform) throw new Error(`Bun runtime 不支持构建目标: ${target}`);

  await mkdir(output, { recursive: true });
  await mkdir(cache, { recursive: true });

  const archiveName = `bun-${bunPlatform}.zip`;
  const releaseResponse = await fetch(
    `https://api.github.com/repos/oven-sh/bun/releases/tags/bun-v${bunVersion}`,
    { headers: { Accept: "application/vnd.github+json" } }
  );
  if (!releaseResponse.ok)
    throw new Error(`读取 Bun 发布信息失败: ${releaseResponse.status}`);
  const release = (await releaseResponse.json()) as {
    assets: Array<{
      name: string;
      browser_download_url: string;
      digest: string | null;
    }>;
  };
  const asset = release.assets.find((entry) => entry.name === archiveName);
  const expectedHash = asset?.digest?.replace(/^sha256:/, "");
  if (!asset || !expectedHash)
    throw new Error(`Bun 发布信息缺少 ${archiveName} 或 SHA-256`);

  const archivePath = path.join(cache, archiveName);
  let archive = Bun.file(archivePath);
  if (!(await archive.exists())) {
    const response = await fetch(asset.browser_download_url);
    if (!response.ok)
      throw new Error(`下载 Bun ${bunVersion} 失败: ${response.status}`);
    await Bun.write(archivePath, response);
    archive = Bun.file(archivePath);
  }
  const bytes = new Uint8Array(await archive.arrayBuffer());
  const actualHash = createHash("sha256").update(bytes).digest("hex");
  if (actualHash !== expectedHash) {
    await rm(archivePath, { force: true });
    throw new Error(`Bun 归档校验失败: ${archiveName}`);
  }

  const isWindowsTarget = bunPlatform.startsWith("windows-");
  const executableName = isWindowsTarget ? "bun.exe" : "bun";
  const executableEntry = `bun-${bunPlatform}/${executableName}`;
  const executable = unzipSync(bytes, {
    filter: (entry) => entry.name === executableEntry,
  })[executableEntry];
  if (!executable?.length)
    throw new Error(`Bun 归档缺少可执行文件: ${executableEntry}`);

  const executableTarget = path.join(output, executableName);
  await rm(path.join(output, isWindowsTarget ? "node.exe" : "node"), {
    force: true,
  });
  // Windows keeps a running executable locked; reuse an identical verified binary.
  const installed = Bun.file(executableTarget);
  if (
    !(await installed.exists()) ||
    installed.size !== executable.byteLength ||
    !Buffer.from(await installed.arrayBuffer()).equals(executable)
  )
    await writeFile(executableTarget, executable);
  if (!isWindowsTarget) await chmod(executableTarget, 0o755);

  const worker = await Bun.build({
    entrypoints: [path.join(root, "src", "background-runtime", "worker.ts")],
    outdir: output,
    naming: "worker.cjs",
    format: "cjs",
    target: "bun",
    minify: true,
  });
  if (!worker.success)
    throw new AggregateError(worker.logs, "Background Worker 构建失败");

  return { bunVersion, target };
}
