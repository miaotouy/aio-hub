import { execFile } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { formatControlHandoff } from "../../src/services/agent-control/handoff";

// The copied command must preserve installed paths and window labels in a real shell.
it("runs a copied command outside the repository with literal path and window arguments", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "aio-handoff-"));
  try {
    const installed = path.join(root, "AIO Hub 用户's $runtime `files");
    const cwd = path.join(root, "working directory");
    await mkdir(installed);
    await mkdir(cwd);
    const script = path.join(installed, "aiohubctl.mjs");
    await writeFile(
      script,
      "console.log(JSON.stringify({args:process.argv.slice(2),cwd:process.cwd()}))",
      "utf8"
    );
    const windowLabel = "tool-chat-1";
    const windows = process.platform === "win32";
    const handoff = formatControlHandoff(
      {
        enabled: true,
        connected: true,
        devBuild: false,
        host: "tauri",
        pid: 12345,
        cli: {
          executable: process.execPath,
          script,
          shell: windows ? "powershell" : "posix",
        },
      },
      windowLabel
    );
    const command = handoff
      .split("\n")
      .find((line) => line.includes(" state --pid "))!;
    const { stdout } = await promisify(execFile)(
      windows ? "powershell.exe" : "/bin/sh",
      windows
        ? ["-NoProfile", "-NonInteractive", "-Command", command]
        : ["-c", command],
      { cwd, windowsHide: true, timeout: 10000 }
    );
    expect(JSON.parse(stdout.trim())).toEqual({
      args: ["state", "--pid", "12345", "--window", windowLabel],
      cwd,
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
