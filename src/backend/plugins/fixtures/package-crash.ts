// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
// A separate Bun process interrupted at real filesystem publication boundaries.
import fs from "node:fs/promises";
import path from "node:path";
import { PluginPackageStore } from "../package-store";
const [root, boundary] = process.argv.slice(2);
const store = new PluginPackageStore(root, async () => {
  throw Error("Recycle failed");
});
await store.initialize();
const stage = path.join(root, ".plugin-install/package-next");
await fs.mkdir(stage, { recursive: true });
const old = JSON.parse(
  await fs.readFile(path.join(root, "plugins/fixture/manifest.json"), "utf8")
);
await fs.writeFile(
  path.join(stage, "manifest.json"),
  JSON.stringify({ ...old, version: "2" })
);
const rename = fs.rename.bind(fs);
async function pause() {
  console.log("boundary");
  await new Promise(() => {});
}
fs.rename = async (source, destination) => {
  const from = String(source),
    to = String(destination);
  if (
    boundary === "rollback" &&
    from.includes("package-removals") &&
    to.endsWith(path.join("plugins", "fixture"))
  )
    await pause();
  await rename(source, destination);
  if (
    (boundary === "backup" &&
      to.includes("package-backups") &&
      !to.endsWith(".json")) ||
    (boundary === "published" && from === stage) ||
    (boundary === "removal" && to.includes("package-removals"))
  )
    await pause();
};
const signal = new AbortController().signal;
if (["removal", "rollback"].includes(boundary))
  await store.remove("fixture", signal);
else await store.install("fixture", stage, signal);
throw Error("Expected process interruption");
