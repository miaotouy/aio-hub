import path from "node:path";
import { fileURLToPath } from "node:url";
import { prepareBackgroundRuntime } from "./prepare-background-runtime";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { bunVersion, target } = await prepareBackgroundRuntime({
  output: path.join(root, ".tmp", "tauri-js-runtime"),
});
console.log(`Tauri Background Worker 已就绪 (Bun ${bunVersion}, ${target})`);
