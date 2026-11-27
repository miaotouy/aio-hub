import path from "node:path";
import { fileURLToPath } from "node:url";
import { prepareBackgroundRuntime } from "./prepare-background-runtime";
import { prepareNativeContextRuntime } from "./prepare-context-runtime";
import { writeBundledTokenizerAssets } from "./vite/tokenizerAssetPlugin";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// A running development worker can lock its native modules on Windows.
const runtimeDirectory = process.argv.includes("--bundle")
  ? "tauri-js-runtime-bundle"
  : "tauri-js-runtime";
const output = path.join(root, ".tmp", runtimeDirectory);
const { bunVersion, target } = await prepareBackgroundRuntime({
  output,
});
await prepareNativeContextRuntime(output, "tauri", target);
await writeBundledTokenizerAssets(path.join(output, "renderer"));
console.log(`Tauri Background Worker 已就绪 (Bun ${bunVersion}, ${target})`);
