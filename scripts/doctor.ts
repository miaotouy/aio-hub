// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  nativeBuildDir,
  prepareNativeBuild,
  visualStudio,
} from "./native-build";
import { prepareAndroidJava } from "./android-java";

const env = process.env;
const windows = process.platform === "win32";
const isAndroid = process.argv.includes("--android");
const ok = (message: string) => console.log(`[正常] ${message}`);
const warn = (message: string) => console.warn(`[提示] ${message}`);
function fail(message: string) {
  console.error(`[异常] ${message}`);
  process.exitCode = 1;
}

function run(executable: string, ...args: string[]) {
  const result = spawnSync(executable, args, {
    env,
    encoding: "utf8",
    windowsHide: true,
    timeout: 10000,
  });
  if (result.status === 0) return (result.stdout || result.stderr).trim();
}

function tool(
  name: string,
  fix: string,
  executable = name,
  flag = "--version"
) {
  const version = run(executable, flag)?.split(/\r?\n/)[0];
  if (!version) fail(`${executable} 执行失败，请${fix}`);
  else ok(`${name} · ${version} · ${Bun.which(executable) || executable}`);
  return version;
}

function files(root: string, pattern: string) {
  if (!existsSync(root)) return [];
  return [...new Bun.Glob(pattern).scanSync({ cwd: root, onlyFiles: true })];
}

function checkCaches(dir: string | undefined) {
  const generator = env.CMAKE_GENERATOR;
  if (!dir || !generator) return;
  console.log(`生成器 ${generator}，Cargo 中间目录 ${dir}`);
  const roots = new Set(
    ["src-tauri", "native/knowledge-addon"].map((workspace) =>
      path.resolve(dir.replaceAll("{workspace-root}", workspace))
    )
  );
  for (const root of roots) {
    for (const relative of files(
      root,
      "{debug,release}/build/*/out/build/CMakeCache.txt"
    )) {
      const file = path.join(root, relative);
      const cache = readFileSync(file, "utf8");
      const saved = cache.match(/^CMAKE_GENERATOR:INTERNAL=(.+)$/m)?.[1];
      const program = cache.match(/^CMAKE_MAKE_PROGRAM:FILEPATH=(.+)$/m)?.[1];
      if (saved && saved !== generator)
        warn(
          `${file} 使用 ${saved}，请为 ${generator} 指定独立的 CARGO_BUILD_BUILD_DIR`
        );
      else if (program && path.isAbsolute(program) && !existsSync(program))
        warn(`${file} 记录的 ${program} 已失效，请在对应工作区重建该依赖`);
    }
  }
}

function desktop() {
  const customDir = env.CARGO_BUILD_BUILD_DIR;
  const tools = prepareNativeBuild("dev");
  tool(
    "cmake",
    "安装 CMake 或 Visual Studio 的 C++ CMake 工具",
    tools?.cmake || env.CMAKE || "cmake"
  );
  tool("nasm", "安装 NASM 并加入 PATH", "nasm", "-v");
  tool("clang", "安装 LLVM 并加入 PATH");
  if (!windows) return;
  const clang = Bun.which("clang");
  const lib = env.LIBCLANG_PATH || (clang && path.dirname(clang));
  if (
    lib &&
    existsSync(lib.endsWith(".dll") ? lib : path.join(lib, "libclang.dll"))
  )
    ok(`libclang · ${lib}`);
  else fail("请将 LIBCLANG_PATH 指向 LLVM 的 libclang.dll 所在目录");
  const vs = visualStudio(
    "-latest",
    "-requires",
    "Microsoft.VisualStudio.Component.VC.Tools.x86.x64",
    "-property",
    "installationPath"
  );
  if (vs) ok(`MSVC · ${vs}`);
  else warn("请用 Visual Studio Installer 确认已安装 C++ 桌面开发工具");
  const sdk =
    env.WindowsSdkDir ||
    path.join(env["ProgramFiles(x86)"] || "", "Windows Kits/10");
  const libs = files(sdk, `Lib/*/um/${process.arch}/kernel32.lib`);
  if (libs.length) ok(`Windows SDK · ${libs.join(", ")}`);
  else
    warn("未在常用目录找到 Windows SDK，请在 Visual Studio Installer 中核对");
  if (tools?.ninja) tool("Ninja", "修复 Ninja 安装", tools.ninja);
  else if (env.CMAKE_GENERATOR === "Ninja")
    fail("已指定 Ninja，请安装 Ninja 或 Visual Studio 的 C++ CMake 工具");
  else
    warn(
      `当前使用 ${env.CMAKE_GENERATOR || "默认生成器"}。遇到 MSB4175 时请安装 Ninja 并检查 CMAKE_GENERATOR`
    );
  checkCaches(env.CARGO_BUILD_BUILD_DIR);
  if (tools?.ninja && !customDir) checkCaches(nativeBuildDir("build"));
}

function android() {
  const home = prepareAndroidJava();
  if (home)
    tool(
      "Android JDK",
      "检查 JAVA_HOME",
      path.join(home, "bin", windows ? "javac.exe" : "javac")
    );
  else fail("请将 JAVA_HOME 指向 JDK 17，或把它的 bin 目录加入 PATH");
  const sdk = env.ANDROID_HOME || env.ANDROID_SDK_ROOT;
  const gradle = readFileSync(
    "mobile/src-tauri/gen/android/app/build.gradle.kts",
    "utf8"
  );
  const api = gradle.match(/compileSdk\s*=\s*(\d+)/)?.[1];
  if (
    sdk &&
    existsSync(path.join(sdk, `platforms/android-${api}/android.jar`)) &&
    files(sdk, windows ? "build-tools/*/aapt2.exe" : "build-tools/*/aapt2")
      .length
  )
    ok(`Android SDK ${api} 和 Build Tools · ${sdk}`);
  else
    fail(
      `请检查 ANDROID_HOME，并安装 Android SDK Platform ${api} 和 Build Tools`
    );
  const ndk = env.NDK_HOME;
  if (ndk && existsSync(path.join(ndk, "build/cmake/android.toolchain.cmake")))
    ok(`Android NDK · ${ndk}`);
  else fail("请将 NDK_HOME 指向已安装的 Android NDK 版本目录");
  const targets = run("rustup", "target", "list", "--installed")
    ?.split(/\s+/)
    .filter((t) => t.includes("android"));
  if (targets?.length) {
    ok(`Rust · ${targets.join(", ")}`);
    const missing = [
      "aarch64-linux-android",
      "armv7-linux-androideabi",
      "i686-linux-android",
      "x86_64-linux-android",
    ].filter((t) => !targets.includes(t));
    if (missing.length)
      warn(`如需构建全部 ABI，请运行 rustup target add ${missing.join(" ")}`);
  } else
    fail(
      "请用 rustup target add 安装 Android 目标，例如 aarch64-linux-android"
    );
}

const { packageManager } = await Bun.file("package.json").json();
if (`bun@${Bun.version}` === packageManager) ok(packageManager);
else warn(`Bun ${Bun.version}，仓库使用 ${packageManager}`);
const node = tool("node", "安装 Node.js 22.12+");
if (node && !Bun.semver.satisfies(node, ">=22.12.0"))
  warn("建议升级到 Node.js 22.12+");
tool("git", "安装 Git 并加入 PATH");
const rust = tool("rustc", "通过 rustup 安装 stable 工具链");
const manifest = isAndroid
  ? "mobile/src-tauri/Cargo.toml"
  : "src-tauri/Cargo.toml";
const minimum = readFileSync(manifest, "utf8").match(
  /^rust-version\s*=\s*"([^"]+)"/m
)?.[1];
if (
  rust &&
  minimum &&
  !Bun.semver.satisfies(rust.split(" ")[1], `>=${minimum}`)
)
  fail(
    `${manifest} 需要 Rust ${minimum} 或更高版本，请运行 rustup update stable`
  );
tool("cargo", "检查 Rust 工具链和 PATH");
for (const pkg of ["vite", "vitest", "@tauri-apps/cli"]) {
  if (!existsSync(`node_modules/${pkg}/package.json`))
    fail(`缺少 ${pkg}，请在仓库根目录执行 bun install`);
}
if (isAndroid) android();
else desktop();
