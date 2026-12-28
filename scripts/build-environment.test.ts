// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";

// Observe the environment in the actual child. Bun on Windows can otherwise
// inherit the original process environment even after the launcher updates it.
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function launcher() {
  const cwd = realpathSync(mkdtempSync(path.join(os.tmpdir(), "aio build ")));
  dirs.push(cwd);
  writeFileSync(
    path.join(cwd, "package.json"),
    JSON.stringify({
      scripts: { tauri: "bun report.ts" },
    })
  );
  writeFileSync(
    path.join(cwd, "report.ts"),
    `
    const {CMAKE_GENERATOR, CARGO_BUILD_BUILD_DIR, JAVA_HOME} = process.env;
    console.log(JSON.stringify({CMAKE_GENERATOR, CARGO_BUILD_BUILD_DIR, JAVA_HOME}));
  `
  );
  const env = { ...process.env };
  delete env.CMAKE_GENERATOR;
  delete env.CARGO_BUILD_BUILD_DIR;
  function launch(script: string) {
    const output = execFileSync("bun", [path.resolve("scripts", script)], {
      cwd,
      env,
      encoding: "utf8",
      windowsHide: true,
      stdio: "pipe",
    });
    return JSON.parse(output.trim().split(/\r?\n/).at(-1)!);
  }
  return { cwd, env, launch };
}

it.runIf(process.platform === "win32")(
  "isolates Ninja builds and respects explicit Cargo and generator settings",
  () => {
    const { cwd, env, launch } = launcher();
    writeFileSync(path.join(cwd, "ninja.exe"), "");
    env.PATH = cwd + path.delimiter + env.PATH;
    expect(launch("tauri-dev.ts")).toMatchObject({
      CMAKE_GENERATOR: "Ninja",
      CARGO_BUILD_BUILD_DIR: "{workspace-root}/target/dev-ninja",
    });
    env.CMAKE_GENERATOR = "Visual Studio 17 2022";
    env.CARGO_BUILD_BUILD_DIR = "custom";
    expect(launch("tauri-dev.ts")).toMatchObject({
      CMAKE_GENERATOR: env.CMAKE_GENERATOR,
      CARGO_BUILD_BUILD_DIR: "custom",
    });
  }
);

it("uses JDK 17 when JAVA_HOME is too old and keeps an explicit compatible JDK", () => {
  const { cwd, env, launch } = launcher();
  const homes = [11, 25, 21, 17].map((version) => {
    const home = path.join(cwd, String(version));
    mkdirSync(path.join(home, "bin"), { recursive: true });
    writeFileSync(
      path.join(
        home,
        "bin",
        process.platform === "win32" ? "javac.exe" : "javac"
      ),
      ""
    );
    writeFileSync(path.join(home, "release"), `JAVA_VERSION="${version}.0.1"`);
    return home;
  });
  env.PATH = [...homes.map((home) => path.join(home, "bin")), env.PATH].join(
    path.delimiter
  );
  env.JAVA_HOME = homes[0];
  expect(launch("android-java.ts").JAVA_HOME).toBe(homes[3]);
  env.JAVA_HOME = homes[2];
  expect(launch("android-java.ts").JAVA_HOME).toBe(homes[2]);
});
