import { prepareDistilleryRuntime } from "./prepare-distillery-runtime";
import { prepareNativePluginRuntime } from "./prepare-native-plugin-runtime";
import { installBunExecutable } from "./background-runtime-assets";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export async function prepareBackgroundRuntime(options: {
  output: string;
  target?: string;
  preferLocal?: boolean;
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

  await installBunExecutable({
    version: bunVersion,
    preferLocal: options.preferLocal,
    target,
    output,
    cache,
  });
  const { inputs } = await buildBackgroundWorkers(output);
  await prepareNativePluginRuntime(output, target);
  await prepareDistilleryRuntime(output);
  return { bunVersion, target, inputs };
}

export async function buildBackgroundWorkers(
  output: string
): Promise<{ inputs: string[]; changed: boolean }> {
  const worker = await Bun.build({
    entrypoints: [path.join(root, "src", "background-runtime", "worker.ts")],
    metafile: true,
    naming: "worker.cjs",
    format: "cjs",
    target: "bun",
    minify: true,
  });
  if (!worker.success)
    throw new AggregateError(worker.logs, "Background Worker 构建失败");

  const javascript = await Bun.build({
    entrypoints: [
      path.join(root, "src/background-runtime/javascript-plugin-worker.ts"),
    ],
    metafile: true,
    naming: "javascript-plugin-worker.cjs",
    format: "cjs",
    target: "bun",
    minify: true,
  });
  if (!javascript.success)
    throw new AggregateError(
      javascript.logs,
      "JavaScript 插件 Worker 构建失败"
    );

  const native = await Bun.build({
    entrypoints: [
      path.join(root, "src/background-runtime/native-plugin-worker.ts"),
    ],
    metafile: true,
    naming: "native-plugin-worker.cjs",
    format: "cjs",
    target: "bun",
    minify: true,
    plugins: [
      {
        name: "native-ffi-runtime",
        setup(build) {
          build.onResolve({ filter: /^koffi$/ }, () => ({
            path: "./native-runtime/koffi/index.cjs",
            external: true,
          }));
        },
      },
    ],
  });
  if (!native.success)
    throw new AggregateError(native.logs, "原生插件 Worker 构建失败");
  const php = await Bun.build({
    entrypoints: [
      path.join(root, "src/background-runtime/php-formatter-worker.ts"),
    ],
    metafile: true,
    naming: "php-formatter-worker.mjs",
    format: "esm",
    target: "bun",
    minify: true,
  });
  if (!php.success)
    throw new AggregateError(php.logs, "PHP 格式化 Worker 构建失败");
  const control = await Bun.build({
    entrypoints: [path.join(root, "scripts/agent-control/cli.ts")],
    metafile: true,
    naming: "aiohubctl.mjs",
    format: "esm",
    target: "bun",
    minify: true,
  });
  if (!control.success)
    throw new AggregateError(control.logs, "接管 CLI 构建失败");
  const results = [worker, javascript, native, php, control];
  // Publish only after all entrypoints compile, leaving the running backend intact on syntax errors.
  let changed = false;
  for (const result of results) {
    for (const artifact of result.outputs) {
      const filename = path.join(output, path.basename(artifact.path));
      const previous = Bun.file(filename);
      const bytes = Buffer.from(await artifact.arrayBuffer());
      if ((await previous.exists()) && bytes.equals(await previous.bytes()))
        continue;
      await Bun.write(filename, bytes);
      changed = true;
    }
  }
  const inputs = [
    ...new Set(
      results.flatMap((result) =>
        Object.keys(result.metafile!.inputs).map((input) =>
          path.resolve(root, input)
        )
      )
    ),
  ].filter((input) => !input.includes(path.sep + "node_modules" + path.sep));
  return { inputs, changed };
}
