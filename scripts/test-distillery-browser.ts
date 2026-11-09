// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import path from "node:path";
import { prepareLinuxDesktop } from "./dev-control/linux-environment";
prepareLinuxDesktop();
if (
  process.platform === "linux" &&
  !process.env.DISPLAY &&
  !process.env.WAYLAND_DISPLAY
)
  throw Error("原生浏览器验证需要显示服务，请在图形会话或虚拟显示服务中运行");
// Apply the same native construction policy used by installed desktop dependencies.
const setup = Bun.spawn(["bun", "scripts/setup-wry-patch.ts"], {
  stdin: "inherit",
  stdout: "inherit",
  stderr: "inherit",
});
if (await setup.exited) process.exit(setup.exitCode ?? 1);
// Compile the production native leaf before the test hook starts its runtime budget.
const native = Bun.spawn(
  [
    "cargo",
    "build",
    "--release",
    "--locked",
    "--manifest-path",
    "native/knowledge-addon/Cargo.toml",
  ],
  { stdin: "inherit", stdout: "inherit", stderr: "inherit" }
);
if (await native.exited) process.exit(native.exitCode ?? 1);
const build = Bun.spawn(
  [
    "cargo",
    "build",
    "--locked",
    "--manifest-path",
    "src-tauri/Cargo.toml",
    "--example",
    "managed_browser_probe",
  ],
  { stdin: "inherit", stdout: "inherit", stderr: "inherit" }
);
if (await build.exited) process.exit(build.exitCode ?? 1);
const target = process.env.CARGO_TARGET_DIR
  ? path.resolve(process.env.CARGO_TARGET_DIR)
  : path.resolve("src-tauri/target");
const binary = path.join(
  target,
  "debug/examples/managed_browser_probe" +
    (process.platform === "win32" ? ".exe" : "")
);
const tests = Bun.spawn(
  [
    "bun",
    "run",
    "test:backend-runtime",
    "src/backend/web-distillery/local.test.ts",
  ],
  {
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
    env: { ...process.env, AIO_TEST_TAURI_BROWSER: binary },
  }
);
process.exit(await tests.exited);
