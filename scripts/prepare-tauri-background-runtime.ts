import path from "node:path";
import { fileURLToPath } from "node:url";
import { prepareBackgroundRuntime } from "./prepare-background-runtime";
import { prepareNativeContextRuntime } from "./prepare-context-runtime";
import { writeBundledTokenizerAssets } from "./vite/tokenizerAssetPlugin";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const output = path.join(root, ".tmp", "tauri-js-runtime");
const { bunVersion, target } = await prepareBackgroundRuntime({
  output,
});
await prepareNativeContextRuntime(output, target);
await writeBundledTokenizerAssets(path.join(output, "renderer"));
console.log(`Tauri Background Worker 已就绪 (Bun ${bunVersion}, ${target})`);
