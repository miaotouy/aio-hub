// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { execFileSync } from "node:child_process";
import {
  copyFile,
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

it("stages the GNU Koffi binary and replaces a runtime that also contains musl", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "aio-koffi-runtime-"));
  try {
    const koffiRoot = path.join(root, "node_modules/koffi");
    const nativeRoot = path.join(root, "node_modules/@koromix/koffi-linux-x64");
    for (const name of [
      "index.cjs",
      "package.json",
      "LICENSE.txt",
      "src/koffi/index.cjs",
      "src/koffi/src/static.cjs",
    ]) {
      const file = path.join(koffiRoot, name);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, "loader fixture");
    }
    await writeFile(
      path.join(koffiRoot, "package.json"),
      '{"main":"index.cjs"}'
    );
    await mkdir(nativeRoot, { recursive: true });
    await writeFile(path.join(nativeRoot, "index.js"), "// package entry");
    for (const abi of ["linux_x64", "musl_x64"]) {
      const directory = path.join(nativeRoot, abi);
      await mkdir(directory, { recursive: true });
      await writeFile(path.join(directory, "koffi.node"), abi);
    }
    const output = path.join(root, "output");
    const runtime = path.join(output, "native-runtime/koffi/build/koffi");
    await mkdir(path.join(runtime, "musl_x64"), { recursive: true });
    await writeFile(
      path.join(runtime, "musl_x64/koffi.node"),
      "previous build"
    );

    await copyFile(
      path.join(
        path.dirname(fileURLToPath(import.meta.url)),
        "prepare-native-plugin-runtime.ts"
      ),
      path.join(root, "prepare-native-plugin-runtime.ts")
    );
    execFileSync(
      "bun",
      [
        "-e",
        `
      import { prepareNativePluginRuntime } from "./prepare-native-plugin-runtime.ts";
      await prepareNativePluginRuntime("output", "x86_64-unknown-linux-gnu");
    `,
      ],
      { cwd: root, encoding: "utf8" }
    );

    expect(await readdir(runtime)).toEqual(["linux_x64"]);
    expect(
      await readFile(path.join(runtime, "linux_x64/koffi.node"), "utf8")
    ).toBe("linux_x64");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
