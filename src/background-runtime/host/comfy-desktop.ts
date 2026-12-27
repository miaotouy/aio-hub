// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { execFile, spawn } from "node:child_process";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import { promisify } from "node:util";

const windows = process.env.SystemRoot || "C:\\Windows";
const desktopExe = "Comfy Desktop.exe";

// Only fixed system queries. Neither the picker nor instance metadata supplies a launch path.
async function windowsLines(command: string, signal: AbortSignal) {
  const { stdout } = await promisify(execFile)(
    join(windows, "System32/WindowsPowerShell/v1.0/powershell.exe"),
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "[Console]::OutputEncoding=[Text.Encoding]::UTF8; " + command,
    ],
    { windowsHide: true, signal, timeout: 4000 }
  );
  return stdout.trim().split(/\r?\n/);
}

export async function fixedDrives(signal: AbortSignal) {
  if (process.platform !== "win32") return [];
  const drives = await windowsLines(
    "[IO.DriveInfo]::GetDrives() | Where-Object DriveType -eq Fixed | ForEach-Object Name",
    signal
  ).catch(() => []);
  return drives.filter((drive) => /^[a-z]:\\$/i.test(drive));
}

export async function desktopApplication(signal: AbortSignal) {
  if (process.platform === "darwin") {
    for (const dir of ["/Applications", join(homedir(), "Applications")]) {
      const app = join(dir, "Comfy Desktop.app");
      if (
        await stat(app).then(
          (s) => s.isDirectory(),
          () => false
        )
      )
        return app;
    }
    return;
  }
  if (process.platform !== "win32") return;
  const standard = join(
    process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"),
    "Programs",
    "ComfyUI",
    "Comfy Desktop",
    desktopExe
  );
  const exists = (file: string) =>
    stat(file).then(
      (s) => s.isFile(),
      () => false
    );
  if (await exists(standard)) return standard;
  const icons = await windowsLines(
    "Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' -ErrorAction SilentlyContinue | Where-Object Publisher -eq 'Comfy Org' | ForEach-Object DisplayIcon",
    signal
  ).catch(() => []);
  for (const icon of icons) {
    const file = icon.replace(/,\d+$/, "").replace(/^"|"$/g, "");
    if (
      isAbsolute(file) &&
      basename(file) === desktopExe &&
      (await exists(file))
    )
      return file;
  }
}

/** Ask the interactive desktop to open the installed app with its own environment. */
export async function openComfyDesktop(signal: AbortSignal) {
  signal.throwIfAborted();
  if (process.platform === "darwin") {
    await promisify(execFile)("/usr/bin/open", ["-a", "Comfy Desktop"], {
      signal,
    });
    return;
  }
  if (process.platform !== "win32") throw Error("Unsupported platform");
  const application = await desktopApplication(signal);
  if (!application) throw Error("Comfy Desktop not found");
  signal.throwIfAborted();
  // The Bun worker inherits a restricted environment. Explorer delegates to the
  // user's shell and exits independently of the app it opens.
  const explorer = join(windows, "explorer.exe");
  await new Promise<void>((resolve, reject) => {
    const child = spawn(explorer, [application], {
      windowsHide: true,
      stdio: "ignore",
      signal,
    });
    child.once("error", reject);
    // Explorer commonly exits with code 1 after a successful hand-off.
    child.once("exit", () => resolve());
  });
}
