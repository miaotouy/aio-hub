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
import { captureBuildLog } from "./build-log";

await captureBuildLog("portable");

// 1. 获取版本号与参数
const packageJson = JSON.parse(fs.readFileSync("package.json", "utf-8"));
const isLocal = process.argv.includes("--local");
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
  // 2. 构建便携版所需的 release EXE，跳过安装包生成
  console.log("📦 正在执行 Tauri Build...");
  const buildCmd = isLocal
    ? "bun run tauri:build --no-bundle --local"
    : "bun run tauri:build --no-bundle";
  execSync(buildCmd, { stdio: "inherit" });

  // 3. 定位生成的 exe
  const releaseDir = path.join(process.cwd(), "src-tauri", "target", "release");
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

  // 4. 准备输出目录 (放在 target/release/portable 下，避免被 Git 追踪)
  const outDir = path.join(releaseDir, "portable");
  if (!fs.existsSync(outDir)) {
    fs.mkdirSync(outDir, { recursive: true });
  }

  // 5. 复制并重命名
  const targetName = `${productName}-v${version}-Portable.exe`;
  const targetPath = path.join(outDir, targetName);

  console.log(`🚚 正在导出便携版到: ${targetPath}`);
  const runtimeTarget = path.join(outDir, "background-runtime");
  fs.cpSync(runtimeSource, runtimeTarget, { recursive: true });
  fs.copyFileSync(sourceExe, targetPath);

  // 6. 创建标识文件 (可选，但为了双重保险)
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
