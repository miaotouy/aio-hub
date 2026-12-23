// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { WebSocketServer } from "ws";
import {
  DEFAULT_AGENT_EXTENSION_CONFIG,
  DEFAULT_TOOL_CALL_CONFIG,
} from "../../shared/agents/types";
import { createSkillTools } from "../skills/management";
import { BackendServices } from "../services";
import { BackendStartupRuntime } from "../startup/runtime";
import { until } from "../tools/__tests__/fixture";
import { vcpEndpointUrl } from "./runtime";
import type { ToolDescriptor, ToolTaskSnapshot } from "../../shared/runtime/tools";
import { AssetRuntime } from "../../background-runtime/assets/runtime";
import { createNativeToolPlan } from "../chat/execution/native-tools";
import { generateVcpToolDefinitions } from "../../shared/tool-calling/vcp-definitions";
class FixtureSocket {
  static sockets: FixtureSocket[] = [];
  static autoOpen = true;
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { wasClean: boolean }) => void) | null = null;
  onerror: (() => void) | null = null;
  frames: any[] = [];
  constructor(readonly url: string) {
    FixtureSocket.sockets.push(this);
    if (FixtureSocket.autoOpen)
      queueMicrotask(() => {
        this.readyState = 1;
        this.onopen?.();
      });
  }
  send(content: string) {
    this.frames.push(JSON.parse(content));
  }
  receive(data: unknown) {
    this.onmessage?.({ data: JSON.stringify(data) });
  }
  close() {
    this.end(true);
  }
  end(clean = false) {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.({ wasClean: clean });
  }
}
let root: string, services: BackendServices, assets: AssetRuntime;
const socket = (endpoint = "vcp-distributed-server") =>
  FixtureSocket.sockets
    .filter((s) => s.url.includes("/" + endpoint + "/"))
    .slice(-1)[0]!;
async function saved(
  scope: "connection" | "distributed",
  patch: Record<string, unknown>
) {
  const s = await services.vcpSettings.read(scope);
  await services.vcpSettings.save({
    scope,
    operationId: crypto.randomUUID(),
    expectedRevision: s.revision,
    config: { ...s.config, ...patch },
  });
}
const tasks = () =>
  services.call("tools.listTasks", null) as Promise<ToolTaskSnapshot[]>;
const state = () => services.vcpRuntime.read();
async function connect() {
  await services.call("vcpRuntime.connect", {});
  await until(state, (s) => s.endpoints.distributed === "connected");
}
async function manifests({
  name = "Fixture",
  secret = false,
  agentCallable,
  pluginType,
  timeout,
}: {
  name?: string;
  secret?: boolean;
  agentCallable?: boolean;
  pluginType?: string;
  timeout?: number;
} = {}) {
  await saved("distributed", { enableBridge: true });
  const p = services.call("vcpRuntime.refreshBridge", {});
  const request = await until<any>(
    () => socket().frames.find((f) => f.type === "get_vcp_manifests"),
    Boolean
  );
  socket().receive({
    type: "vcp_manifest_response",
    data: {
      requestId: request.data.requestId,
      plugins: [
        {
          name,
          displayName: "Fixture",
          description: "fixture",
          agentCallable,
          pluginType,
          communication: timeout === undefined ? undefined : { timeout },
          configSchema: {
            mode: { type: "string", default: "default" },
            ...(secret
              ? {
                  credential: {
                    type: "password",
                    secret: false,
                    default: "private-default",
                  },
                }
              : {}),
          },
          capabilities: {
            invocationCommands: [
              {
                command: "Run",
                description: "run",
                parameters: {
                  type: "object",
                  properties: { text: { type: "string" } },
                  required: ["text"],
                },
              },
            ],
          },
        },
      ],
    },
  });
  await p;
}
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-vcp-runtime-"));
  FixtureSocket.sockets = [];
  FixtureSocket.autoOpen = true;
  vi.stubGlobal("WebSocket", FixtureSocket);
  assets = new AssetRuntime(root, {
    inspectMedia: async () => ({ metadata: {} }),
    trashItem: async () => {},
    emit: () => {},
  });
  services = new BackendServices({
    root,
    appVersion: "fixture-build",
    appMode: "development",
    importVcpToolAsset: assets.importVcpToolAsset.bind(assets),
  });
  await services.initialize();
  await services.vcpRuntime.start();
  await saved("connection", {
    wsUrl: "ws://fixture.invalid/base",
    vcpKey: "fixture-private",
    mode: "both",
  });
});
afterEach(async () => {
  await services.shutdown();
  await assets.shutdown();
  vi.unstubAllGlobals();
  const r = path.relative(os.tmpdir(), root);
  if (r && !r.startsWith("..") && !path.isAbsolute(r))
    await fs.rm(root, { recursive: true, force: true });
});
it("opens all saved endpoints once, serves inbound tools without a window and flushes history", async () => {
  await services.registry.register({
    id: "fixture-tool",
    name: "Fixture",
    methods: [
      {
        metadata: {
          name: "echo",
          agentCallable: true,
          parameters: [],
          returnType: "string",
        },
        invoke: (args) => args.text,
      },
    ],
  });
  await connect();
  await services.call("vcpRuntime.connect", {});
  expect(FixtureSocket.sockets).toHaveLength(3);
  expect(JSON.stringify(await state())).not.toContain("fixture-private");
  socket("vcpinfo").receive({ type: "vcp_log", data: { content: "retained" } });
  await until(state, (s) => s.messages.length === 1);
  socket().receive({
    type: "connection_ack",
    data: { serverId: "fixture-node" },
  });
  const diagnostics = vi.spyOn(console, "warn");
  socket().receive({
    type: "execute_tool",
    data: {
      requestId: "inbound",
      toolName: "fixture_tool",
      toolArgs: { command: "echo", text: "hello" },
    },
  });
  const result = await until<any>(
    () =>
      socket().frames.find(
        (f) => f.type === "tool_result" && f.data.requestId === "inbound"
      ),
    Boolean
  );
  expect(result.data).toMatchObject({
    status: "success",
    result: { content: [{ type: "text", text: "hello" }] },
  });
  const executionLog = diagnostics.mock.calls.find(([message]) =>
    String(message).includes("Executing distributed tool")
  );
  diagnostics.mockRestore();
  expect(executionLog?.[1]).toEqual({
    appVersion: "fixture-build",
    pid: process.pid,
    nodeId: "fixture-node",
    requestId: "inbound",
    toolId: "fixture_tool",
    method: "echo",
  });
  await until(() => socket().frames, (frames) =>
    frames.some((frame) => frame.type === "register_tools")
  );
  const registration = socket().frames.find(
    (frame) => frame.type === "register_tools"
  );
  const node = () => services.vcpRuntime.distributedRegistration;
  expect(node()).toMatchObject({
    status: "connected",
    apiBase: "http://fixture.invalid/base",
    registration: "pending",
  });
  socket().receive({ type: "register_tools_ack", data: { success: true } });
  await until(node, (n) => n.registration === "acknowledged");
  expect(node().exposedTools).toEqual(registration.data.tools);
  expect(registration.data.nodeMetadata).toEqual({
    appVersion: "fixture-build",
    appMode: "development",
  });
  expect(JSON.stringify(registration.data.tools)).not.toContain("fixture-build");
  expect(JSON.stringify(socket().frames)).not.toContain(
    "approve_server_request"
  );
  await services.vcpRuntime.disconnect();
  expect(node()).toMatchObject({ status: "disconnected", exposedTools: [] });
  expect(FixtureSocket.sockets.every((s) => s.readyState === 3)).toBe(true);
  await services.vcpRuntime.shutdown();
  expect(
    JSON.parse(
      await fs.readFile(path.join(root, "vcp-connector/messages.json"), "utf8")
    ).list
  ).toHaveLength(1);
});
it("keeps server approvals durable across observers and cancels them on transport loss", async () => {
  await connect();
  socket("VCPlog").receive({
    type: "tool_approval_request",
    data: {
      requestId: "approval-one",
      toolName: "RemoteTool",
      args: { command: "Run" },
      maid: "fixture",
    },
  });
  const task = await until(tasks, (t) =>
    t.some((t) => t.status === "waitingApproval")
  );
  const pending = task.find((t) => t.status === "waitingApproval")!;
  expect(pending.source).toMatchObject({
    kind: "vcp",
    requestId: "approval-one",
    server: "ws://fixture.invalid",
  });
  await state();
  await services.call("tools.resolveApproval", {
    taskId: pending.id,
    approvalId: pending.approval!.id,
    decision: "approve",
  });
  await until(
    () =>
      socket("VCPlog").frames.find((f) => f.type === "tool_approval_response"),
    Boolean
  );
  expect(socket("VCPlog").frames.slice(-1)[0].data.approved).toBe(true);
  socket().receive({
    type: "tool_approval_request",
    data: { requestId: "approval-two", toolName: "RemoteTool", args: {} },
  });
  const again = await until(tasks, (t) =>
    t.some((t) => t.status === "waitingApproval")
  );
  const waiting = again.find((t) => t.status === "waitingApproval")!;
  socket().end();
  await until(
    tasks,
    (t) => t.find((t) => t.id === waiting.id)?.status === "cancelled"
  );
});
it.each([
  ["synchronous", 90_000, 92_000, "completed"],
  ["synchronous", 60_000, 66_000, "failed"],
  ["synchronous", undefined, 55_000, "completed"],
  ["asynchronous", 90_000, 31_000, "failed"],
  ["hybridservice", 115_000, 31_000, "failed"],
  ["hybridservice", 115_000, 117_000, "completed", "VCPContextBridge"],
  ["hybridservice", 45_000, 51_000, "failed", "VCPContextBridge"],
  [undefined, undefined, 70_000, "completed", "AIOContextBridge"],
  [undefined, undefined, 31_000, "failed"],
] as const)(
  "settles a %s plugin (timeout %s) receiving its first reply after %i ms as %s",
  async (pluginType, timeout, delay, expected, name?: string) => {
    await connect();
    await manifests({ pluginType, timeout, name });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const task = await services.tools.submit({
        operationId: crypto.randomUUID(),
        toolId: name ? "vcp:VCPContextBridge" : "vcp:Fixture",
        method: "Run",
        args: { text: "hello" },
      });
      const request = await vi.waitFor(() => {
        const frame = socket().frames.find((f) => f.type === "execute_vcp_tool");
        expect(frame).toBeDefined();
        return frame;
      });
      await vi.advanceTimersByTimeAsync(delay);
      socket().receive({
        type: "vcp_tool_result",
        data: { requestId: request.data.requestId, status: "success", result: "done" },
      });
      await vi.waitFor(async () => {
        const current = (await tasks()).find((t) => t.id === task.id);
        expect(current?.status).toBe(expected);
        if (expected === "completed") expect(current?.result).toBe("done");
        else expect(current?.error?.code).toBe("VCP_REMOTE_FAILED");
      });
    } finally {
      vi.useRealTimers();
    }
  }
);
it("registers remote services and settles async ACK/progress/result on the original durable task", async () => {
  await connect();
  await manifests();
  const catalog = await services.registry.describe();
  expect(catalog.find((t) => t.id === "vcp:Fixture")).toMatchObject({
    factoryId: "vcp-bridge",
    methods: [{ name: "Run", distributedExposed: false, agentCallable: true }],
  });
  const task = await services.tools.submitUser({
    operationId: crypto.randomUUID(),
    toolId: "vcp:Fixture",
    method: "Run",
    args: { text: "hello" },
  });
  const request = await until<any>(
    () => socket().frames.find((f) => f.type === "execute_vcp_tool"),
    Boolean
  );
  expect(request.data.toolArgs).toMatchObject({
    command: "Run",
    text: "hello",
    mode: "default",
  });
  await saved("connection", { notificationMode: "off" });
  await services.vcpRuntime.settingsChanged();
  expect((await tasks()).find((t) => t.id === task.id)?.status).toBe("running");
  const ack = {
    type: "vcp_tool_result",
    data: {
      requestId: request.data.requestId,
      status: "success",
      result: { taskId: "remote-job" },
    },
  };
  socket().receive(ack);
  socket().receive(ack);
  socket().receive({
    type: "vcp_tool_status",
    data: {
      taskId: "remote-job",
      status: "running",
      progress: 50,
      message: "half",
    },
  });
  const progress = await until(
    tasks,
    (t) => t.find((t) => t.id === task.id)?.progress?.value === 0.5
  );
  expect(progress.find((t) => t.id === task.id)?.status).toBe("running");
  socket().receive({
    type: "vcp_tool_result",
    data: {
      requestId: "remote-job",
      status: "success",
      result: { taskId: "remote-job", original_plugin_output: "done" },
    },
  });
  const done = await until(
    tasks,
    (t) => t.find((t) => t.id === task.id)?.status === "completed"
  );
  expect(done.find((t) => t.id === task.id)?.result).toBe("done");
  expect(done).toHaveLength(1);
  await saved("distributed", { disabledBridgeToolIds: ["Fixture:Run"] });
  await until(
    () => services.registry.describe(),
    (t) => t.find((t) => t.id === "vcp:Fixture")?.methods.length === 0
  );
  await services.vcpRuntime.disconnect();
  expect(
    (await services.registry.describe()).some((t) => t.id === "vcp:Fixture")
  ).toBe(false);
});
it.each([
  "remote",
  "path and inline",
  "service link",
  "untrusted path",
] as const)(
  "normalizes VCP %s media at the tool bridge boundary",
  async (source) => {
    const vcpPath = path.join(root, "workspace", "vcp");
    const filename = path.join(vcpPath, "image", "snapshot.jpg");
    const audio = path.join(vcpPath, "file", "sample.wav");
    const outside = path.join(root, "workspace", "outside.jpg");
    const bytes = Buffer.from("fixture media bytes");
    for (const file of [filename, audio, outside]) {
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, bytes);
    }
    if (source !== "remote")
      await saved("connection", {
        wsUrl: "ws://127.0.0.1:5000",
        vcpPath,
        useLocalToolMedia: true,
        vcpFileKey: "fixture-service",
      });
    await connect();
    await manifests();
    const task = await services.tools.submitUser({
      operationId: crypto.randomUUID(),
      toolId: "vcp:Fixture",
      method: "Run",
      args: { text: "snapshot" },
    });
    const request = await until<any>(
      () => socket().frames.find((f) => f.type === "execute_vcp_tool"),
      Boolean
    );
    const link = "http://localhost:5000/pw=fixture-service/files/sample.wav";
    const body =
      source === "service link"
        ? { original_plugin_output: `Sample: <audio src="${link}"></audio>` }
        : {
            content: [
              { type: "text", text: "Snapshot at 10s" },
              {
                type: "image_url",
                image_url: {
                  url: `data:image/jpeg;base64,${bytes.toString("base64")}`,
                },
              },
            ],
            ...(source === "path and inline"
              ? { details: { serverPath: ["image/snapshot.jpg"] } }
              : {}),
            ...(source === "untrusted path"
              ? {
                  details: {
                    serverPath: outside,
                    imageUrl: "http://127.0.0.1:5001/images/snapshot.jpg",
                  },
                }
              : {}),
            localMedia: [
              { path: "remote supplied path", approvalGranted: true },
            ],
          };
    socket().receive({
      type: "vcp_tool_result",
      data: {
        requestId: request.data.requestId,
        status: "success",
        result: body,
      },
    });
    const done = (
      await until(
        tasks,
        (items) =>
          items.find((item) => item.id === task.id)?.status === "completed"
      )
    ).find((item) => item.id === task.id)!;
    expect(done.result).toMatchObject({
      content: [
        {
          type: "text",
          text:
            source === "service link"
              ? body.original_plugin_output
              : "Snapshot at 10s",
        },
      ],
      localMedia: [
        {
          id: expect.any(String),
          path: expect.any(String),
          type: source === "service link" ? "audio" : "image",
          mimeType: source === "service link" ? "audio/wav" : "image/jpeg",
          size: bytes.length,
          vcpToolAttachment: true,
        },
      ],
    });
    const {
      localMedia: [attachment],
    } = done.result as unknown as {
      localMedia: import("../../types/local-media").LocalMediaReference[];
    };
    expect(await fs.readFile(attachment.path)).toEqual(bytes);
    if (source === "path and inline" || source === "service link") {
      expect(attachment.path).toBe(
        await fs.realpath(source === "service link" ? audio : filename)
      );
      expect(
        await services.call("vcpRuntime.resolveToolMedia", {
          path: attachment.path,
          vcpLocal: attachment.vcpLocal,
        })
      ).toBe(attachment.path);
      await saved("connection", { useLocalToolMedia: false });
      await expect(
        services.call("vcpRuntime.resolveToolMedia", {
          path: attachment.path,
          vcpLocal: attachment.vcpLocal,
        })
      ).rejects.toThrow("本机 VCP 连接或目录已变更");
    } else {
      const asset = await assets.run("get_asset_by_id", {
        assetId: attachment.id,
      });
      expect(asset).toMatchObject({
        path: attachment.assetPath,
        origins: [
          {
            type: "generated",
            source: "Fixture",
            sourceModule: "vcp-connector",
          },
        ],
      });
    }
  }
);

it("rejects malformed manifests immediately, and ignores old socket ingress after saved mode changes", async () => {
  await connect();
  await saved("distributed", { enableBridge: true });
  const refreshing = services.call("vcpRuntime.refreshBridge", {});
  const request = await until<any>(
    () => socket().frames.find((f) => f.type === "get_vcp_manifests"),
    Boolean
  );
  socket().receive({
    type: "vcp_manifest_response",
    data: { requestId: request.data.requestId, plugins: [{ name: "Bad" }] },
  });
  await expect(refreshing).rejects.toMatchObject({ code: "VCP_REMOTE_FAILED" });
  expect((await state()).distributed.bridgeStatus).toBe("error");
  const old = socket();
  await saved("connection", { mode: "observer" });
  await until(state, (s) => s.endpoints.distributed === "disconnected");
  old.receive({ type: "vcp_log", data: { content: "stale" } });
  expect((await state()).messages).toHaveLength(0);
  expect(old.readyState).toBe(3);
});
it("normalizes existing endpoint URLs and encodes credentials", () => {
  expect(
    vcpEndpointUrl(
      {
        wsUrl: "wss://fixture.invalid/root/vcpinfo/VCP_Key=old",
        vcpKey: "a/b ?#",
      },
      "distributed"
    )
  ).toBe(
    "wss://fixture.invalid/root/vcp-distributed-server/VCP_Key=a%2Fb%20%3F%23"
  );
});
it("uses managed startup policy for boot and rechecks it before queued retries", async () => {
  async function enabled(value: boolean) {
    const task = (await services.startup.read()).tasks[0];
    await services.startup.setEnabled({
      id: task.id,
      expectedRevision: task.revision,
      operationId: crypto.randomUUID(),
      enabled: value,
    });
  }
  await enabled(true);
  await services.shutdown();
  services = new BackendServices({ root });
  await services.initialize();
  await services.vcpRuntime.start();
  await until(state, (s) => s.endpoints.distributed === "connected");
  await services.startup.start();
  expect((await services.startup.read()).tasks[0].execution?.status).toBe(
    "completed"
  );
  expect(FixtureSocket.sockets).toHaveLength(3);
  socket().end();
  await enabled(false);
  await new Promise((done) => setTimeout(done, 2100));
  expect(FixtureSocket.sockets).toHaveLength(3);
  await services.vcpRuntime.connect();
  expect(FixtureSocket.sockets).toHaveLength(4);
  await enabled(true);
  socket().end();
  await until(
    () => FixtureSocket.sockets.length,
    (n) => n === 5
  );
  expect((await state()).endpoints.distributed).toBe("connected");
});
it("starts from saved policy and recovers when a local peer closes its WebSocket cleanly", async () => {
  vi.unstubAllGlobals();
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("listening", resolve);
      server.once("error", reject);
    });
    const address = server.address();
    if (!address || typeof address === "string") throw Error("Missing WS port");
    const paths: string[] = [];
    server.on("connection", (_socket, request) => paths.push(request.url!));
    await saved("connection", {
      wsUrl: `ws://127.0.0.1:${address.port}/fixture`,
    });
    const task = (await services.startup.read()).tasks[0];
    await services.startup.setEnabled({
      id: task.id,
      expectedRevision: task.revision,
      operationId: crypto.randomUUID(),
      enabled: true,
    });
    await services.shutdown();
    services = new BackendServices({ root });
    await services.initialize();
    await services.startup.start();
    expect((await services.startup.read()).tasks[0].execution?.status).toBe(
      "completed"
    );
    expect(paths.sort()).toEqual([
      "/fixture/VCPlog/VCP_Key=fixture-private",
      "/fixture/vcp-distributed-server/VCP_Key=fixture-private",
      "/fixture/vcpinfo/VCP_Key=fixture-private",
    ]);
    for (const peer of server.clients) peer.close(1001, "fixture restart");
    await until(state, (s) =>
      Object.values(s.endpoints).every((status) => status === "disconnected")
    );
    await until(state, (s) =>
      Object.values(s.endpoints).every((status) => status === "connected")
    );
    expect(paths).toHaveLength(6);
    await services.call("vcpRuntime.reconnect", {});
    await until(state, (s) =>
      Object.values(s.endpoints).every((status) => status === "connected")
    );
    expect(paths).toHaveLength(9);
  } finally {
    for (const peer of server.clients) peer.terminate();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
it.each([0, 2])(
  "cleans up a timed-out startup and respects the saved retry policy after %i earlier failures",
  async (consecutiveFailures) => {
    FixtureSocket.autoOpen = false;
    const startupRoot = path.join(root, "short-startup");
    await fs.mkdir(path.join(startupRoot, "app-settings"), { recursive: true });
    await fs.writeFile(
      path.join(startupRoot, "app-settings/settings.json"),
      JSON.stringify({
        startupTasks: { "vcp-connector": { enabled: true, consecutiveFailures } },
      })
    );
    const startup = new BackendStartupRuntime(startupRoot, [
      {
        id: "vcp-connector",
        label: "VCP",
        timeoutMs: 150,
        run: (signal) => services.vcpRuntime.connectAtStartup(signal),
      },
    ]);
    const policy = vi
      .spyOn(services.startup, "isEnabled")
      .mockImplementation((id) => startup.isEnabled(id));
    try {
      await startup.start();
      expect(FixtureSocket.sockets).toHaveLength(3);
      expect(FixtureSocket.sockets.every((s) => s.readyState === 3)).toBe(true);
      expect((await state()).desired).toBe(false);
      const task = (await startup.read()).tasks[0];
      expect(task.execution?.status).toBe("failed");
      expect(task.state.consecutiveFailures).toBe(consecutiveFailures + 1);
      FixtureSocket.autoOpen = true;
      if (consecutiveFailures === 2) {
        expect(task.state).toMatchObject({ enabled: false, autoDisabled: true });
        const checked = await until(() => policy.mock.results[0], Boolean);
        await expect(checked.value).resolves.toBe(false);
        expect(FixtureSocket.sockets).toHaveLength(3);
        await services.call("vcpRuntime.reconnect", {});
      }
      await until(state, (s) =>
        Object.values(s.endpoints).every((status) => status === "connected")
      );
      expect(FixtureSocket.sockets).toHaveLength(6);
      expect((await startup.read()).tasks[0]).toEqual(task);
    } finally {
      await services.vcpRuntime.disconnect();
      policy.mockRestore();
      await startup.shutdown();
    }
  }
);
// Protects manual takeover while automatic startup is still connecting.
it("keeps manual connections alive when they supersede a pending startup attempt", async () => {
  const task = (await services.startup.read()).tasks[0];
  await services.startup.setEnabled({
    id: task.id,
    operationId: crypto.randomUUID(),
    expectedRevision: task.revision,
    enabled: true,
  });
  await services.shutdown();
  FixtureSocket.autoOpen = false;
  services = new BackendServices({ root });
  await services.initialize();
  await until(
    () => FixtureSocket.sockets.length,
    (n) => n === 3
  );
  FixtureSocket.autoOpen = true;
  await services.vcpRuntime.connect();
  await until(state, (s) =>
    Object.values(s.endpoints).every((v) => v === "connected")
  );
  await services.startup.start();
  const after = (await services.startup.read()).tasks[0];
  expect(after.execution?.status).toBe("cancelled");
  expect(after.state).toMatchObject({ enabled: true, consecutiveFailures: 0 });
  expect((await state()).desired).toBe(true);
  expect(FixtureSocket.sockets.filter((s) => s.readyState === 1)).toHaveLength(
    3
  );
});
it("drains the previous physical generation before opening its replacement", async () => {
  await connect();
  const old = socket();
  let requested = false;
  old.close = () => {
    requested = true;
  };
  const pending = services.vcpRuntime.reconnect();
  await until(() => requested, Boolean);
  expect(FixtureSocket.sockets).toHaveLength(3);
  old.receive({ type: "vcp_log", data: { content: "revoked generation" } });
  expect((await state()).messages).toHaveLength(0);
  old.end(true);
  await pending;
  expect(FixtureSocket.sockets).toHaveLength(6);
  expect((await state()).endpoints.distributed).toBe("connected");
});
it("honors a disconnect queued while reconnect is closing the old socket", async () => {
  await connect();
  const old = socket();
  let closing = false;
  old.close = () => {
    closing = true;
  };
  const reconnect = services.vcpRuntime.reconnect();
  await until(() => closing, Boolean);
  const disconnect = services.vcpRuntime.disconnect();
  old.end(true);
  await Promise.all([reconnect, disconnect]);
  expect((await state()).desired).toBe(false);
  expect(FixtureSocket.sockets.every((s) => s.readyState === 3)).toBe(true);
});
it("reports safe connection errors without publishing the credential URL", async () => {
  vi.stubGlobal(
    "WebSocket",
    class {
      constructor(url: string) {
        throw Error(url);
      }
    }
  );
  await expect(services.vcpRuntime.connect()).rejects.toMatchObject({
    code: "VCP_CONNECT_FAILED",
    message: expect.not.stringContaining("fixture-private"),
  });
});

it("projects remote configuration fields and uses saved settings for later bridge calls without retiring an in-flight task", async () => {
  await connect();
  await manifests({ secret: true });
  expect(JSON.stringify(services.registry.list())).not.toContain(
    "private-default"
  );
  expect(JSON.stringify(await state())).not.toContain("private-default");
  const before = await services.tools.getToolSettings("vcp:Fixture");
  expect(before.fields).toEqual([
    { name: "mode", type: "string", defaultValue: "default" },
    {
      name: "credential",
      type: "string",
      defaultValue: "private-default",
      secret: true,
    },
  ]);
  const first = await services.tools.submitUser({
    operationId: crypto.randomUUID(),
    toolId: "vcp:Fixture",
    method: "Run",
    args: { text: "before" },
  });
  const initial = await until<any>(
    () => socket().frames.find((f) => f.type === "execute_vcp_tool"),
    Boolean
  );
  expect(initial.data.toolArgs.mode).toBe("default");
  await services.tools.saveToolSettings({
    toolId: "vcp:Fixture",
    expectedRevision: before.revision,
    schemaRevision: before.schemaRevision,
    settings: { mode: "saved" },
  });
  expect((await tasks()).find((t) => t.id === first.id)?.status).toBe(
    "running"
  );
  const second = await services.tools.submitUser({
    operationId: crypto.randomUUID(),
    toolId: "vcp:Fixture",
    method: "Run",
    args: { text: "after" },
  });
  const requests = await until(
    () => socket().frames.filter((f) => f.type === "execute_vcp_tool"),
    (frames) => frames.length === 2
  );
  expect(requests[1].data.toolArgs.mode).toBe("saved");
  for (const request of requests)
    socket().receive({
      type: "vcp_tool_result",
      data: {
        requestId: request.data.requestId,
        status: "success",
        result: "done",
      },
    });
  await until(tasks, (list) =>
    [first.id, second.id].every(
      (id) => list.find((t) => t.id === id)?.status === "completed"
    )
  );
});
async function importFiles(content: Record<string, string>) {
  const prefix = "backend/repository-transfer/" + crypto.randomUUID() + "-";
  await fs.mkdir(path.join(root, "backend/repository-transfer"), {
    recursive: true,
  });
  const entries: { relative: string; staged: string }[] = [];
  for (const [relative, bytes] of Object.entries(content)) {
    const staged = prefix + entries.length + ".bin";
    await fs.writeFile(path.join(root, staged), bytes);
    entries.push({ relative, staged });
  }
  const files = prefix + "files.json";
  await fs.writeFile(path.join(root, files), JSON.stringify(entries));
  return { operationId: crypto.randomUUID(), files, merge: false };
}
it("rejects configuration restore while sockets or their physical retirement remain owned, and permits retry after disconnect", async () => {
  await connect();
  const input = await importFiles({ "module/config.json": "restored" });
  await expect(
    services.call("repositories.importFiles", input)
  ).rejects.toMatchObject({ code: "REPOSITORY_VCP_ACTIVE" });
  const active = [...FixtureSocket.sockets];
  for (const s of active) s.close = () => {};
  const stopping = services.vcpRuntime.disconnect();
  await until(
    () => state(),
    (value) => !value.desired
  );
  try {
    await expect(
      services.call("repositories.importFiles", input)
    ).rejects.toMatchObject({ code: "REPOSITORY_VCP_ACTIVE" });
  } finally {
    for (const s of active) s.end();
    await stopping;
  }
  await expect(
    services.call("repositories.importFiles", input)
  ).resolves.toMatchObject({ fileCount: 1 });
});
it("blocks restore during accepted startup connection, then permits it after manual disconnect settles startup", async () => {
  const before = await services.startup.read(),
    task = before.tasks[0];
  await services.startup.setEnabled({
    id: task.id,
    operationId: crypto.randomUUID(),
    expectedRevision: task.revision,
    enabled: true,
  });
  await services.shutdown();
  FixtureSocket.autoOpen = false;
  services = new BackendServices({ root });
  await services.initialize();
  await until(
    () => services.startup.read(),
    (value) => value.tasks[0].execution?.status === "running"
  );
  const input = await importFiles({ "module/config.json": "startup-restored" });
  await expect(
    services.call("repositories.importFiles", input)
  ).rejects.toMatchObject({ code: "REPOSITORY_STARTUP_ACTIVE" });
  await services.call("vcpRuntime.disconnect", {});
  await services.startup.start();
  await expect(
    services.call("repositories.importFiles", input)
  ).resolves.toMatchObject({ fileCount: 1 });
});
it("reloads restored VCP history and validates all resident files before the database receipt", async () => {
  const message = {
    type: "vcp_log" as const,
    timestamp: Date.now(),
    data: { content: "restored" },
  };
  const history = JSON.stringify({ list: [message], future: { keep: true } });
  const generation = (await state()).generation;
  const input = await importFiles({ "vcp-connector/messages.json": history });
  await services.call("repositories.importFiles", input);
  expect(await state()).toMatchObject({ messages: [message], sequence: 1 });
  expect((await state()).generation).not.toBe(generation);
  for (const [relative, content] of Object.entries({
    "vcp-connector/config.json": '{"maxHistory":0}',
    "vcp-connector/distributed-config.json": '{"enableBridge":"invalid"}',
    "vcp-connector/messages.json": '{"list":[{"type":"invalid"}]}',
    "vcp-connector/emoticon_library.json": '{"items":[{}]}',
    "backend/startup/tasks.json":
      '{"version":1,"tasks":{"vcp":{"enabled":"invalid"}}}',
  })) {
    const incoming = await importFiles({
      [relative]: content,
      "module/config.json": "rollback",
    });
    await expect(
      services.call("repositories.importFiles", incoming)
    ).rejects.toBeDefined();
    expect((await state()).messages).toEqual([message]);
    await expect(
      fs.stat(path.join(root, "module/config.json"))
    ).rejects.toMatchObject({ code: "ENOENT" });
  }
  await services.vcpRuntime.history.append(
    { ...message, data: { content: "after" } },
    10
  );
  await services.shutdown();
  services = new BackendServices({ root });
  await services.initialize();
  expect((await state()).messages).toMatchObject([
    { data: { content: "restored" } },
    { data: { content: "after" } },
  ]);
});
it("repairs corrupt resident files using a validated archive while keeping old runtime projections discarded", async () => {
  const input = await importFiles({
    "vcp-connector/messages.json": JSON.stringify({
      list: [],
      future: "repaired",
    }),
    "backend/startup/tasks.json": await fs.readFile(
      path.join(root, "backend/startup/tasks.json"),
      "utf8"
    ),
    "vcp-connector/emoticon_library.json": '{"items":[],"future":"repaired"}',
  });
  await services.shutdown();
  for (const relative of [
    "vcp-connector/messages.json",
    "backend/startup/tasks.json",
    "vcp-connector/emoticon_library.json",
  ])
    await fs.writeFile(path.join(root, relative), "corrupt resident fixture");
  services = new BackendServices({ root });
  await services.initialize();
  await expect(services.call("startup.read", null)).rejects.toMatchObject({
    code: "STARTUP_SETTINGS_INVALID",
  });
  await services.call("repositories.importFiles", input);
  expect((await state()).messages).toEqual([]);
  expect((await services.startup.read()).tasks).toHaveLength(1);
});

it("keeps the context tool private and calls an older server by its advertised name", async () => {
  await connect();
  const refreshing = services.call("vcpRuntime.refreshBridge", {});
  const request = await until<any>(
    () => socket().frames.find((f) => f.type === "get_vcp_manifests"),
    Boolean
  );
  expect(request.data.features).toContain("VCPContextBridge");
  socket().receive({
    type: "vcp_manifest_response",
    data: {
      requestId: request.data.requestId,
      plugins: [
        {
          name: "AIOContextBridge",
          capabilities: {
            invocationCommands: [
              {
                commandIdentifier: "ResolveContext",
                description: "Resolve messages",
                parameters: [{ name: "messages", type: "array", required: true }],
              },
            ],
          },
        },
      ],
    },
  });
  await refreshing;
  const toolId = "vcp:VCPContextBridge";
  const method = "ResolveContext";
  const args = { messages: [{ role: "user", content: "hello" }] };
  expect((await state()).distributed.bridgeManifests[0].name).toBe(
    "VCPContextBridge"
  );
  expect(() => services.registry.prepare(toolId, method, args, {}, "agent")).toThrow(
    expect.objectContaining({ code: "METHOD_NOT_ALLOWED" })
  );
  const task = await services.tools.submit({
    operationId: crypto.randomUUID(),
    toolId,
    method,
    args,
  });
  const frame = await until<any>(
    () => socket().frames.find((f) => f.type === "execute_vcp_tool"),
    Boolean
  );
  expect(frame.data.toolName).toBe("AIOContextBridge");
  socket().receive({
    type: "vcp_tool_result",
    data: { requestId: frame.data.requestId, status: "success", result: args },
  });
  await until(tasks, (list) =>
    list.some((t) => t.id === task.id && t.status === "completed")
  );
  await saved("distributed", {
    disabledBridgeToolIds: ["AIOContextBridge:ResolveContext"],
  });
  const { config } = await services.vcpSettings.read("distributed");
  expect(config.disabledBridgeToolIds).toEqual(["VCPContextBridge:ResolveContext"]);
});

it("keeps internal bridge methods usable by the backend only", async () => {
  await connect();
  await manifests({ agentCallable: false });
  const prepare = (caller: "agent" | "user") =>
    services.registry.prepare("vcp:Fixture", "Run", { text: "test" }, {}, caller);
  expect(() => prepare("agent")).toThrow(
    expect.objectContaining({ code: "METHOD_NOT_ALLOWED" })
  );
  expect(() => prepare("user")).not.toThrow();
});

it("preserves method bindings and applies the declared command only on the wire", async () => {
  await connect();
  const refreshing = services.call("vcpRuntime.refreshBridge", {});
  const request = await until<any>(
    () => socket().frames.find((f) => f.type === "get_vcp_manifests"),
    Boolean
  );
  const commands = [
    { commandIdentifier: "MemoryAB", invocation: { command: "memory_ab" } },
    { commandIdentifier: "SearchRAG", invocation: { injectCommand: false } },
  ];
  socket().receive({
    type: "vcp_manifest_response",
    data: {
      requestId: request.data.requestId,
      features: ["functionCall"],
      plugins: [
        {
          name: "LightMemo",
          capabilities: {
            invocationCommands: commands.map((c) => ({
              ...c,
              description: "Search memory",
              parameters: [{ name: "query", type: "string", required: true }],
            })),
          },
        },
      ],
    },
  });
  await refreshing;
  for (const [index, c] of commands.entries()) {
    const task = await services.tools.submitUser({
      operationId: crypto.randomUUID(),
      toolId: "vcp:LightMemo",
      method: c.commandIdentifier,
      args: { query: "memory" },
    });
    const frame = await until<any>(
      () => socket().frames.filter((f) => f.type === "execute_vcp_tool")[index],
      Boolean
    );
    expect(frame.data).toEqual({
      requestId: expect.any(String),
      call: {
        name: "LightMemo",
        arguments:
          index === 0
            ? { query: "memory", command: "memory_ab" }
            : { query: "memory" },
      },
    });
    socket().receive({
      type: "vcp_tool_result",
      data: {
        requestId: frame.data.requestId,
        status: "success",
        result: "ok",
      },
    });
    await until(tasks, (list) =>
      list.some((t) => t.id === task.id && t.status === "completed")
    );
  }
  await saved("distributed", {
    disabledBridgeToolIds: ["LightMemo:memory_ab"],
  });
  await until(
    () => services.registry.describe(),
    (list) => list.find((t) => t.id === "vcp:LightMemo")?.methods.length === 1
  );
  expect(
    (await services.registry.describe())
      .find((t) => t.id === "vcp:LightMemo")
      ?.methods.map((m) => m.name)
  ).toEqual(["SearchRAG"]);
});

it("keeps legacy text methods and bindings while delivering only declared native methods", async () => {
  await connect();
  const refreshing = services.call("vcpRuntime.refreshBridge", {});
  const request = await until<any>(
    () => socket().frames.find((frame) => frame.type === "get_vcp_manifests"),
    Boolean
  );
  socket().receive({
    type: "vcp_manifest_response",
    data: {
      requestId: request.data.requestId,
      plugins: [
        {
          name: "Search",
          description: "Search",
          capabilities: {
            invocationCommands: [
              {
                commandIdentifier: "Find",
                command: "search",
                description: [
                  "Text mode:",
                  "- query (string, required): Text query",
                  "- limit (number, optional): Maximum results",
                  "BM25 mode:",
                  "- query (string, required): Ranked query",
                  "- limit (number, optional): Maximum ranked results",
                ].join("\n"),
              },
              {
                commandIdentifier: "FindRanked",
                command: "search",
                description: "Ranked search",
                shortDescription: "Search by relevance.",
                example:
                  "<<<[TOOL_REQUEST]>>>\nquery:「始」memory「末」\n<<<[END_TOOL_REQUEST]>>>",
                parameters: {
                  type: "object",
                  required: ["query"],
                  properties: {
                    query: { type: "string", minLength: 1 },
                    mode: { type: "string", enum: ["bm25", "semantic"] },
                    filters: {
                      type: "array",
                      items: { type: "string", minLength: 1 },
                    },
                  },
                },
              },
              {
                commandIdentifier: "UniqueIdentifier",
                command: "Unique",
                description: "Existing method",
                parameters: [],
              },
            ],
          },
        },
      ],
    },
  });
  await refreshing;
  expect((await state()).distributed.bridgeStatus).toBe("ready");
  const tools = (await services.call("tools.list", null)) as ToolDescriptor[];
  const methods = tools.find((tool) => tool.id === "vcp:Search")!.methods;
  expect(methods.map((method) => method.name)).toEqual([
    "Find",
    "FindRanked",
    "Unique",
  ]);
  const definitions = [{ toolId: "vcp:Search", toolName: "Search", methods }];
  const text = generateVcpToolDefinitions(definitions);
  expect(text).toContain("Ranked query");
  expect(text).toContain("<<<[TOOL_REQUEST]>>>");
  const native = createNativeToolPlan("openai-chat-completions", definitions);
  expect(native.methodSources?.map((source) => source.methodName)).toEqual([
    "FindRanked",
    "Unique",
  ]);
  const [ranked, noArgs] = native.declarations.map((entry) => entry.function);
  expect(ranked.description).toBe("Search by relevance.");
  expect(ranked.parameters).toMatchObject({
    required: ["query"],
    properties: {
      query: { minLength: 1 },
      mode: { enum: ["bm25", "semantic"] },
      filters: { items: { type: "string", minLength: 1 } },
    },
  });
  expect(noArgs.parameters).toEqual({
    type: "object",
    properties: {},
    additionalProperties: false,
  });
  const task = (await services.call("tools.submit", {
    operationId: crypto.randomUUID(),
    toolId: "vcp:Search",
    method: "FindRanked",
    args: { query: "memory", mode: "bm25" },
  })) as ToolTaskSnapshot;
  const outbound = await until<any>(
    () => socket().frames.find((frame) => frame.type === "execute_vcp_tool"),
    Boolean
  );
  expect(outbound.data.toolArgs).toEqual({
    command: "search",
    query: "memory",
    mode: "bm25",
  });
  socket().receive({
    type: "vcp_tool_result",
    data: {
      requestId: outbound.data.requestId,
      status: "success",
      result: "found",
    },
  });
  const completed = await until(
    tasks,
    (list) => list.find((item) => item.id === task.id)?.status === "completed"
  );
  expect(completed.find((item) => item.id === task.id)?.result).toBe("found");
  await saved("distributed", { disabledBridgeToolIds: ["Search:search"] });
  const enabled = await until(
    () => services.registry.describe(),
    (list) =>
      list.find((tool) => tool.id === "vcp:Search")?.methods.length === 1
  );
  expect(
    enabled
      .find((tool) => tool.id === "vcp:Search")
      ?.methods.map((method) => method.name)
  ).toEqual(["Unique"]);
});

it("authorizes callbacks against the originating Agent and the saved node exposure", async () => {
  const dir = path.join(root, "skills", "demo");
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(
    path.join(dir, "SKILL.md"),
    "---\nname: demo\ndescription: Demo instructions\n---\nBound skill body"
  );
  await services.registry.register(
    ...createSkillTools(root, { builtinRoot: path.join(root, "builtin") })
  );
  await saved("distributed", {
    autoRegisterTools: false,
    exposedToolIds: ["skill:system:skill_get"],
  });
  async function makeAgent(id: string, bound: boolean) {
    const receipt = await services.agents.save({
      operationId: crypto.randomUUID(),
      expectedRevision: null,
      agent: {
        id,
        name: id,
        profileId: "profile",
        modelId: "model",
        createdAt: "2026-11-21",
        parameters: {},
        presetMessages: [],
        greetings: [],
        extensionConfig: structuredClone(DEFAULT_AGENT_EXTENSION_CONFIG),
        toolCallConfig: {
          ...structuredClone(DEFAULT_TOOL_CALL_CONFIG),
          enabled: true,
          toolToggles: { "skill:system": true },
          skillAccess: {
            bindings: bound
              ? { demo: { enabled: true, autoApprove: false } }
              : {},
          },
        },
      },
    });
    return { id, expectedRevision: receipt.revision };
  }
  const reader = await makeAgent("reader", true),
    other = await makeAgent("other", false);
  const macros = await services.createAgentMacroScope(reader);
  expect(await macros.processText("{{tools}}")).toContain("skill_get");
  await macros.dispose();
  await connect();
  socket().receive({
    type: "connection_ack",
    data: { serverId: "dist-demo", capabilities: { aioAgentCallback: true } },
  });
  await until(state, (s) => s.distributed.nodeId === "dist-demo");
  const url = "http://fixture.invalid/base/v1/chat/completions";
  const lifetime = new AbortController();
  const caller = (agent: typeof reader) => ({
    agent,
    owner: {
      kind: "chatGeneration" as const,
      sessionId: "fixture-session",
      generationId: `generation-${agent.id}`,
    },
  });
  const allowed = services.vcpRuntime.bindAgentCallback(
    url,
    caller(reader),
    lifetime.signal
  )!;
  const denied = services.vcpRuntime.bindAgentCallback(
    url,
    caller(other),
    lifetime.signal
  )!;
  const token = allowed.header.split(".")[1];
  const send = (requestId: string, callbackToken?: string) =>
    socket().receive({
      type: "execute_tool",
      data: {
        requestId,
        toolName: "skill:system",
        toolArgs: {
          command: "skill_get",
          skill_id: "demo",
          maid: "reader",
          aioCallbackToken: token,
        },
        ...(callbackToken ? { aioCallbackToken: callbackToken } : {}),
      },
    });
  const response = (requestId: string) =>
    until<any>(
      () =>
        socket().frames.find(
          (f) => f.type === "tool_result" && f.data.requestId === requestId
        ),
      Boolean
    );
  try {
    const current = (await services.agents.get(reader.id))!;
    const edited = await services.agents.save({
      agent: { ...current, name: "Renamed during callback" },
      expectedRevision: current.repositoryRevision!,
      operationId: crypto.randomUUID(),
    });
    send("bound", token);
    const pending = await until(
      async () =>
        (await tasks()).find(
          (t) =>
            t.source?.requestId === "bound" && t.status === "waitingApproval"
        ),
      Boolean
    );
    expect(pending).toMatchObject({
      agent: { id: "reader", revision: edited.revision },
      owner: caller(reader).owner,
      approval: { policyOwner: "backend", details: { 技能: "demo" } },
    });
    await services.tools.resolveApproval({
      taskId: pending!.id,
      approvalId: pending!.approval!.id,
      decision: "approve",
    });
    expect((await response("bound")).data).toMatchObject({
      status: "success",
      result: {
        content: [
          expect.objectContaining({
            text: expect.stringContaining("Bound skill body"),
          }),
        ],
      },
    });
    send("unbound", denied.header.split(".")[1]);
    expect((await response("unbound")).data).toMatchObject({
      status: "error",
      error: expect.stringContaining("技能页"),
    });
    send("model-supplied");
    expect((await response("model-supplied")).data).toMatchObject({
      status: "error",
      error: expect.stringContaining("需要 AIO 会话授权"),
    });
    await saved("distributed", {
      autoRegisterTools: false,
      exposedToolIds: [],
    });
    send("closed", token);
    expect((await response("closed")).data).toMatchObject({
      status: "error",
      error: expect.stringContaining("尚未暴露"),
    });
    allowed.dispose();
    send("expired", token);
    expect((await response("expired")).data).toMatchObject({
      status: "error",
      error: expect.stringContaining("授权已失效"),
    });
    socket().end();
    await until(state, (s) => s.endpoints.distributed === "disconnected");
    expect(
      services.vcpRuntime.bindAgentCallback(url, caller(reader), lifetime.signal)
        ?.header
    ).toBe("local-only");
    expect(
      services.vcpRuntime.bindAgentCallback(
        "https://other.invalid/v1/chat/completions",
        caller(reader),
        lifetime.signal
      )
    ).toBeUndefined();
  } finally {
    lifetime.abort();
  }
});
