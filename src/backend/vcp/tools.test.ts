// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { beforeEach, afterEach, it, expect } from "vitest";
import { BackendServices } from "../services";
import { BackendVcpTools } from "./tools";
import { createBackendToolsClient } from "../../shared/runtime/tool-client";
import { createVcpToolClient } from "../../shared/vcp/tool-client";
import type { VcpToolCommand } from "../../shared/vcp/tools";
import type {
  ToolRuntimeRpc,
  ToolTaskSnapshot,
} from "../../shared/runtime/tools";
import { until } from "../tools/__tests__/fixture";
let root: string, services: BackendServices;
const filename = () => path.join(root, "workspace", "note.txt");
const command = (
  method = "write",
  args = { mode: "append", path: filename(), content: "once\n" }
): VcpToolCommand => ({
  toolId: "aio_file_operator",
  method,
  args,
  source: {
    serverId: "wss://fixture.invalid/ws?private=hidden",
    requestId: crypto.randomUUID(),
  },
});
const tools = () =>
  createBackendToolsClient({
    call: <M extends keyof ToolRuntimeRpc>(
      method: M,
      params: ToolRuntimeRpc[M]["params"]
    ) => services.call(method, params) as Promise<ToolRuntimeRpc[M]["result"]>,
  });
const client = () =>
  createVcpToolClient(
    {
      call: (method, params) =>
        services.call(method, params) as Promise<ToolTaskSnapshot>,
    },
    tools()
  );
async function config(value: unknown) {
  await fs.mkdir(path.join(root, "vcp-connector"), { recursive: true });
  await fs.writeFile(
    path.join(root, "vcp-connector/distributed-config.json"),
    JSON.stringify(value)
  );
}
async function approvePaths() {
  const saved = await services.fileSettings.read();
  await services.fileSettings.save({
    operationId: crypto.randomUUID(),
    expectedRevision: saved.revision,
    config: {
      ...saved.config,
      sandboxMode: "blacklist",
      blackListRules: [{ id: "approve", path: filename(), type: "approve" }],
    },
  });
}
async function accepted(c = command()) {
  return services.vcpTools.submit(c);
}
async function waiting(id: string) {
  return until(
    async () => (await tools().read(id)).snapshot,
    (s) => s.status === "waitingApproval"
  );
}
beforeEach(async () => {
  root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "aio-vcp-tools-"))
  );
  services = new BackendServices({ root });
  await services.initialize();
  await fs.mkdir(path.dirname(filename()), { recursive: true });
  await fs.writeFile(filename(), "initial\n");
});
afterEach(async () => {
  await services.shutdown();
  await fs.rm(root, { recursive: true, force: true });
});
it("executes backend file methods without a renderer registry and replays a server request exactly once after policy edits and worker restart", async () => {
  const input = command();
  const task = await accepted(input);
  expect(await tools().waitForTask(task.id)).toMatchObject({
    status: "completed",
    caller: "vcp",
    source: {
      kind: "vcp",
      server: "wss://fixture.invalid",
      requestId: input.source.requestId,
    },
  });
  expect(await fs.readFile(filename(), "utf8")).toBe("initial\nonce\n");
  await config({ autoRegisterTools: false });
  expect(
    (
      await accepted({
        ...input,
        source: {
          requestId: input.source.requestId,
          serverId: input.source.serverId,
        },
      })
    ).id
  ).toBe(task.id);
  await expect(
    accepted({ ...input, args: { ...input.args, content: "different" } })
  ).rejects.toMatchObject({ code: "OPERATION_CONFLICT" });
  expect(JSON.stringify((await tools().read(task.id)).snapshot)).not.toContain(
    "private=hidden"
  );
  await services.shutdown();
  services = new BackendServices({ root });
  await services.initialize();
  expect(await accepted(input)).toMatchObject({
    id: task.id,
    status: "completed",
  });
  expect(await fs.readFile(filename(), "utf8")).toBe("initial\nonce\n");
  await expect(accepted()).rejects.toMatchObject({
    code: "VCP_METHOD_NOT_EXPOSED",
  });
});
it("enforces saved explicit exposure, disabled methods, stopped tools and private-method boundaries", async () => {
  await config({
    autoRegisterTools: false,
    exposedToolIds: ["aio-file-operator:append_file"],
  });
  await expect(accepted()).rejects.toMatchObject({
    code: "VCP_METHOD_NOT_EXPOSED",
  });
  await config({
    autoRegisterTools: false,
    exposedToolIds: [
      "aio-file-operator:append_file",
      "aio-file-operator:write_file",
    ],
  });
  expect(await client().execute(command())).toMatchObject({ success: true });
  await config({
    autoRegisterTools: true,
    exposedToolIds: ["aio-file-operator:append_file"],
    disabledToolIds: ["aio-file-operator:append_file"],
  });
  await expect(accepted()).rejects.toMatchObject({
    code: "VCP_METHOD_NOT_EXPOSED",
  });
  await expect(
    accepted(command("external_file_transfer"))
  ).rejects.toMatchObject({ code: "METHOD_NOT_ALLOWED" });
  await expect(
    accepted({ ...command(), approvalGranted: true } as VcpToolCommand)
  ).rejects.toMatchObject({ code: "VCP_REQUEST_INVALID" });
  const settings = await tools().getSettings();
  await tools().saveSettings({
    ...settings,
    tools: {
      ...settings.tools,
      "aio-file-operator": { enabled: false, settings: {} },
    },
  });
  await expect(accepted()).rejects.toMatchObject({ code: "TOOL_DISABLED" });
});
it("uses backend aliases and typed argument preparation, including distributed-only methods", async () => {
  await services.registry.register({
    id: "protocol-probe",
    name: "Protocol probe",
    methods: [
      {
        metadata: {
          name: "inspect",
          protocolConfig: { vcpCommand: "Inspect" },
          distributedExposed: true,
          parameters: [
            { name: "count", type: "number", required: true },
            { name: "active", type: "boolean", required: true },
            { name: "payload", type: "object", required: true },
          ],
          returnType: "object",
        },
        invoke: (args) => args,
      },
    ],
  });
  const c = {
    ...command(),
    toolId: "protocol_probe",
    method: "Inspect",
    args: { count: "12", active: "false", payload: '{"key":1}' },
  };
  expect(await client().execute(c)).toEqual({
    count: 12,
    active: false,
    payload: { key: 1 },
  });
  await expect(
    tools().submitUser({
      operationId: crypto.randomUUID(),
      toolId: "protocol-probe",
      method: "inspect",
      args: c.args,
    })
  ).rejects.toMatchObject({ code: "METHOD_NOT_ALLOWED" });
  await expect(
    client().execute({
      ...c,
      source: { ...c.source, requestId: "invalid" },
      args: { ...c.args, active: "maybe" },
    })
  ).rejects.toMatchObject({ code: "INVALID_ARGUMENTS" });
});
it("retains real path approvals across observers and rechecks exposure after approval before any write", async () => {
  await approvePaths();
  const task = await accepted();
  const pending = await waiting(task.id);
  expect(pending.approval?.details).toMatchObject({
    接收端: "wss://fixture.invalid",
  });
  expect(await fs.readFile(filename(), "utf8")).toBe("initial\n");
  await config({ autoRegisterTools: false });
  await tools().resolveApproval({
    taskId: task.id,
    approvalId: pending.approval!.id,
    decision: "approve",
  });
  expect(await tools().waitForTask(task.id)).toMatchObject({
    status: "failed",
    error: { code: "VCP_METHOD_NOT_EXPOSED" },
  });
  expect(await fs.readFile(filename(), "utf8")).toBe("initial\n");
  await config({ autoRegisterTools: true });
  expect(
    await client().execute(command(), { onApproval: async () => "approve" })
  ).toMatchObject({ success: true });
  expect(await fs.readFile(filename(), "utf8")).toBe("initial\nonce\n");
  await expect(
    client().execute(command(), { onApproval: async () => "deny" })
  ).rejects.toMatchObject({ code: "APPROVAL_DENIED" });
  expect(await fs.readFile(filename(), "utf8")).toBe("initial\nonce\n");
});
it("cancels an observed pending task explicitly and rejects late approval without writing", async () => {
  await approvePaths();
  const controller = new AbortController();
  let pending: ToolTaskSnapshot | undefined;
  const reading = client().execute(command(), {
    signal: controller.signal,
    onApproval: async (task) => {
      pending = task;
      controller.abort(Error("connection closed"));
      return undefined;
    },
  });
  await expect(reading).rejects.toThrow("connection closed");
  expect(pending).toBeDefined();
  expect(await tools().waitForTask(pending!.id)).toMatchObject({
    status: "cancelled",
  });
  await expect(
    tools().resolveApproval({
      taskId: pending!.id,
      approvalId: pending!.approval!.id,
      decision: "approve",
    })
  ).rejects.toMatchObject({ code: "APPROVAL_CONFLICT" });
  expect(await fs.readFile(filename(), "utf8")).toBe("initial\n");
});
it("expires a detached approval in the backend deadline and keeps its durable receipt", async () => {
  await approvePaths();
  const runtime = new BackendVcpTools(root, services.tools, 150);
  const input = command();
  const receipt = await runtime.submit(input);
  const pending = await waiting(receipt.id);
  expect(await tools().waitForTask(receipt.id)).toMatchObject({
    status: "failed",
    error: { code: "DISTRIBUTED_TOOL_TIMEOUT" },
  });
  expect(await runtime.submit(input)).toMatchObject({
    id: receipt.id,
    status: "failed",
  });
  await expect(
    tools().resolveApproval({
      taskId: receipt.id,
      approvalId: pending.approval!.id,
      decision: "approve",
    })
  ).rejects.toThrow();
  expect(await fs.readFile(filename(), "utf8")).toBe("initial\n");
});
it("rejects malformed saved policy and preserves its original bytes", async () => {
  await config({ autoRegisterTools: "false" });
  const file = path.join(root, "vcp-connector/distributed-config.json");
  const original = await fs.readFile(file, "utf8");
  await expect(accepted()).rejects.toMatchObject({
    code: "VCP_CONFIG_INVALID",
  });
  expect(await fs.readFile(file, "utf8")).toBe(original);
  await fs.writeFile(file, '{"private-sentinel":');
  await expect(accepted()).rejects.toMatchObject({
    code: "VCP_CONFIG_INVALID",
  });
  expect(await fs.readFile(file, "utf8")).toBe('{"private-sentinel":');
});
