// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";

export interface SidecarBundle {
  version: 1;
  programs: Record<string, string>;
}
/** Use the same externalBin declaration and target-suffixed inputs as Tauri. */
export async function prepareElectronSidecars(options: {
  repoRoot: string;
  output: string;
  target?: string;
  externalBins?: string[];
}) {
  const target =
    options.target ??
    `${process.arch === "arm64" ? "aarch64" : "x86_64"}-${process.platform === "win32" ? "pc-windows-msvc" : process.platform === "darwin" ? "apple-darwin" : "unknown-linux-gnu"}`;
  if (
    !/^(x86_64|aarch64)-(pc-windows-msvc|apple-darwin|unknown-linux-gnu)$/.test(
      target
    )
  )
    throw new Error("Sidecar 构建目标无效：" + target);
  const configRoot = path.join(options.repoRoot, "src-tauri");
  const declared: unknown =
    options.externalBins ??
    JSON.parse(
      await fs.readFile(path.join(configRoot, "tauri.conf.json"), "utf8")
    ).bundle?.externalBin ??
    [];
  if (
    !Array.isArray(declared) ||
    declared.some(
      (value) => typeof value !== "string" || !value || /[\0\r\n]/.test(value)
    )
  )
    throw new Error("bundle.externalBin 需为程序路径列表");
  const extension = target.includes("windows") ? ".exe" : "";
  const programs: Record<string, string> = {};
  const inputs: { from: string; relative: string; mode: number }[] = [];
  for (const value of declared as string[]) {
    const key = value.replaceAll("\\", "/");
    if (Object.hasOwn(programs, key))
      throw new Error("Sidecar 重复声明：" + key);
    const base = path.resolve(configRoot, value);
    const from = base + "-" + target + extension;
    const stat = await fs.stat(from).catch(() => {
      throw new Error("缺少当前平台 Sidecar 产物：" + from);
    });
    if (!stat.isFile() || !stat.size)
      throw new Error("Sidecar 产物无效：" + from);
    const relative = inputs.length + "/" + path.basename(base) + extension;
    Object.defineProperty(programs, key, { value: relative, enumerable: true });
    inputs.push({ from, relative, mode: stat.mode });
  }
  const output = path.resolve(options.output);
  const directory = path.join(output, "sidecars");
  if (path.dirname(directory) !== output)
    throw new Error("Sidecar 输出目录无效");
  // This dedicated build directory contains only application-owned staged binaries.
  await fs.rm(directory, { recursive: true, force: true });
  await fs.mkdir(directory, { recursive: true });
  for (const input of inputs) {
    const destination = path.join(directory, input.relative);
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await fs.copyFile(input.from, destination);
    if (!extension) await fs.chmod(destination, input.mode | 0o111);
  }
  await fs.writeFile(
    path.join(directory, "registry.json"),
    JSON.stringify({ version: 1, programs } satisfies SidecarBundle),
    "utf8"
  );
  return { programs, inputs: inputs.map((input) => input.from) };
}
