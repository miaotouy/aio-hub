// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Compile every host entrypoint before publishing any output. */
export async function compileElectronHost() {
  const results = [];
  for (const name of [
    "main",
    "preload",
    "window-automation-worker",
    "code-formatter-worker",
  ]) {
    const result = await Bun.build({
      entrypoints: [path.join(root, "electron", name + ".ts")],
      naming: name + ".cjs",
      format: "cjs",
      target: "node",
      external: ["electron"],
      sourcemap: "external",
      metafile: true,
    });
    if (!result.success)
      throw new AggregateError(result.logs, "Electron " + name + " 构建失败");
    results.push(result);
  }
  return {
    outputs: results.flatMap((result) => result.outputs),
    inputs: [
      ...new Set(
        results.flatMap((result) =>
          Object.keys(result.metafile!.inputs).map((input) =>
            path.resolve(root, input)
          )
        )
      ),
    ].filter((input) => !input.includes(path.sep + "node_modules" + path.sep)),
  };
}

export async function publishElectronHost(
  output: string,
  build: Awaited<ReturnType<typeof compileElectronHost>>
) {
  let changed = false;
  for (const artifact of build.outputs) {
    const filename = path.join(output, path.basename(artifact.path));
    const bytes = Buffer.from(await artifact.arrayBuffer());
    const previous = Bun.file(filename);
    if ((await previous.exists()) && bytes.equals(await previous.bytes()))
      continue;
    await Bun.write(filename, bytes);
    // Source maps can change after a comment edit without changing executable code.
    if (!filename.endsWith(".map")) changed = true;
  }
  return changed;
}
