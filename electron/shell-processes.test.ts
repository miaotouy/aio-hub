// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ShellProcesses } from "./shell-processes";

const event = "shell:process:12345678-1234-1234-1234-123456789abc";
const events: { owner: number; payload: { type: string; payload: unknown } }[] =
  [];
let host: ShellProcesses;
beforeEach(() => {
  host = new ShellProcesses((owner, _event, payload) =>
    events.push({
      owner,
      payload: payload as (typeof events)[number]["payload"],
    })
  );
});
afterEach(() => {
  host.shutdown();
  events.length = 0;
});
describe("Electron shell processes", () => {
  it("rejects unregistered SDK sidecars before executing the named program", async () => {
    await expect(
      host.start(
        1,
        {
          program: process.execPath,
          sidecar: true,
          args: ["-e", 'process.stdout.write("unexpected")'],
        },
        true
      )
    ).rejects.toMatchObject({ code: "SIDECAR_NOT_REGISTERED" });
  });
  it("captures exact output, exit status, working directory and explicit environment", async () => {
    const result = await host.start(
      1,
      {
        program: process.execPath,
        args: [
          "-e",
          "process.stdout.write(process.cwd()+'|'+process.env.AIO_SHELL_TEST);process.stderr.write('中文');process.exitCode=7",
        ],
        options: {
          cwd: os.tmpdir(),
          env: { AIO_SHELL_TEST: "hello & spaces" },
        },
      },
      true
    );
    expect(result).toEqual({
      code: 7,
      signal: null,
      stdout: os.tmpdir() + "|hello & spaces",
      stderr: "中文",
    });
    await expect(
      host.start(
        1,
        { program: path.join(os.tmpdir(), "missing-aio-executable") },
        true
      )
    ).rejects.toThrow();
  });
  it("returns a live child, writes stdin, assembles utf8 lines and flushes trailing output", async () => {
    const pid = (await host.start(1, {
      program: process.execPath,
      args: [
        "-e",
        "process.stdin.once('data',d=>{const b=Buffer.from('中');process.stdout.write(b.subarray(0,1));setTimeout(()=>{process.stdout.write(b.subarray(1));process.stdout.write(d);process.stderr.write('tail');process.stdin.destroy();},20)})",
      ],
      event,
    })) as number;
    expect(pid).toBeGreaterThan(0);
    await expect(host.write(2, pid, "wrong")).rejects.toThrow("其他窗口");
    await host.write(1, pid, [10]);
    await expect
      .poll(() => events.some((e) => e.payload.type === "close"))
      .toBe(true);
    expect(events).toEqual(
      expect.arrayContaining([
        { owner: 1, payload: { type: "stdout", payload: "中" } },
        { owner: 1, payload: { type: "stderr", payload: "tail" } },
        {
          owner: 1,
          payload: { type: "close", payload: { code: 0, signal: null } },
        },
      ])
    );
  });
  it("kills only an owned child and revokes access on navigation without killing an editor", async () => {
    const pid = (await host.start(1, {
      program: process.execPath,
      args: ["-e", "setInterval(()=>{},100)"],
      event,
    })) as number;
    await expect(host.kill(2, pid)).rejects.toThrow();
    await host.kill(1, pid);
    await expect
      .poll(() => events.some((e) => e.payload.type === "close"))
      .toBe(true);
    const editor = (await host.start(1, {
      program: process.execPath,
      args: ["-e", "setTimeout(()=>{process.stdout.write('late');},250)"],
      event,
    })) as number;
    host.disposeOwner(1);
    events.length = 0;
    await expect(host.kill(1, editor)).rejects.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(events).toEqual([]);
  });
  it.runIf(process.platform === "win32")(
    "launches cmd editor paths and keeps shell metacharacters literal",
    async () => {
      const directory = await fs.mkdtemp(
        path.join(os.tmpdir(), "aio shell & editor-")
      );
      const program = path.join(directory, "code.cmd");
      try {
        await fs.writeFile(
          program,
          '@echo off\r\nnode -e "process.stdout.write(JSON.stringify(process.argv.slice(1)))" %*\r\n'
        );
        const args = [
          "project with spaces",
          "folder & other",
          "literal%PATH%!AIO!",
          "中文",
        ];
        const result = (await host.start(1, { program, args }, true)) as {
          code: number;
          stdout: string;
          stderr: string;
        };
        expect(result.code).toBe(0);
        expect(JSON.parse(result.stdout)).toEqual(args);
      } finally {
        await fs.rm(directory, { recursive: true, force: true });
      }
    }
  );
});
