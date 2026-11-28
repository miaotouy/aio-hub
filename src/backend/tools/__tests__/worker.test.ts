// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { textMessageParts } from "../../../shared/chat/content";
import type {
  PluginSettingsSnapshot,
  PluginStatesSnapshot,
  PluginRuntimeSnapshot,
} from "../../../shared/runtime/plugins";
import type { StartupSnapshot } from "../../../shared/runtime/startup";
import type { FileOperatorAuditSnapshot } from "../../../shared/file-operator/settings";
import type { AgentRepositoryRpc } from "../../../shared/runtime/agents";
import { it, expect } from "vitest";
import { spawn, execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createInterface } from "node:readline";
import { BACKGROUND_RUNTIME_PROTOCOL_VERSION } from "../../../background-runtime/protocol";
import type {
  ToolTaskSnapshot,
  ToolTaskRead,
  ToolTaskCommand,
  ToolRuntimeRpc,
} from "../../../shared/runtime/tools";
import { createBackendToolsClient } from "../../../shared/runtime/tool-client";
import { createFileTransferClient } from "../../../shared/file-operator/transfer-client";
const root = fileURLToPath(new URL("../../../../", import.meta.url));
async function worker(bundle: string, data: string) {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    AIO_BACKGROUND_DATA_DIR: data,
  };
  delete env.AIO_BACKGROUND_HOST;
  delete env.AIO_BACKGROUND_INITIALIZE;
  const child = spawn("bun", [bundle], {
    cwd: root,
    env,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString();
  });
  let resolveReady!: () => void, rejectReady!: (error: Error) => void;
  const ready = new Promise<void>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  const pending = new Map<
    string,
    { resolve(value: unknown): void; reject(error: Error): void }
  >();
  const closed = new Promise<void>((resolve) =>
    child.once("close", () => resolve())
  );
  child.once("error", rejectReady);
  child.once("close", (code) => {
    const error = new Error("Bun worker exited (" + code + "): " + stderr);
    rejectReady(error);
    for (const waiter of pending.values()) waiter.reject(error);
    pending.clear();
  });
  const lines = createInterface({ input: child.stdout });
  lines.on("line", (line) => {
    const frame = JSON.parse(line);
    if (frame.type === "ready") resolveReady();
    if (frame.type === "response") {
      const waiter = pending.get(frame.response.id);
      if (!waiter) return;
      pending.delete(frame.response.id);
      if (frame.response.ok) waiter.resolve(frame.response.result);
      else
        waiter.reject(
          Object.assign(new Error(frame.response.error.message), {
            code: frame.response.error.code,
          })
        );
    }
  });
  await ready;
  return {
    call<T>(method: string, payload?: unknown): Promise<T> {
      const id = crypto.randomUUID();
      const result = new Promise<T>((resolve, reject) =>
        pending.set(id, { resolve: (value) => resolve(value as T), reject })
      );
      child.stdin.write(
        JSON.stringify({
          id,
          protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
          method,
          payload,
        }) + "\n"
      );
      return result;
    },
    async crash() {
      child.kill("SIGKILL");
      await closed;
      lines.close();
    },
    async stop() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      child.stdin.write('{"type":"shutdown"}\n');
      const timer = setTimeout(() => child.kill(), 5000);
      try {
        await closed;
      } finally {
        clearTimeout(timer);
        lines.close();
      }
    },
  };
}
async function observe<T>(
  read: () => Promise<T>,
  matches: (value: T) => boolean,
  timeoutMs = 3000
) {
  let value: T | undefined;
  const deadline = performance.now() + timeoutMs;
  do {
    value = await read();
    if (matches(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 15));
  } while (performance.now() < deadline);
  throw new Error(
    "Worker observation did not settle: " + JSON.stringify(value)
  );
}
it("runs the packaged Bun tool owner and recovers its task receipt across process restarts", async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "aiohub-backend-"));
  const bundle = path.join(temp, "worker.cjs"),
    data = path.join(temp, "data");
  let running: Awaited<ReturnType<typeof worker>> | undefined;
  try {
    await promisify(execFile)(
      "bun",
      [
        "build",
        "src/background-runtime/worker.ts",
        "--target=bun",
        "--format=cjs",
        "--minify",
        "--outfile",
        bundle,
      ],
      { cwd: root, windowsHide: true }
    );
    const pluginDirectory = path.join(data, "plugins/plugin-fixture");
    await fs.mkdir(pluginDirectory, { recursive: true });
    await fs.writeFile(
      path.join(pluginDirectory, "manifest.json"),
      JSON.stringify({
        id: "plugin-fixture",
        name: "Plugin Fixture",
        version: "1.0.0",
        type: "javascript",
        main: "index.js",
        host: { appVersion: "*", apiVersion: 3 },
        settingsSchema: {
          version: "1",
          properties: {
            flag: { type: "boolean", default: true, label: "Flag" },
          },
        },
      })
    );
    running = await worker(bundle, data);
    const pluginBefore = await running.call<PluginSettingsSnapshot>(
      "plugins.readSettings",
      { id: "plugin-fixture" }
    );
    const pluginCommand = {
      id: "plugin-fixture",
      operationId: "save-plugin-fixture",
      expectedRevision: pluginBefore.revision,
      schemaRevision: pluginBefore.schemaRevision,
      values: { flag: false, privateState: { retained: true } },
    };
    await running.call("plugins.saveSettings", pluginCommand);
    const pluginStates = await running.call<PluginStatesSnapshot>(
      "plugins.readStates",
      null
    );
    await running.call("plugins.saveStates", {
      operationId: "disable-plugin-fixture",
      expectedRevision: pluginStates.revision,
      states: { "plugin-fixture": false },
    });
    const profileCommand = {
      operationId: "save-persona",
      expectedRevision: null,
      profile: {
        id: "persona",
        name: "Persona",
        content: "Backend persona",
        createdAt: "2026-11-07",
        regexConfig: { presets: [] },
      },
    };
    await running.call("userProfiles.save", profileCommand);
    await expect(
      running.call("userProfiles.save", {
        ...profileCommand,
        operationId: "stale-persona",
      })
    ).rejects.toMatchObject({ code: "USER_PROFILE_REVISION_CONFLICT" });
    await running.call("userProfiles.markUsed", {
      id: "persona",
      operationId: "used-persona",
    });
    // Strict host IPC requires a JSON payload field, including parameterless queries.
    const client = createBackendToolsClient({
      call<M extends keyof ToolRuntimeRpc>(
        method: M,
        payload: ToolRuntimeRpc[M]["params"]
      ) {
        const frame = JSON.parse(JSON.stringify({ method, payload }));
        if (!Object.prototype.hasOwnProperty.call(frame, "payload"))
          throw new Error("Missing IPC payload");
        return running!.call<ToolRuntimeRpc[M]["result"]>(
          method,
          frame.payload
        );
      },
    });
    expect((await client.list()).map((tool) => tool.id)).toEqual([
      "branch-exports",
      "session-exports",
      "chat-outputs",
      "session-transfers",
      "quick-action-transfers",
      "agent-asset-descriptions",
      "agent-assets",
      "agent-imports",
      "agent-copies",
      "agent-preset-assets",
      "agent-exports",
      "process",
      "web-distillery",
      "aio-plugin-manager",
      "aio-plugin-ocr",
      "aio-file-operator",
      "web-canvas",
      "vcp-connector",
    ]);
    expect(await client.listTasks()).toEqual([]);
    expect(await client.getSettings()).toEqual({ revision: 0, tools: {} });
    const probe = path.join(data, "workspace", "worker-probe.txt");
    await fs.mkdir(path.dirname(probe), { recursive: true });
    await fs.writeFile(probe, "hello backend");
    const command = {
      operationId: crypto.randomUUID(),
      toolId: "aio-file-operator",
      method: "read_file",
      args: { path: probe },
    };
    const receipt = await running.call<ToolTaskSnapshot>(
      "tools.submit",
      command
    );
    let result: ToolTaskRead | undefined;
    for (let attempt = 0; attempt < 100; attempt++) {
      // Each RPC is a new observer; no renderer-held callback drives execution.
      result = await running.call<ToolTaskRead>("tools.getTask", {
        taskId: receipt.id,
      });
      if (result.snapshot.status === "completed") break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(result?.snapshot).toMatchObject({
      status: "completed",
      result: { success: true, data: { content: "hello backend" } },
    });
    await client.cancelAndDrain(receipt.id);
    const clearedResult = await client.clearTaskResult(receipt.id);
    expect(clearedResult.resultClearedAt).toEqual(expect.any(Number));
    expect(clearedResult.result).toBeUndefined();
    const filename = path.join(data, "workspace", "worker-notes.txt");
    const fileCommand = {
      operationId: "durable-file-append",
      toolId: "aio-file-operator",
      method: "append_file",
      args: { path: filename, content: "accepted once\n" },
    };
    const fileReceipt = await client.submit(fileCommand);
    const fileResult = await observe(
      () => client.read(fileReceipt.id),
      (value) => ["completed", "failed"].includes(value.snapshot.status)
    );
    expect(fileResult.snapshot).toMatchObject({
      status: "completed",
      result: { success: true },
    });
    expect(await fs.readFile(filename, "utf8")).toBe("accepted once\n");
    const legacyFile = path.join(data, "aio-file-operator/audit-logs.json");
    const legacyBytes = JSON.stringify({
      logs: [
        {
          timestamp: 1,
          method: "readFile",
          params: { path: filename },
          result: {
            success: true,
            message: "old private body",
            data: "historical result",
          },
        },
      ],
    });
    await fs.mkdir(path.dirname(legacyFile), { recursive: true });
    await fs.writeFile(legacyFile, legacyBytes);
    const fileAudit = await running.call<FileOperatorAuditSnapshot>(
      "fileOperator.readAudit",
      null
    );
    expect(
      fileAudit.entries.filter((entry) => entry.params?.路径 !== probe)
    ).toEqual([
      {
        timestamp: 1,
        method: "读取文件",
        params: { 路径: filename },
        result: { success: true, message: "操作已完成" },
      },
      {
        timestamp: fileResult.snapshot.updatedAt,
        method: "追加内容到文件",
        params: { 路径: filename, 内容字节数: 14, 文件字节数: 14 },
        result: { success: true, message: "操作已完成" },
      },
    ]);
    const startup = (await running.call<StartupSnapshot>("startup.read", null))
      .tasks[0];
    await running.call("startup.setEnabled", {
      id: startup.id,
      operationId: crypto.randomUUID(),
      expectedRevision: startup.revision,
      enabled: true,
    });
    await running.stop();
    running = await worker(bundle, data);
    await expect(
      running.call("plugins.saveSettings", pluginCommand)
    ).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
    expect(
      await running.call("plugins.readSettings", { id: pluginCommand.id })
    ).toMatchObject({
      values: { flag: false, privateState: { retained: true } },
    });
    expect(await running.call("plugins.readStates", null)).toMatchObject({
      enabledStates: { "plugin-fixture": false },
    });
    expect(
      (
        await observe(
          () => running!.call<StartupSnapshot>("startup.read", null),
          (v) => v.tasks[0].state.consecutiveFailures === 1
        )
      ).tasks[0].execution?.status
    ).toBe("failed");
    expect(await client.submit(command)).toEqual(clearedResult);
    expect(await client.submit(fileCommand)).toMatchObject({
      id: fileReceipt.id,
      status: "completed",
    });
    expect(await fs.readFile(filename, "utf8")).toBe("accepted once\n");
    expect(await running.call("fileOperator.readAudit", null)).toEqual(
      fileAudit
    );
    await running.call("fileOperator.clearAudit", {
      operationId: "clear-file-audit",
      expectedAuditRevision: fileAudit.revision,
    });
    expect(
      (
        await running.call<FileOperatorAuditSnapshot>(
          "fileOperator.readAudit",
          null
        )
      ).entries
    ).toEqual([]);
    expect(await fs.readFile(legacyFile, "utf8")).toBe(legacyBytes);
    await running.stop();
    running = await worker(bundle, data);
    expect(
      (
        await observe(
          () => running!.call<StartupSnapshot>("startup.read", null),
          (v) => v.tasks[0].state.consecutiveFailures === 2
        )
      ).tasks[0].state.enabled
    ).toBe(true);
    expect(
      (
        await running.call<FileOperatorAuditSnapshot>(
          "fileOperator.readAudit",
          null
        )
      ).entries
    ).toEqual([]);
    expect((await client.read(fileReceipt.id)).snapshot.status).toBe(
      "completed"
    );
    const transfer = createFileTransferClient(
      { call: (method, params) => running!.call(method, params) },
      client
    );
    const transferred = await transfer.read({
      operationId: "worker-file-transfer",
      path: filename,
      source: {
        type: "vcp",
        serverId: "wss://fixture.invalid/ws",
        requestId: "worker-file",
      },
    });
    expect(Buffer.from(transferred.fileData, "base64").toString()).toBe(
      "accepted once\n"
    );
    expect(transferred.size).toBe(14);
    const vcpRequest = {
      toolId: "aio_file_operator",
      method: "append_file",
      args: { path: filename, content: "distributed once\n" },
      source: {
        serverId: "wss://fixture.invalid/ws?private=hidden",
        requestId: "worker-vcp",
      },
    };
    const vcpReceipt = await running.call<ToolTaskSnapshot>(
      "vcpTools.submit",
      vcpRequest
    );
    expect(await client.waitForTask(vcpReceipt.id)).toMatchObject({
      status: "completed",
      caller: "vcp",
      source: {
        kind: "vcp",
        server: "wss://fixture.invalid",
        requestId: "worker-vcp",
      },
    });
    expect(
      (await running.call<ToolTaskSnapshot>("vcpTools.submit", vcpRequest)).id
    ).toBe(vcpReceipt.id);
    expect(await fs.readFile(filename, "utf8")).toBe(
      "accepted once\ndistributed once\n"
    );
    expect(
      await running.call("userProfiles.save", profileCommand)
    ).toMatchObject({ revision: 1 });
    expect(
      await running.call("userProfiles.get", { id: "persona" })
    ).toMatchObject({
      content: "Backend persona",
      repositoryRevision: 1,
      lastUsedAt: expect.any(String),
    });
    const replay = await running.call<ToolTaskSnapshot>(
      "tools.submit",
      command
    );
    expect(replay).toEqual(clearedResult);
    await expect(
      running.call("tools.submit", { ...command, args: { text: "{}" } })
    ).rejects.toMatchObject({ code: "OPERATION_CONFLICT" });
    const jsonFile = path.join(temp, "中文 记录.json");
    await fs.writeFile(jsonFile, '{"备注":"原值","保留":1}');
    const script = `const file = Bun.file("中文 记录.json");
const record: { 备注: string } = await file.json();
record.备注 = "Bun 后台🙂";
await Bun.write(file, JSON.stringify(record));
process.stdout.write(record.备注);`;
    const quick = await client.submit({
      operationId: "quick-process",
      toolId: "process",
      method: "run_js",
      args: { script, cwd: temp },
    });
    const quickPending = await observe(
      () => client.read(quick.id),
      (value) => value.snapshot.status === "waitingApproval"
    );
    expect(quickPending.snapshot.approval?.details).toMatchObject({ script });
    expect(JSON.parse(await fs.readFile(jsonFile, "utf8")).备注).toBe("原值");
    await client.resolveApproval({
      taskId: quick.id,
      approvalId: quickPending.snapshot.approval!.id,
      decision: "approve",
    });
    const quickResult = await observe(
      () => client.read(quick.id),
      (value) => ["completed", "failed"].includes(value.snapshot.status)
    );
    expect(
      quickResult.snapshot,
      JSON.stringify(quickResult.snapshot)
    ).toMatchObject({
      status: "completed",
      result: { stdout: "Bun 后台🙂", exitCode: 0 },
    });

    expect(JSON.parse(await fs.readFile(jsonFile, "utf8"))).toEqual({
      备注: "Bun 后台🙂",
      保留: 1,
    });
    const pidFile = path.join(temp, "owned.pid");
    const activeCommand = {
      operationId: "active-process",
      toolId: "process",
      method: "run",
      args: {
        executable: process.execPath,
        args: [
          "-e",
          `require('fs').writeFileSync(${JSON.stringify(pidFile)},String(process.pid));setInterval(()=>{},1000)`,
        ],
      },
    };
    const active = await client.submit(activeCommand);
    const activePending = await observe(
      () => client.read(active.id),
      (value) => value.snapshot.status === "waitingApproval"
    );
    await client.resolveApproval({
      taskId: active.id,
      approvalId: activePending.snapshot.approval!.id,
      decision: "approve",
    });
    const pid = Number(
      await observe(() => fs.readFile(pidFile, "utf8").catch(() => ""), Boolean)
    );
    expect(Number.isSafeInteger(pid) && pid > 0).toBe(true);
    const awaiting = await client.submit({
      ...activeCommand,
      operationId: "pending-process",
    });
    const awaitingPending = await observe(
      () => client.read(awaiting.id),
      (value) => value.snapshot.status === "waitingApproval"
    );
    expect(await client.listApprovals()).toHaveLength(1);
    await running.crash();
    await observe(
      async () => {
        try {
          process.kill(pid, 0);
          return true;
        } catch {
          return false;
        }
      },
      (alive) => !alive
    );
    running = await worker(bundle, data);
    expect(await client.submit(activeCommand)).toMatchObject({
      id: active.id,
      status: "interrupted",
    });
    expect((await client.read(awaiting.id)).snapshot).toMatchObject({
      status: "interrupted",
      approval: { status: "expired" },
    });
    expect(await client.listApprovals()).toEqual([]);
    await expect(
      client.resolveApproval({
        taskId: awaiting.id,
        approvalId: awaitingPending.snapshot.approval!.id,
        decision: "approve",
      })
    ).rejects.toMatchObject({ code: "APPROVAL_CONFLICT" });
  } finally {
    await running?.stop();
    const relative = path.relative(
      path.resolve(os.tmpdir()),
      path.resolve(temp)
    );
    if (relative && !relative.startsWith("..") && !path.isAbsolute(relative))
      await fs.rm(temp, { recursive: true, force: true });
  }
}, 20000);

it("persists versioned Agent RPC writes and retries across a packaged Bun restart", async () => {
  const { createAgentRepositoryClient } =
    await import("../../../shared/runtime/agents");
  const { DEFAULT_AGENT_EXTENSION_CONFIG, DEFAULT_TOOL_CALL_CONFIG } =
    await import("../../../shared/agents/types");
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "aiohub-agent-worker-"));
  const bundle = path.join(temp, "worker.cjs"),
    data = path.join(temp, "data");
  let running: Awaited<ReturnType<typeof worker>> | undefined;
  try {
    await promisify(execFile)(
      "bun",
      [
        "build",
        "src/background-runtime/worker.ts",
        "--target=bun",
        "--format=cjs",
        "--minify",
        "--outfile",
        bundle,
      ],
      { cwd: root, windowsHide: true }
    );
    running = await worker(bundle, data);
    const client = createAgentRepositoryClient({
      call<M extends keyof AgentRepositoryRpc>(
        method: M,
        payload: AgentRepositoryRpc[M]["params"]
      ) {
        const frame = JSON.parse(JSON.stringify({ method, payload }));
        if (!("payload" in frame)) throw new Error("Missing IPC payload");
        return running!.call<AgentRepositoryRpc[M]["result"]>(
          method,
          frame.payload
        );
      },
    });
    expect(await client.list()).toEqual({
      agents: [],
      indexedCount: 0,
      issues: [],
    });
    const command = {
      operationId: crypto.randomUUID(),
      expectedRevision: null,
      agent: {
        id: "agent-worker",
        name: "后台 Agent",
        profileId: "profile",
        modelId: "model",
        createdAt: "2026-11-07",
        parameters: {},
        presetMessages: [],
        greetings: [],
        toolCallConfig: structuredClone(DEFAULT_TOOL_CALL_CONFIG),
        extensionConfig: structuredClone(DEFAULT_AGENT_EXTENSION_CONFIG),
      },
    };
    command.agent.toolCallConfig = {
      ...command.agent.toolCallConfig,
      enabled: true,
      defaultToolEnabled: true,
      defaultAutoApprove: true,
    };
    const receipt = await client.save(command);
    const toolClient = createBackendToolsClient({
      async call<M extends keyof ToolRuntimeRpc>(
        method: M,
        payload: ToolRuntimeRpc[M]["params"]
      ) {
        return running!.call<ToolRuntimeRpc[M]["result"]>(
          method,
          JSON.parse(JSON.stringify(payload))
        );
      },
    });
    const description = await toolClient.describeAgent({
      agent: { id: command.agent.id, expectedRevision: receipt.revision },
      kind: "definitions",
      includeToolIds: ["aio-file-operator"],
    });
    expect(description.agent).toEqual({
      id: command.agent.id,
      revision: receipt.revision,
    });
    expect(description.text).toContain("command:「始」read_file「末」");

    const workspace = path.join(data, "workspace");
    await fs.mkdir(workspace, { recursive: true });
    const invocation = {
      operationId: "saved-agent-worker-tool",
      toolId: "aio-file-operator",
      method: "list_directory",
      args: { path: workspace },
      agent: { id: command.agent.id, expectedRevision: receipt.revision },
    };
    const acceptedTask = await toolClient.submitAgent(invocation);
    const taskOutcome = await toolClient.waitForTask(acceptedTask.id);
    expect(taskOutcome, JSON.stringify(taskOutcome)).toMatchObject({
      status: "completed",
      agent: { id: command.agent.id, revision: receipt.revision },
    });
    await running.stop();
    running = await worker(bundle, data);
    expect(await client.save(command)).toEqual(receipt);
    expect(await client.get(command.agent.id)).toMatchObject({
      name: "后台 Agent",
      repositoryRevision: receipt.revision,
    });
    await expect(
      client.save({ ...command, operationId: crypto.randomUUID() })
    ).rejects.toMatchObject({ code: "AGENT_REVISION_CONFLICT" });
    await client.delete({
      id: command.agent.id,
      operationId: crypto.randomUUID(),
      expectedRevision: receipt.revision,
    });
    await running.stop();
    running = await worker(bundle, data);
    expect(await toolClient.submitAgent(invocation)).toMatchObject({
      id: acceptedTask.id,
      status: "completed",
    });
    await expect(
      toolClient.submitAgent({
        ...invocation,
        operationId: "deleted-agent-new-tool",
      })
    ).rejects.toMatchObject({ code: "AGENT_NOT_FOUND" });
  } finally {
    await running?.stop();
    await fs.rm(temp, { recursive: true, force: true });
  }
}, 20000);

// Covers the actual bundled bun:sqlite path, durable receipts and a full tree
// larger than the former 8 MiB IPC frame cap.
it("keeps accepted session trees, paired backups and receipts across a packaged Bun restart", async () => {
  const { createSessionRepositoryClient } =
    await import("../../../shared/runtime/sessions");
  type Rpc = import("../../../shared/runtime/sessions").SessionRepositoryRpc;
  const temp = await fs.mkdtemp(
    path.join(os.tmpdir(), "aiohub-session-worker-")
  );
  const bundle = path.join(temp, "worker.cjs"),
    data = path.join(temp, "data");
  let running: Awaited<ReturnType<typeof worker>> | undefined;
  try {
    await promisify(execFile)(
      "bun",
      [
        "build",
        "src/background-runtime/worker.ts",
        "--target=bun",
        "--format=cjs",
        "--minify",
        "--outfile",
        bundle,
      ],
      { cwd: root, windowsHide: true }
    );
    running = await worker(bundle, data);
    const client = createSessionRepositoryClient({
      call<M extends keyof Rpc>(method: M, payload: Rpc[M]["params"]) {
        return running!.call<Rpc[M]["result"]>(method, payload);
      },
    });
    const command = {
      operationId: "large-session-worker",
      expectedRevision: null,
      session: {
        id: "worker-session",
        name: "Worker tree",
        createdAt: "2026-11-07",
        updatedAt: "2026-11-07",
        messageCount: 0,
        rootNodeId: "root",
        activeLeafId: "root",
        history: [],
        historyIndex: -1,
        nodes: {
          root: {
            id: "root",
            parentId: null,
            childrenIds: [],
            role: "system" as const,
            status: "complete" as const,
            content: textMessageParts("字".repeat(3 * 1024 * 1024)),
          },
        },
      },
    };
    const receipt = await client.save(command);
    await client.prepareSnapshotCapture(command.session.id);
    await client.clearSnapshots(command.session.id);
    const diagnostics = await client.readSnapshots(command.session.id);
    const task = await running.call<ToolTaskSnapshot>("tools.submit", {
      operationId: "paired-backup-pending-process",
      toolId: "process",
      method: "run",
      args: { executable: process.execPath, args: ["-e", "process.exit(0)"] },
    });
    await observe(
      () => running!.call<ToolTaskRead>("tools.getTask", { taskId: task.id }),
      (value) => value.snapshot.status === "waitingApproval"
    );
    const snapshot = await running.call<
      import("../../../shared/runtime/repository-archive").RepositorySnapshot
    >("repositories.export", { id: crypto.randomUUID() });
    const { DatabaseSync } = await import("node:sqlite");
    const sessionBackup = new DatabaseSync(snapshot.sessions, {
      readOnly: true,
    });
    const toolBackup = new DatabaseSync(snapshot.tools, { readOnly: true });
    try {
      expect(
        JSON.parse(
          String(
            sessionBackup
              .prepare("SELECT document_json FROM sessions WHERE id=?")
              .get(command.session.id)?.document_json
          )
        ).nodes.root.content
      ).toEqual(command.session.nodes.root.content);
      const savedTask = toolBackup
        .prepare("SELECT snapshot_json FROM tool_tasks WHERE id=?")
        .get(task.id);
      expect(JSON.parse(String(savedTask?.snapshot_json))).toMatchObject({
        id: task.id,
        operationId: "paired-backup-pending-process",
        status: "waitingApproval",
        approval: { status: "pending" },
      });
    } finally {
      sessionBackup.close();
      toolBackup.close();
    }
    const restoredData = path.join(temp, "restored");
    const operationId = crypto.randomUUID();
    const restoration = {
      operationId,
      sessions: `llm-chat/session-transfer/${operationId}.sqlite`,
      tools: `backend/tool-transfer/${operationId}.sqlite`,
      merge: false,
    };
    for (const [from, relative] of [
      [snapshot.sessions, restoration.sessions],
      [snapshot.tools, restoration.tools],
    ]) {
      await fs.mkdir(path.dirname(path.join(restoredData, relative)), {
        recursive: true,
      });
      await fs.copyFile(from, path.join(restoredData, relative));
    }
    let restored = await worker(bundle, restoredData);
    try {
      const receipt = await restored.call("repositories.import", restoration);
      expect(receipt).toEqual({ sessionCount: 1, taskCount: 1 });
      expect(
        await restored.call("tools.getTask", { taskId: task.id })
      ).toMatchObject({
        snapshot: {
          id: task.id,
          status: "interrupted",
          approval: { status: "expired" },
        },
      });
      expect(
        await restored.call("sessions.get", { id: command.session.id })
      ).toMatchObject({
        detail: {
          nodes: { root: { content: command.session.nodes.root.content } },
        },
      });
      for (const relative of [restoration.sessions, restoration.tools])
        await fs.unlink(path.join(restoredData, relative));
      await restored.stop();
      restored = await worker(bundle, restoredData);
      expect(await restored.call("repositories.import", restoration)).toEqual(
        receipt
      );
      expect(
        await restored.call("tools.getTask", { taskId: task.id })
      ).toMatchObject({ snapshot: { status: "interrupted" } });
    } finally {
      await restored.stop();
    }
    await running.call("repositories.release", { id: snapshot.id });
    await expect(fs.stat(snapshot.sessions)).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(fs.stat(snapshot.tools)).rejects.toMatchObject({
      code: "ENOENT",
    });
    await running.call("tools.cancelAndDrain", { taskId: task.id });
    const abandoned = await running.call<
      import("../../../shared/runtime/repository-archive").RepositorySnapshot
    >("repositories.export", { id: crypto.randomUUID() });
    await running.crash();
    running = await worker(bundle, data);
    await expect(
      running.call("repositories.release", {
        id: abandoned.id,
        lease: abandoned.lease,
      })
    ).rejects.toMatchObject({ code: "REPOSITORY_SNAPSHOT_INTERRUPTED" });
    await expect(
      running.call("repositories.release", {
        id: abandoned.id,
        lease: abandoned.lease,
      })
    ).rejects.toMatchObject({ code: "REPOSITORY_SNAPSHOT_INTERRUPTED" });
    await expect(
      running.call("repositories.export", { id: abandoned.id })
    ).rejects.toMatchObject({ code: "REPOSITORY_SNAPSHOT_INTERRUPTED" });
    for (const filename of [
      abandoned.sessions,
      abandoned.tools,
      ...Object.values(abandoned.domains ?? {}),
    ])
      await expect(fs.stat(filename!)).rejects.toMatchObject({
        code: "ENOENT",
      });
    expect((await client.list()).sessions).toEqual([
      expect.objectContaining({
        id: command.session.id,
        repositoryRevision: receipt.revision,
      }),
    ]);
    await running.stop();
    running = await worker(bundle, data);
    expect(await client.save(command)).toEqual(receipt);
    expect(await client.readSnapshots(command.session.id)).toEqual(diagnostics);
    expect(
      (await client.get(command.session.id))?.detail.nodes.root.content
    ).toEqual(command.session.nodes.root.content);
    await expect(
      client.save({ ...command, operationId: "stale-create" })
    ).rejects.toMatchObject({ code: "SESSION_REVISION_CONFLICT" });
    const removed = await client.delete({
      id: command.session.id,
      operationId: "delete-session",
      expectedRevision: receipt.revision,
    });
    await running.stop();
    running = await worker(bundle, data);
    expect(await client.save(command)).toEqual(receipt);
    expect(
      await client.delete({
        id: command.session.id,
        operationId: "delete-session",
        expectedRevision: receipt.revision,
      })
    ).toEqual(removed);
    expect(await client.get(command.session.id)).toBeNull();
    expect(await client.readSnapshots(command.session.id)).toBeNull();
    await expect(
      client.prepareSnapshotCapture(command.session.id)
    ).rejects.toMatchObject({ code: "SESSION_NOT_FOUND" });
    expect((await client.list()).sessions).toEqual([]);
  } finally {
    await running?.stop();
    await fs.rm(temp, { recursive: true, force: true });
  }
}, 40000);

it("starts sidecars from saved policy in the packaged Bun owner and reaps their descendants after an owner crash", async () => {
  const temp = await fs.mkdtemp(
    path.join(os.tmpdir(), "aiohub-plugin-worker-")
  );
  const bundle = path.join(temp, "worker.cjs"),
    data = path.join(temp, "data"),
    plugin = path.join(data, "plugins/worker-sidecar");
  let running: Awaited<ReturnType<typeof worker>> | undefined;
  const alive = async (pid: number) => {
    try {
      process.kill(pid, 0);
    } catch {
      return false;
    }
    if (process.platform !== "linux") return true;
    const stat = await fs.readFile(`/proc/${pid}/stat`, "utf8").catch(() => "");
    return !!stat && !/^[ZX]/.test(stat.slice(stat.lastIndexOf(")") + 2));
  };
  try {
    await promisify(execFile)(
      "bun",
      [
        "build",
        "src/background-runtime/worker.ts",
        "--target=bun",
        "--format=cjs",
        "--minify",
        "--outfile",
        bundle,
      ],
      { cwd: root, windowsHide: true }
    );
    await fs.mkdir(path.join(plugin, "bin"), { recursive: true });
    const binary = path.join(plugin, "bin", path.basename(process.execPath));
    await fs.copyFile(process.execPath, binary);
    await fs.writeFile(
      path.join(plugin, "sidecar.cjs"),
      `
const fs=require('node:fs'),{spawn}=require('node:child_process');
fs.appendFileSync('starts.txt',process.pid+'\\n');
require('node:readline').createInterface({input:process.stdin}).on('line',l=>{
 const p=JSON.parse(l);if(p.method==='shutdown')process.exit(0);
 if(p.method==='hang'){const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore',windowsHide:true});fs.writeFileSync('pending.json',JSON.stringify({pid:process.pid,child:child.pid}));return;}
 process.stdout.write(JSON.stringify({id:p.id,type:'result',data:{pid:process.pid}})+'\\n');
});`
    );
    await fs.writeFile(
      path.join(plugin, "manifest.json"),
      JSON.stringify({
        id: "worker-sidecar",
        name: "Worker Sidecar",
        version: "1",
        type: "sidecar",
        host: { appVersion: "*", apiVersion: 3 },
        sidecar: {
          resident: true,
          executable: {
            [`${process.platform}-${process.arch}`]:
              "bin/" + path.basename(binary),
          },
          args: ["sidecar.cjs"],
        },
        methods: ["echo", "hang"].map((name) => ({
          name,
          parameters: [],
          returnType: "object",
          agentCallable: true,
        })),
      })
    );
    running = await worker(bundle, data);
    const read = () =>
      running!.call<PluginRuntimeSnapshot>("plugins.readRuntime", null);
    const expectStarted = async () => {
      // Automatic startup uses the resident's 30-second deadline, including native supervision.
      const snapshot = await observe(
        read,
        (s) =>
          s.entries.some(
            (p) =>
              p.id === "worker-sidecar" &&
              ["running", "failed"].includes(p.status)
          ),
        30_000
      );
      expect(snapshot, JSON.stringify(snapshot)).toMatchObject({
        entries: expect.arrayContaining([
          expect.objectContaining({ id: "worker-sidecar", status: "running" }),
        ]),
      });
    };
    await expectStarted();
    const receipt = await running.call<ToolTaskSnapshot>("tools.submitUser", {
      operationId: "pending-sidecar",
      toolId: "worker-sidecar",
      method: "hang",
      args: {},
    });
    const pids = JSON.parse(
      await observe(
        () =>
          fs
            .readFile(path.join(plugin, "pending.json"), "utf8")
            .catch(() => ""),
        Boolean
      )
    );
    await running.crash();
    await observe(
      async () => !(await alive(pids.pid)) && !(await alive(pids.child)),
      Boolean
    );
    running = await worker(bundle, data);
    await expectStarted();
    expect(
      (
        await running.call<{ snapshot: ToolTaskSnapshot }>("tools.getTask", {
          taskId: receipt.id,
        })
      ).snapshot.status
    ).toBe("interrupted");
    const healthy = await running.call<ToolTaskSnapshot>("tools.submitUser", {
      operationId: "after-crash-sidecar",
      toolId: "worker-sidecar",
      method: "echo",
      args: {},
    });
    await observe(
      () =>
        running!.call<{ snapshot: ToolTaskSnapshot }>("tools.getTask", {
          taskId: healthy.id,
        }),
      (r) => r.snapshot.status === "completed"
    );
    const state = await running.call<PluginStatesSnapshot>(
      "plugins.readStates",
      null
    );
    await running.call("plugins.saveStates", {
      operationId: "disable-worker-sidecar",
      expectedRevision: state.revision,
      states: { "worker-sidecar": false },
    });
    await observe(read, (s) =>
      s.entries.some(
        (p) => p.id === "worker-sidecar" && p.status === "disabled"
      )
    );
    const starts = await fs.readFile(path.join(plugin, "starts.txt"), "utf8");
    expect(starts.trim().split(/\r?\n/)).toHaveLength(2);
    await running.stop();
    running = await worker(bundle, data);
    await observe(read, (s) =>
      s.entries.some(
        (p) => p.id === "worker-sidecar" && p.status === "disabled"
      )
    );
    expect(await fs.readFile(path.join(plugin, "starts.txt"), "utf8")).toBe(
      starts
    );
  } finally {
    await running?.stop();
    await fs.rm(temp, { recursive: true, force: true });
  }
}, 40000);

// The actual bundled owner must reconcile filesystem journals before admitting a replay of the original operation.
it.each([
  "directory-replace",
  "file-replace",
  "file-create",
  "directory-create",
  "file-review",
  "nested-file-create",
  "nested-directory-create",
  "nested-parent-ready",
  "write-replace",
  "append-replace",
  "diff-replace",
  "nested-write-create",
  "write-review",
  "mkdir-create",
  "nested-mkdir-create",
])(
  "recovers a crashed %s into its original receipt before packaged Worker startup admits effects",
  async (kind) => {
    const temp = await fs.mkdtemp(
      path.join(os.tmpdir(), "aiohub-file-recovery-worker-")
    );
    if (
      path.dirname(temp) !== os.tmpdir() ||
      !path.basename(temp).startsWith("aiohub-file-recovery-worker-")
    )
      throw Error("Unsafe cleanup");
    const bundle = path.join(temp, "worker.cjs"),
      data = path.join(temp, "data"),
      workspace = path.join(data, "workspace");
    const creating = kind.endsWith("mkdir-create");
    const directory = kind.includes("directory"),
      writing = ["write", "append", "diff"].some((name) => kind.includes(name)),
      review = kind.endsWith("-review"),
      replacing = kind.endsWith("replace") || review;
    const source = path.join(workspace, "source"),
      target = path.join(
        workspace,
        ...(kind.startsWith("nested") ? ["new", "deep", "target"] : ["target"])
      );
    const command: ToolTaskCommand = {
      operationId: "crash-file-transfer",
      toolId: "aio-file-operator",
      method: creating
        ? "create_directory"
        : writing
          ? kind.startsWith("append")
            ? "append_file"
            : kind.startsWith("diff")
              ? "apply_diff"
              : "write_file"
          : "move_file",
      args: creating
        ? { path: target }
        : writing
          ? {
              path: target,
              content: "replacement contents",
              search: "original",
              replace: "replacement",
              allowOverwrite: true,
            }
          : { sourcePath: source, targetPath: target, allowOverwrite: true },
    };
    let running: Awaited<ReturnType<typeof worker>> | undefined;
    try {
      await promisify(execFile)(
        "bun",
        [
          "build",
          "src/background-runtime/worker.ts",
          "--target=bun",
          "--format=cjs",
          "--minify",
          "--outfile",
          bundle,
        ],
        { cwd: root, windowsHide: true }
      );
      await fs.mkdir(workspace, { recursive: true });
      if (directory) {
        await fs.mkdir(source);
        await fs.writeFile(path.join(source, "a.txt"), "new a");
        await fs.writeFile(path.join(source, "b.txt"), "new b");
        if (replacing) {
          await fs.mkdir(target);
          await fs.writeFile(path.join(target, "old.txt"), "original contents");
        }
      } else {
        await fs.writeFile(source, "new file");
        if (replacing) await fs.writeFile(target, "original contents");
      }
      const module = (name: string) =>
        JSON.stringify(fileURLToPath(new URL(name, import.meta.url)));
      const script = path.join(temp, "crash-owner.ts");
      await fs.writeFile(
        script,
        `
      import {BackendToolRuntime} from ${module("../runtime.ts")};
      import {BackendToolRegistry} from ${module("../registry.ts")};
      import {NodeToolRuntimeStorage} from ${module("../node-storage.ts")};
      import {createFileOperatorTool} from ${module("../../file-operator/runtime.ts")};
      import {ReplacementOperation} from ${module("../../file-operator/transfer-journal.ts")};
      const root=${JSON.stringify(data)},remember=ReplacementOperation.prototype.remember;
      const parentsReady=ReplacementOperation.prototype.parentsReady;
      ReplacementOperation.prototype.parentsReady=function(value){parentsReady.call(this,value);if(${JSON.stringify(kind)}==="nested-parent-ready" || ${JSON.stringify(creating)})process.exit(73);};
      ReplacementOperation.prototype.remember=function(bucket,filename,info){remember.call(this,bucket,filename,info);if(bucket==="published"&&!info.directory)process.exit(73);};
      const registry=new BackendToolRegistry({debug(){},info(){},warn(){},error(){}});
      await registry.register(createFileOperatorTool(root));
      const runtime=new BackendToolRuntime(registry,new NodeToolRuntimeStorage(root));
      await runtime.submit(${JSON.stringify(command)});
      await new Promise(()=>{});
    `,
        "utf8"
      );
      await expect(
        promisify(execFile)("bun", [script], { cwd: root, windowsHide: true })
      ).rejects.toMatchObject({ code: 73 });
      if (review) await fs.writeFile(target, "external edit to preserve");
      running = await worker(bundle, data);
      const client = createBackendToolsClient({
        call: (method, payload) => running!.call(method, payload),
      });
      let task = (await client.findTask(command.operationId))!;
      if (review) {
        expect(task.error?.code).toBe("FILE_TRANSFER_RECOVERY_REQUIRED");
        await expect(client.clearTaskResult(task.id)).rejects.toMatchObject({
          code: "TASK_RESULT_RECOVERY_REQUIRED",
        });
        const read = await client.read(task.id);
        task = await client.resolveFileRecovery(
          task.id,
          read.fileRecoveryVersion!
        );
        expect(task.fileRecoveryResolvedAt).toEqual(expect.any(Number));
        expect(
          await client.resolveFileRecovery(task.id, read.fileRecoveryVersion!)
        ).toEqual(task);
        expect(await fs.readFile(target, "utf8")).toBe(
          "external edit to preserve"
        );
        const paths = task.result as { backupPath: string };
        expect(await fs.readdir(paths.backupPath)).not.toHaveLength(0);
        await running.stop();
        running = await worker(bundle, data);
        expect(await client.findTask(command.operationId)).toEqual(task);
        expect(await client.submit(command)).toEqual(task);
        const cleared = await client.clearTaskResult(task.id);
        await running.stop();
        running = await worker(bundle, data);
        expect(await client.findTask(command.operationId)).toEqual(cleared);
        expect(await fs.readFile(target, "utf8")).toBe(
          "external edit to preserve"
        );
        expect(await fs.readFile(source, "utf8")).toBe("new file");
        expect(await fs.readdir(paths.backupPath)).not.toHaveLength(0);
        return;
      }
      expect(task).toMatchObject({
        status: "interrupted",
        error: { code: "FILE_TRANSFER_RECOVERED" },
        result: {
          sourcePath: writing || creating ? target : source,
          targetPath: target,
          recovery: "rolledBack",
        },
      });
      if (replacing)
        expect(
          await fs.readFile(
            directory ? path.join(target, "old.txt") : target,
            "utf8"
          )
        ).toBe("original contents");
      expect((await fs.readdir(workspace)).sort()).toEqual(
        replacing ? ["source", "target"] : ["source"]
      );
      expect(await client.submit(command)).toEqual(task);
      await running.stop();
      running = await worker(bundle, data);
      expect(await client.findTask(command.operationId)).toEqual(task);
      expect(
        await fs.readFile(
          directory ? path.join(source, "a.txt") : source,
          "utf8"
        )
      ).toBe(directory ? "new a" : "new file");
      const cleared = await client.clearTaskResult(task.id);
      expect(cleared.resultClearedAt).toEqual(expect.any(Number));
      await running.stop();
      running = await worker(bundle, data);
      expect(await client.findTask(command.operationId)).toEqual(cleared);
    } finally {
      await running?.stop();
      await fs.rm(temp, { recursive: true, force: true });
    }
  },
  30000
);

// Startup recovery must attach implicit workspace creation to its actual file/process task, including manual settlement.
it.each(["workspace-rollback", "workspace-review", "process-review"])(
  "hands a crashed %s back to its original Worker receipt",
  async (kind) => {
    const temp = await fs.mkdtemp(
      path.join(os.tmpdir(), "aiohub-directory-worker-")
    );
    if (
      path.dirname(temp) !== os.tmpdir() ||
      !path.basename(temp).startsWith("aiohub-directory-worker-")
    )
      throw Error("Unsafe cleanup");
    const bundle = path.join(temp, "worker.cjs"),
      data = path.join(temp, "data"),
      workspace = path.join(data, "workspace"),
      processTask = kind.startsWith("process"),
      review = kind.endsWith("review");
    const command: ToolTaskCommand = {
      operationId: "workspace-crash",
      toolId: processTask ? "process" : "aio-file-operator",
      method: processTask ? "run" : "get_working_directory",
      args: processTask
        ? {
            executable: process.execPath,
            args: [
              "-e",
              "require('fs').writeFileSync('never-run.txt','unexpected')",
            ],
          }
        : {},
    };
    let running: Awaited<ReturnType<typeof worker>> | undefined;
    try {
      await promisify(execFile)(
        "bun",
        [
          "build",
          "src/background-runtime/worker.ts",
          "--target=bun",
          "--format=cjs",
          "--minify",
          "--outfile",
          bundle,
        ],
        { cwd: root, windowsHide: true }
      );
      const module = (name: string) =>
          JSON.stringify(fileURLToPath(new URL(name, import.meta.url))),
        script = path.join(temp, "crash.ts");
      await fs.writeFile(
        script,
        "import {BackendToolRuntime} from " +
          module("../runtime.ts") +
          ";" +
          "import {BackendToolRegistry} from " +
          module("../registry.ts") +
          ";" +
          "import {NodeToolRuntimeStorage} from " +
          module("../node-storage.ts") +
          ";" +
          "import {createFileOperatorTool} from " +
          module("../../file-operator/runtime.ts") +
          ";" +
          "import {createProcessTool} from " +
          module("../process.ts") +
          ";" +
          "import {ReplacementOperation} from " +
          module("../../file-operator/transfer-journal.ts") +
          ";" +
          "const ready=ReplacementOperation.prototype.parentsReady;ReplacementOperation.prototype.parentsReady=function(info){ready.call(this,info);process.exit(73);};" +
          "const root=" +
          JSON.stringify(data) +
          ";const registry=new BackendToolRegistry({debug(){},info(){},warn(){},error(){}});await registry.register(" +
          (processTask
            ? "createProcessTool(root)"
            : "createFileOperatorTool(root)") +
          ");" +
          "const runtime=new BackendToolRuntime(registry,new NodeToolRuntimeStorage(root));const task=await runtime.submit(" +
          JSON.stringify(command) +
          ");" +
          (processTask
            ? 'for(let i=0;i<1000;i++){const read=await runtime.read(task.id);if(read.snapshot.approval){await runtime.resolveApproval({taskId:task.id,approvalId:read.snapshot.approval.id,decision:"approve"});break;}await new Promise(r=>setTimeout(r,5));}'
            : "") +
          "await new Promise(()=>{});",
        "utf8"
      );
      await expect(
        promisify(execFile)("bun", [script], { cwd: root, windowsHide: true })
      ).rejects.toMatchObject({ code: 73 });
      const retained = path.join(workspace, "foreign.txt");
      if (review) await fs.writeFile(retained, "preserve external contents");
      running = await worker(bundle, data);
      const client = createBackendToolsClient({
        call: (method, payload) => running!.call(method, payload),
      });
      let task = (await client.findTask(command.operationId))!;
      expect(task).toMatchObject({
        toolId: command.toolId,
        method: command.method,
        status: "interrupted",
        error: {
          code: review
            ? "FILE_TRANSFER_RECOVERY_REQUIRED"
            : "FILE_TRANSFER_RECOVERED",
        },
        result: { targetPath: workspace },
      });
      if (review) {
        await expect(client.clearTaskResult(task.id)).rejects.toMatchObject({
          code: "TASK_RESULT_RECOVERY_REQUIRED",
        });
        const read = await client.read(task.id);
        task = await client.resolveFileRecovery(
          task.id,
          read.fileRecoveryVersion!
        );
        expect(task.fileRecoveryResolvedAt).toEqual(expect.any(Number));
        expect(await fs.readFile(retained, "utf8")).toBe(
          "preserve external contents"
        );
      } else
        await expect(fs.stat(workspace)).rejects.toMatchObject({
          code: "ENOENT",
        });
      await expect(
        fs.stat(path.join(workspace, "never-run.txt"))
      ).rejects.toMatchObject({ code: "ENOENT" });
      expect(await client.submit(command)).toEqual(task);
      const cleared = await client.clearTaskResult(task.id);
      await running.stop();
      running = await worker(bundle, data);
      expect(await client.findTask(command.operationId)).toEqual(cleared);
      if (review)
        expect(await fs.readFile(retained, "utf8")).toBe(
          "preserve external contents"
        );
    } finally {
      await running?.stop();
      await fs.rm(temp, { recursive: true, force: true });
    }
  },
  30000
);
