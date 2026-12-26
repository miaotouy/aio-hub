// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";

function jdkVersion(home: string) {
  try {
    const bin = process.platform === "win32" ? "javac.exe" : "javac";
    if (!existsSync(path.join(home, "bin", bin))) return;
    const release = readFileSync(path.join(home, "release"), "utf8");
    return Number(release.match(/^JAVA_VERSION="(\d+)/m)?.[1]);
  } catch {
    return;
  }
}

// Android Gradle Plugin requires 17+, and Gradle 8.14 supports Java through 24.
export function prepareAndroidJava() {
  const configured = process.env.JAVA_HOME;
  const current = configured && jdkVersion(configured);
  if (current && current >= 17 && current <= 24) return configured;

  const javac = process.platform === "win32" ? "javac.exe" : "javac";
  let fallback: string | undefined;
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    let home: string;
    try {
      home = path.dirname(path.dirname(realpathSync(path.join(dir, javac))));
    } catch {
      continue;
    }
    const version = jdkVersion(home);
    if (!version || version < 17 || version > 24) continue;
    fallback ??= home;
    if (version === 17) {
      fallback = home;
      break;
    }
  }
  if (fallback) {
    process.env.JAVA_HOME = fallback;
    process.env.PATH =
      path.join(fallback, "bin") + path.delimiter + process.env.PATH;
    console.log(`[Android] 本次使用 JAVA_HOME=${fallback}`);
  }
  return fallback;
}

if (import.meta.main) {
  prepareAndroidJava();
  const child = Bun.spawn(
    [
      process.execPath,
      "run",
      "tauri",
      "android",
      "dev",
      ...process.argv.slice(2),
    ],
    { env: process.env, stdin: "inherit", stdout: "inherit", stderr: "inherit" }
  );
  process.exit(await child.exited);
}
