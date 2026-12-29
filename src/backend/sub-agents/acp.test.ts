// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { Writable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as processRunner from "../../background-runtime/host/process-runner";
import { AcpAgent, type AcpPermission } from "./acp";

afterEach(() => {
  vi.restoreAllMocks();
});

const permissionOptions = [
  { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
  { optionId: "reject-once", name: "Reject", kind: "reject_once" },
];

describe("DSH ACP connector", () => {
  it("uses the official profile, skips set_mode, and correlates approvals per active turn", async () => {
    const project = await mkdtemp(join(tmpdir(), "aio-dsh-acp-"));
    const agent = new AcpAgent("dsh");
    vi.spyOn(agent, "executable").mockResolvedValue("dsh");
    const methods: string[] = [];
    const decisions: AcpPermission[] = [];
    const responses: Array<{ id: number; result: unknown }> = [];
    const transport = vi
      .spyOn(processRunner, "runCapturedProcess")
      .mockImplementation(async (executable, args, options) => {
        expect(executable).toBe("dsh");
        expect(args).toEqual(["--profile", "acp"]);
        expect(options.env).toEqual({});
        const stdin = new Writable({
          write(bytes, _encoding, complete) {
            const message = JSON.parse(bytes.toString());
            if (!message.method) {
              responses.push(message);
              complete();
              return;
            }
            methods.push(message.method);
            const deliver = (frame: object) =>
              options.onStdoutChunk?.(
                Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...frame }) + "\n")
              );
            switch (message.method) {
              case "initialize":
                deliver({
                  id: message.id,
                  result: {
                    protocolVersion: 1,
                    agentCapabilities: {
                      sessionCapabilities: { list: {}, resume: {} },
                    },
                  },
                });
                break;
              case "session/new":
                deliver({
                  id: message.id,
                  result: {
                    sessionId: "dsh-native-1",
                    configOptions: [
                      { id: "model", name: "Model", type: "select" },
                    ],
                  },
                });
                break;
              case "session/set_mode":
                complete(new Error("DSH must not receive session/set_mode"));
                return;
              case "session/prompt": {
                const update = (value: object) =>
                  deliver({
                    method: "session/update",
                    params: { sessionId: "dsh-native-1", update: value },
                  });
                update({
                  sessionUpdate: "tool_call",
                  toolCallId: "call-pwsh",
                  title: "pwsh",
                  kind: "other",
                  status: "in_progress",
                  rawInput: {
                    command: "Set-Content -Path out.txt -Value hi",
                    workdir: "sub",
                    justification: "write request",
                    sandbox_permissions: "workspace-write",
                  },
                });
                deliver({
                  id: 11,
                  method: "session/request_permission",
                  params: {
                    sessionId: "dsh-native-1",
                    toolCall: { toolCallId: "call-pwsh" },
                    options: permissionOptions,
                  },
                });
                update({
                  sessionUpdate: "tool_call",
                  toolCallId: "call-edit",
                  title: "edit",
                  kind: "other",
                  status: "in_progress",
                  rawInput: {
                    file_path: "notes.txt",
                    old_string: "old",
                    new_string: "new",
                  },
                });
                deliver({
                  id: 12,
                  method: "session/request_permission",
                  params: {
                    sessionId: "dsh-native-1",
                    toolCall: { toolCallId: "call-edit" },
                    options: permissionOptions,
                  },
                });
                update({
                  sessionUpdate: "tool_call",
                  toolCallId: "call-stale",
                  title: "read",
                  kind: "other",
                  status: "in_progress",
                  rawInput: { file_path: "old.txt" },
                });
                update({
                  sessionUpdate: "tool_call_update",
                  toolCallId: "call-stale",
                  status: "completed",
                  content: [],
                });
                deliver({
                  id: 14,
                  method: "session/request_permission",
                  params: {
                    sessionId: "dsh-native-1",
                    toolCall: { toolCallId: "call-stale" },
                    options: permissionOptions,
                  },
                });
                deliver({
                  id: 13,
                  method: "session/request_permission",
                  params: {
                    sessionId: "dsh-native-1",
                    toolCall: { toolCallId: "missing-call" },
                    options: permissionOptions,
                  },
                });
                setTimeout(() => {
                  deliver({
                    id: 11,
                    method: "session/request_permission",
                    params: {
                      sessionId: "dsh-native-1",
                      toolCall: { toolCallId: "call-pwsh" },
                      options: permissionOptions,
                    },
                  });
                }, 20);
                setTimeout(() => {
                  update({
                    sessionUpdate: "agent_message_chunk",
                    content: { type: "text", text: "done" },
                  });
                  deliver({
                    id: message.id,
                    result: { stopReason: "end_turn" },
                  });
                }, 60);
                break;
              }
              default:
                complete(new Error(`Unexpected ACP method ${message.method}`));
                return;
            }
            complete();
          },
        });
        return new Promise((resolveProcess, rejectProcess) => {
          stdin.once("finish", () =>
            resolveProcess({ exitCode: 0, stdout: "", stderr: "" })
          );
          stdin.once("error", rejectProcess);
          options.onStdin?.(stdin);
        });
      });
    try {
      const result = await agent.prompt({
        project,
        message: "Update the files",
        signal: new AbortController().signal,
        onSession: () => {},
        onReady: () => {},
        onText: () => {},
        onActivity: () => {},
        decide: async (details) => {
          decisions.push(details);
          return details.title === "pwsh" ? details.approve : details.deny;
        },
        ask: async () => undefined,
      });
      expect(result).toBe("done");
      expect(methods).toContain("session/new");
      expect(methods).toContain("session/prompt");
      expect(methods).not.toContain("session/set_mode");
      expect(decisions).toHaveLength(4);
      expect(decisions[0]).toMatchObject({
        kind: "execute",
        title: "pwsh",
        command: `工作目录：${resolve(project, "sub")}\n命令：Set-Content -Path out.txt -Value hi\n原生权限：workspace-write`,
        completePaths: false,
        completeDetails: true,
        approve: "allow-once",
        deny: "reject-once",
      });
      expect(decisions[1]).toMatchObject({
        kind: "edit",
        title: "edit",
        paths: [resolve(project, "notes.txt")],
        completePaths: true,
        completeDetails: true,
      });
      expect(decisions[1].change).toContain("old");
      expect(decisions[1].change).toContain("new");
      for (const details of [decisions[2], decisions[3]]) {
        expect(details).toMatchObject({
          title: "外部工具请求",
          paths: [],
          completePaths: false,
          completeDetails: false,
          approve: "allow-once",
          deny: "reject-once",
        });
        expect(details.command).toBeUndefined();
      }
      expect(responses.filter((item) => item.id === 11)).toEqual([
        expect.objectContaining({
          result: {
            outcome: { outcome: "selected", optionId: "allow-once" },
          },
        }),
      ]);
      expect(responses).toContainEqual(
        expect.objectContaining({
          id: 13,
          result: {
            outcome: { outcome: "selected", optionId: "reject-once" },
          },
        })
      );
    } finally {
      transport.mockRestore();
      await rm(project, { recursive: true, force: true });
    }
  });

  it("resumes the same native session without loading or setting mode", async () => {
    const project = await mkdtemp(join(tmpdir(), "aio-dsh-resume-"));
    const agent = new AcpAgent("dsh");
    vi.spyOn(agent, "executable").mockResolvedValue("dsh");
    const methods: string[] = [];
    const transport = vi
      .spyOn(processRunner, "runCapturedProcess")
      .mockImplementation(async (_executable, _args, options) => {
        const stdin = new Writable({
          write(bytes, _encoding, complete) {
            const message = JSON.parse(bytes.toString());
            if (!message.method) {
              complete();
              return;
            }
            methods.push(message.method);
            const deliver = (frame: object) =>
              options.onStdoutChunk?.(
                Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...frame }) + "\n")
              );
            switch (message.method) {
              case "initialize":
                deliver({
                  id: message.id,
                  result: {
                    protocolVersion: 1,
                    agentCapabilities: {
                      sessionCapabilities: { list: {}, resume: {} },
                    },
                  },
                });
                break;
              case "session/resume":
                expect(message.params).toMatchObject({
                  cwd: project,
                  mcpServers: [],
                  sessionId: "dsh-native-1",
                });
                deliver({ id: message.id, result: { configOptions: [] } });
                break;
              case "session/prompt":
                deliver({
                  method: "session/update",
                  params: {
                    sessionId: "dsh-native-1",
                    update: {
                      sessionUpdate: "agent_message_chunk",
                      content: { type: "text", text: "resumed" },
                    },
                  },
                });
                deliver({ id: message.id, result: { stopReason: "end_turn" } });
                break;
              default:
                complete(new Error(`Unexpected ACP method ${message.method}`));
                return;
            }
            complete();
          },
        });
        return new Promise((resolveProcess, rejectProcess) => {
          stdin.once("finish", () =>
            resolveProcess({ exitCode: 0, stdout: "", stderr: "" })
          );
          stdin.once("error", rejectProcess);
          options.onStdin?.(stdin);
        });
      });
    try {
      const ids: string[] = [];
      const result = await agent.prompt({
        project,
        sessionId: "dsh-native-1",
        message: "Continue",
        signal: new AbortController().signal,
        onSession: (id) => ids.push(id),
        onReady: () => {},
        onText: () => {},
        onActivity: () => {},
        decide: async () => undefined,
        ask: async () => undefined,
      });
      expect(result).toBe("resumed");
      expect(ids).toEqual([]);
      expect(methods).toContain("session/resume");
      expect(methods).not.toContain("session/new");
      expect(methods).not.toContain("session/load");
      expect(methods).not.toContain("session/set_mode");
    } finally {
      transport.mockRestore();
      await rm(project, { recursive: true, force: true });
    }
  });

  it("rejects an invalid npm shim without launching it", async () => {
    const prefix = await mkdtemp(join(tmpdir(), "aio-dsh-invalid-"));
    const shim = join(prefix, "dsh.cmd");
    await writeFile(shim, "@echo off\r\n");
    const agent = new AcpAgent("dsh");
    vi.spyOn(agent, "executable").mockResolvedValue(shim);
    const transport = vi.spyOn(processRunner, "runCapturedProcess");
    try {
      await expect(
        agent.prompt({
          project: prefix,
          message: "hello",
          signal: new AbortController().signal,
          onSession: () => {},
          onReady: () => {},
          onText: () => {},
          onActivity: () => {},
          decide: async () => undefined,
          ask: async () => undefined,
        })
      ).rejects.toMatchObject({
        code: "ACP_CLI_UNAVAILABLE",
        message: expect.stringContaining("DSH"),
      });
      expect(transport).not.toHaveBeenCalled();
    } finally {
      await rm(prefix, { recursive: true, force: true });
    }
  });

  it.runIf(process.platform === "win32")(
    "runs the npm DSH entry with the Node selected on PATH before the system fallback",
    async () => {
      const prefix = await mkdtemp(join(tmpdir(), "aio-dsh-npm-"));
      const shim = join(prefix, "dsh.cmd");
      const packageRoot = join(prefix, "node_modules", "@deepseek-ai", "dsh");
      const entry = join(packageRoot, "lib", "bin.js");
      await mkdir(join(packageRoot, "lib"), { recursive: true });
      await writeFile(shim, "@echo off\r\n");
      await writeFile(
        join(packageRoot, "package.json"),
        JSON.stringify({ name: "@deepseek-ai/dsh", bin: { dsh: "lib/bin.js" } })
      );
      await writeFile(
        entry,
        `const lines = require("node:readline").createInterface({ input: process.stdin });
        lines.on("line", line => {
          const { id, method } = JSON.parse(line);
          const send = frame => console.log(JSON.stringify({ jsonrpc: "2.0", ...frame }));
          if (method === "initialize") send({ id, result: { protocolVersion: 1 } });
          else if (method === "session/new") send({ id, result: { sessionId: "native" } });
          else if (method === "session/prompt") {
            send({ method: "session/update", params: { sessionId: "native", update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: process.argv.slice(2).join(" ") }
            } } });
            send({ id, result: { stopReason: "end_turn" } });
          } else send({ id, error: { code: -32601, message: "Unsupported" } });
        });`
      );
      await mkdir(join(prefix, "nodejs"));
      await writeFile(join(prefix, "nodejs", "node.exe"), "unusable fallback");
      vi.stubEnv("ProgramFiles", prefix);
      vi.stubEnv("USERPROFILE", prefix);
      vi.stubEnv("APPDATA", prefix);
      vi.stubEnv("PATH", [prefix, dirname(process.execPath)].join(delimiter));
      try {
        const reply = await new AcpAgent("dsh").prompt({
          project: prefix,
          message: "hello",
          signal: AbortSignal.timeout(8000),
          onSession: () => {},
          onReady: () => {},
          onText: () => {},
          onActivity: () => {},
          decide: async () => undefined,
          ask: async () => undefined,
        });
        expect(reply).toBe("--profile acp");
      } finally {
        vi.unstubAllEnvs();
        await rm(prefix, { recursive: true, force: true });
      }
    }
  );
});
