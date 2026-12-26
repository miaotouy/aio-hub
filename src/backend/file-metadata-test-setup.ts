// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
/** Backend filesystem tests use the production metadata ABI, including on non-hardlink paths. */
export default async function setup(project: {
  config: { env: Record<string, string> };
}) {
  const root = path.resolve("native/knowledge-addon");
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      "bun",
      [
        path.resolve("scripts/native-build.ts"),
        "build",
        "--release",
        "--locked",
        "--manifest-path",
        path.join(root, "Cargo.toml"),
      ],
      { stdio: "inherit", windowsHide: true }
    );
    child.once("error", reject);
    child.once("exit", (code) =>
      code === 0 ? resolve() : reject(Error("文件元数据测试运行库构建失败"))
    );
  });
  const output = project.config.env.AIO_FILE_METADATA_RUNTIME_ROOT;
  await fs.mkdir(path.join(output, "native-runtime"), { recursive: true });
  const filename =
    process.platform === "win32"
      ? "aiohub_knowledge_addon.dll"
      : process.platform === "darwin"
        ? "libaiohub_knowledge_addon.dylib"
        : "libaiohub_knowledge_addon.so";
  await fs.copyFile(
    path.join(
      process.env.CARGO_TARGET_DIR
        ? path.resolve(process.env.CARGO_TARGET_DIR)
        : path.join(root, "target"),
      "release",
      filename
    ),
    path.join(output, "native-runtime/knowledge-addon.node")
  );
}
