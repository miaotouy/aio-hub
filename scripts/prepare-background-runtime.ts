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

  const javascript = await Bun.build({
    entrypoints: [
      path.join(root, "src/background-runtime/javascript-plugin-worker.ts"),
    ],
    outdir: output,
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
    outdir: output,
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
  await prepareNativePluginRuntime(output, target);
  await prepareDistilleryRuntime(output);
  return { bunVersion, target };
}
