// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { spawnSync } from "node:child_process";
import path from "node:path";

export function visualStudio(...args: string[]) {
  const programFiles = process.env["ProgramFiles(x86)"];
  if (!programFiles) return;

  const vswhere = path.join(
    programFiles,
    "Microsoft Visual Studio/Installer/vswhere.exe"
  );
  const result = spawnSync(vswhere, ["-products", "*", ...args, "-utf8"], {
    encoding: "utf8",
    windowsHide: true,
  });
  if (result.status === 0) return result.stdout.trim().split(/\r?\n/, 1)[0];
}

function findTool(name: string, bundled: string) {
  const installed = Bun.which(name);
  if (installed) return installed;
  const tool = visualStudio(
    "-find",
    "Common7\\IDE\\CommonExtensions\\Microsoft\\CMake\\" + bundled
  );
  if (tool) {
    process.env.PATH = [path.dirname(tool), process.env.PATH]
      .filter(Boolean)
      .join(path.delimiter);
  }
  return tool;
}

export function nativeBuildDir(mode: "dev" | "build") {
  return `{workspace-root}/target/${mode}-ninja`;
}

export function prepareNativeBuild(mode: "dev" | "build") {
  if (process.platform !== "win32") return;
  const cmake = process.env.CMAKE || findTool("cmake", "CMake\\bin\\cmake.exe");
  const generator = process.env.CMAKE_GENERATOR;
  if (generator && generator !== "Ninja") return { cmake };
  const ninja = findTool("ninja", "Ninja\\ninja.exe");
  if (ninja) {
    process.env.CMAKE_GENERATOR = "Ninja";
    // Cargo's final binaries stay in target/{debug,release}. Only intermediate
    // files need isolation from MSBuild's generator-specific CMake cache.
    process.env.CARGO_BUILD_BUILD_DIR ??= nativeBuildDir(mode);
  }
  return { cmake, ninja };
}

if (import.meta.main) {
  prepareNativeBuild("dev");
  const child = Bun.spawn(["cargo", ...process.argv.slice(2)], {
    env: process.env,
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  });
  process.exit(await child.exited);
}
