import { spawnSync } from "node:child_process";
import path from "node:path";

function findVisualStudioNinja() {
  const programFiles = process.env["ProgramFiles(x86)"];
  if (!programFiles) return;

  const vswhere = path.join(
    programFiles,
    "Microsoft Visual Studio/Installer/vswhere.exe"
  );
  const result = spawnSync(
    vswhere,
    [
      "-products",
      "*",
      "-find",
      "Common7\\IDE\\CommonExtensions\\Microsoft\\CMake\\Ninja\\ninja.exe",
      "-utf8",
    ],
    { encoding: "utf8", windowsHide: true }
  );
  if (result.status === 0) return result.stdout.trim().split(/\r?\n/, 1)[0];
}

function prepareTauriCmake(buildDirectory: string) {
  if (process.platform !== "win32") return;
  const generator = process.env.CMAKE_GENERATOR;
  if (generator && generator !== "Ninja") return;

  if (!Bun.which("ninja")) {
    const ninja = findVisualStudioNinja();
    if (!ninja) return;
    process.env.PATH = [path.dirname(ninja), process.env.PATH]
      .filter(Boolean)
      .join(path.delimiter);
  }
  process.env.CMAKE_GENERATOR = "Ninja";
  // Keep Ninja's CMake cache separate from regular Cargo/MSBuild invocations.
  process.env.CARGO_BUILD_BUILD_DIR ??= `{workspace-root}/target/${buildDirectory}`;
}

export function prepareTauriDev() {
  prepareTauriCmake("dev-ninja");
}

export function prepareTauriBuild() {
  prepareTauriCmake("build-ninja");
}

if (import.meta.main) {
  prepareTauriDev();
  const child = Bun.spawn(
    [process.execPath, "run", "tauri", "dev", ...process.argv.slice(2)],
    {
      env: process.env,
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    }
  );
  process.exit(await child.exited);
}
