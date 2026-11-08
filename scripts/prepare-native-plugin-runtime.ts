import path from "node:path";
import { createRequire } from "node:module";
import { mkdir, copyFile, cp } from "node:fs/promises";
/** Keep N-API outside the JS bundle and ship the target's locked Koffi runtime. */
export async function prepareNativePluginRuntime(
  output: string,
  target?: string
) {
  const platform = target
    ? target.includes("windows")
      ? "win32"
      : target.includes("darwin")
        ? "darwin"
        : "linux"
    : process.platform;
  const arch = target
    ? target.startsWith("aarch64")
      ? "arm64"
      : "x64"
    : process.arch;
  const require = createRequire(import.meta.url);
  const koffiRoot = path.dirname(require.resolve("koffi"));
  const destination = path.join(output, "native-runtime/koffi");
  for (const name of [
    "index.cjs",
    "package.json",
    "LICENSE.txt",
    "src/koffi/index.cjs",
    "src/koffi/src/static.cjs",
  ]) {
    await mkdir(path.dirname(path.join(destination, name)), {
      recursive: true,
    });
    await copyFile(path.join(koffiRoot, name), path.join(destination, name));
  }
  const binary = path.dirname(
    createRequire(require.resolve("koffi")).resolve(
      "@koromix/koffi-" + platform + "-" + arch
    )
  );
  await cp(binary, path.join(destination, "build/koffi"), { recursive: true });
}
