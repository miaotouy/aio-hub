// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { execSync } from "child_process";
import fs from "fs";
import path from "path";
import { parseArgs } from "node:util";
import { captureBuildLog } from "./build-log";

await captureBuildLog("portable");

// 1. 获取版本号与参数
const packageJson = JSON.parse(fs.readFileSync("package.json", "utf-8"));
const { values: options } = parseArgs({
  args: process.argv.slice(2).filter((argument) => argument !== "--"),
  options: {
    local: { type: "boolean" },
    "from-release": { type: "string" },
    "out-dir": { type: "string" },
  },
});
const isLocal = options.local;
let version = packageJson.version;
const productName = "AIO-Hub";

if (isLocal) {
  try {
    const gitHash = execSync("git rev-parse --short HEAD", {
      encoding: "utf-8",
    }).trim();
    if (gitHash) {
      if (version.includes("-")) {
        version = `${version}.build.${gitHash}`;
      } else {
        version = `${version}-build.${gitHash}`;
      }
    }
  } catch (err) {
    console.warn("⚠️ 获取 Git 提交哈希失败，将使用默认版本号:", err);
  }
}

console.log(`🚀 开始构建 ${productName} v${version} 便携版...`);

try {
  // CI 复用刚完成的安装包构建，本地独立构建跳过安装包。
  if (!options["from-release"]) {
    console.log("📦 正在执行 Tauri Build...");
    const buildCmd = isLocal
      ? "bun run tauri:build --no-bundle --local"
      : "bun run tauri:build --no-bundle";
    execSync(buildCmd, { stdio: "inherit" });
  }

  const releaseDir = path.resolve(
    options["from-release"] ?? "src-tauri/target/release"
  );
  const sourceExe = path.join(releaseDir, "aiohub.exe");

  if (!fs.existsSync(sourceExe)) {
    throw new Error(`找不到构建出的 exe: ${sourceExe}`);
  }

  // Tauri's release output can retain files from earlier builds. Export the
  // current staging tree used by the installer, including nested assets.
  const runtimeSource = path.join(
    process.cwd(),
    ".tmp",
    "tauri-js-runtime-bundle"
  );
  const runtimeFiles = ["bun.exe", "worker.cjs"];
  for (const name of runtimeFiles) {
    if (
      !fs
        .statSync(path.join(runtimeSource, name), { throwIfNoEntry: false })
        ?.isFile()
    ) {
      throw new Error(
        `便携版后台运行时资源缺失: ${path.join(runtimeSource, name)}`
      );
    }
  }

  // Keep the same sibling resources as the Windows installer.
  const resources = [
    [runtimeSource, "background-runtime"],
    ["public/canvases", "canvases"],
    ["public/skills", "skills"],
    ["public/agent-presets", "agent-presets"],
  ] as const;
  for (const [source] of resources) {
    if (!fs.statSync(source, { throwIfNoEntry: false })?.isDirectory())
      throw new Error(`便携版资源目录缺失: ${source}`);
  }

  const outDir = path.resolve(
    options["out-dir"] ?? path.join(releaseDir, "portable")
  );
  const targetName = `${productName}-v${version}-Portable.exe`;
  const targetPath = path.join(outDir, targetName);

  console.log(`🚚 正在导出便携版到: ${targetPath}`);
  fs.mkdirSync(outDir, { recursive: true });
  const templatesSource = fs.realpathSync("public/skills");
  const templatesTarget = path.join(fs.realpathSync(outDir), "skills");
  const resolvedTemplatesTarget = fs.existsSync(templatesTarget)
    ? fs.realpathSync(templatesTarget)
    : templatesTarget;
  const contains = (parent: string, child: string) => {
    const relative = path.relative(parent, child);
    return (
      !relative ||
      (!relative.startsWith(".." + path.sep) &&
        relative !== ".." &&
        !path.isAbsolute(relative))
    );
  };
  if (
    contains(templatesSource, resolvedTemplatesTarget) ||
    contains(resolvedTemplatesTarget, templatesSource)
  )
    throw new Error("便携版输出技能目录与源码目录重叠，请更换 --out-dir");
  // Reusing an output directory must also remove resources retired by this version.
  fs.rmSync(templatesTarget, { recursive: true, force: true });
  for (const [source, name] of resources)
    fs.cpSync(source, path.join(outDir, name), { recursive: true });
  fs.copyFileSync(sourceExe, targetPath);

  // 标记便携数据模式。
  fs.writeFileSync(
    path.join(outDir, "portable.flag"),
    "This file enables portable mode for AIO Hub."
  );

  console.log("\n✨ 便携版构建完成！");
  console.log(`📂 发布包位置: ${outDir}`);
  console.log(
    `💡 提示: 请一并复制整个便携版目录，运行 ${targetName} 后会在同级创建 data 目录。`
  );
} catch (error) {
  console.error("❌ 构建失败:", error);
  process.exit(1);
}
