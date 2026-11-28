// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { afterEach, beforeEach, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { BackendServices } from "../../services";
import { createBackendToolsClient } from "../../../shared/runtime/tool-client";
import type {
  ToolArguments,
  ToolRuntimeRpc,
  ToolTaskSnapshot,
} from "../../../shared/runtime/tools";

let root: string, services: BackendServices;
let client: ReturnType<typeof createBackendToolsClient>;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aiohub-process-"));
  services = new BackendServices({ root });
  client = createBackendToolsClient({
    call<M extends keyof ToolRuntimeRpc>(
      method: M,
      payload: ToolRuntimeRpc[M]["params"]
    ) {
      return services.call(method, payload) as Promise<
        ToolRuntimeRpc[M]["result"]
      >;
    },
  });
});
afterEach(async () => {
  await services.shutdown();
  const relative = path.relative(path.resolve(os.tmpdir()), path.resolve(root));
  if (relative && !relative.startsWith("..") && !path.isAbsolute(relative))
    await fs.rm(root, { recursive: true, force: true });
});
async function until<T>(
  read: () => Promise<T>,
  matches: (value: T) => boolean,
  timeout = 8000
): Promise<T> {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await read();
    if (matches(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("Timed out waiting for a process observation");
}
const snapshot = async (id: string) => (await client.read(id)).snapshot;
const finished = (id: string) =>
  until(
    () => snapshot(id),
    (value) =>
      ["completed", "failed", "cancelled", "interrupted"].includes(value.status)
  );
async function pending(args: ToolArguments, method = "run") {
  const command = {
    operationId: crypto.randomUUID(),
    toolId: "process",
    method,
    args,
  };
  const receipt = await client.submit(command);
  const waiting = await until(
    () => snapshot(receipt.id),
    (value) => value.status === "waitingApproval" || value.status === "failed"
  );
  expect(waiting.status, JSON.stringify(waiting)).toBe("waitingApproval");
  return { command, waiting };
}
const approve = (task: ToolTaskSnapshot) =>
  client.resolveApproval({
    taskId: task.id,
    approvalId: task.approval!.id,
    decision: "approve",
  });

it("runs only after approval, preserves argv and artifacts, and excludes inherited credentials", async () => {
  const key = "AIO_PROCESS_TEST_SECRET";
  const previous = process.env[key];
  process.env[key] = "private-host-value";
  try {
    const argv = ["", "two words", 'a"b', "trailing\\", "中文🙂"];
    const script = `require('fs').writeFileSync('artifact.txt', 'retained');process.stdout.write(JSON.stringify({args:process.argv.slice(1),secret:process.env.${key}??null,cwd:process.cwd()}))`;
    const { command, waiting } = await pending({
      executable: process.execPath,
      args: ["-e", script, ...argv],
      approvalGranted: true,
    });
    expect(waiting.approval?.details).toMatchObject({
      access: "host",
      cwd: path.join(root, "workspace"),
    });
    expect(await client.listApprovals()).toHaveLength(1);
    await expect(fs.stat(path.join(root, "workspace"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(
      fs.readFile(path.join(root, "workspace/artifact.txt"))
    ).rejects.toMatchObject({ code: "ENOENT" });
    await approve(waiting);
    const result = await finished(waiting.id);
    expect(result.status, JSON.stringify(result)).toBe("completed");
    expect(result.result).toMatchObject({ exitCode: 0, truncated: false });
    const output = result.result as { stdout: string };
    expect(JSON.parse(output.stdout)).toEqual({
      args: argv,
      secret: null,
      cwd: path.join(root, "workspace"),
    });
    expect(
      await fs.readFile(path.join(root, "workspace/artifact.txt"), "utf8")
    ).toBe("retained");
    expect(await client.submit(command)).toMatchObject({
      id: waiting.id,
      status: "completed",
      result: result.result,
    });
  } finally {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  }
});
it("preserves Unicode through the Windows PowerShell native pipeline and returns the shell exit code", async () => {
  const { waiting } = await pending(
    {
      ...(process.platform === "win32" ? { shell: "powershell" } : {}),
      script:
        process.platform === "win32"
          ? `$line = '你好' | & '${process.execPath.replace(/'/g, "''")}' -e 'process.stdin.pipe(process.stdout)'; [Console]::Out.Write($line); [Console]::Error.Write('错误'); exit 7`
          : "printf '你好'; printf '错误' >&2; exit 7",
    },
    "shell"
  );
  await approve(waiting);
  const result = await finished(waiting.id);
  expect(result.status, JSON.stringify(result)).toBe("completed");
  expect(result.result).toMatchObject({
    stdout: "你好",
    stderr: "错误",
    exitCode: 7,
  });
});
it("caps combined output while continuing to drain the process to completion", async () => {
  const { waiting } = await pending({
    executable: process.execPath,
    args: [
      "-e",
      "process.stdout.write('x'.repeat(200000));process.stderr.write('y'.repeat(200000))",
    ],
    maxOutputBytes: 1024,
  });
  await approve(waiting);
  const result = await finished(waiting.id);
  expect(result.status, JSON.stringify(result)).toBe("completed");
  const output = result.result as {
    stdout: string;
    stderr: string;
    truncated: boolean;
    exitCode: number;
  };
  expect(output.truncated).toBe(true);
  expect(
    Buffer.byteLength(output.stdout) + Buffer.byteLength(output.stderr)
  ).toBe(1024);
  expect(output.exitCode).toBe(0);
});
it.each(["completion", "cancel", "timeout"] as const)(
  "reaps owned descendants on %s and retains timeout diagnostics",
  async (mode) => {
    const pidFile = path.join(root, "descendant.pid");
    const script = `const fs=require('fs');const child=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{detached:process.platform==='win32',stdio:'ignore'});child.unref();fs.writeFileSync(${JSON.stringify(pidFile)},String(child.pid));process.stdout.write('started');${mode === "completion" ? "" : "setInterval(()=>{},1000)"}`;
    const { waiting } = await pending({
      executable: process.execPath,
      args: ["-e", script],
      timeoutMs: mode === "timeout" ? 3500 : 15000,
    });
    await approve(waiting);
    const pidText = await until(
      () => fs.readFile(pidFile, "utf8").catch(() => ""),
      Boolean
    );
    const pid = Number(pidText);
    expect(Number.isSafeInteger(pid) && pid > 0).toBe(true);
    if (mode === "cancel") await client.cancel(waiting.id);
    const result = await finished(waiting.id);
    if (mode === "timeout")
      expect(result).toMatchObject({
        status: "failed",
        error: { code: "PROCESS_TIMEOUT" },
        result: { stdout: "started" },
      });
    else
      expect(result.status).toBe(
        mode === "completion" ? "completed" : "cancelled"
      );
    await services.shutdown();
    await until(
      async () => {
        try {
          process.kill(pid, 0);
          return true;
        } catch {
          return false;
        }
      },
      (alive) => !alive,
      2000
    );
  }
);

// Approval rejection must leave a missing default workspace untouched.
it("rejects a command without creating its default workspace", async () => {
  const { waiting } = await pending({
    executable: process.execPath,
    args: ["-e", "process.stdout.write('unexpected')"],
  });
  await client.resolveApproval({
    taskId: waiting.id,
    approvalId: waiting.approval!.id,
    decision: "deny",
  });
  const result = await finished(waiting.id);
  expect(result.status).toBe("failed");
  await expect(fs.stat(path.join(root, "workspace"))).rejects.toMatchObject({
    code: "ENOENT",
  });
});

// The approval observed an absent default workspace; a concurrent creator requires a fresh decision.
it("preserves a default workspace created during approval and requires a fresh command", async () => {
  const { waiting } = await pending({
    executable: process.execPath,
    args: ["-e", "require('fs').writeFileSync('never-run.txt','unexpected')"],
  });
  const workspace = path.join(root, "workspace");
  await fs.mkdir(workspace);
  await fs.writeFile(path.join(workspace, "foreign.txt"), "external");
  await approve(waiting);
  const result = await finished(waiting.id);
  expect(result).toMatchObject({
    status: "failed",
    error: { code: "FILE_PATH_CHANGED" },
  });
  expect(await fs.readFile(path.join(workspace, "foreign.txt"), "utf8")).toBe(
    "external"
  );
  await expect(
    fs.stat(path.join(workspace, "never-run.txt"))
  ).rejects.toMatchObject({ code: "ENOENT" });
});

it("rechecks an approved executable before preparing a missing default workspace", async () => {
  const executable = path.join(
    root,
    process.platform === "win32" ? "program.exe" : "program"
  );
  await fs.writeFile(executable, "initial program", { mode: 0o700 });
  const { waiting } = await pending({ executable, args: [] });
  await fs.appendFile(executable, " modified");
  await approve(waiting);
  expect(await finished(waiting.id)).toMatchObject({
    status: "failed",
    error: { code: "PROCESS_TARGET_CHANGED" },
  });
  await expect(fs.stat(path.join(root, "workspace"))).rejects.toMatchObject({
    code: "ENOENT",
  });
});
