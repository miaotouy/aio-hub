// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AgentRepository } from "./repository";
import { AgentPrivateAssets } from "./private-assets";
import { sanitizeImportedAgent } from "./import-config";
import {
  createAgentManagementTool,
  AGENT_MANAGEMENT_TOOL_ID,
} from "./agent-tool";
import { FileReplacementJournals } from "../file-operator/transfer-journal";
import { createFileReader } from "../file-operator/file-access";
import { BackendToolRegistry } from "../tools/registry";
import type { ToolCallContext } from "../tools/types";
import type { ChatAgent } from "../../shared/agents/types";
import type { ToolArguments, ToolRuntimeRpc } from "../../shared/runtime/tools";
import { BackendServices } from "../services";
import { createBackendToolsClient } from "../../shared/runtime/tool-client";
import { getMessageText } from "../../shared/chat/content";
import { until } from "../tools/__tests__/fixture";

let home: string, root: string;
const owners: BackendServices[] = [];
const journals: FileReplacementJournals[] = [];
const pixel = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
);
const profiles = [
  {
    id: "profile",
    name: "Channel",
    models: [{ id: "model", name: "Chat model" }, { id: "other" }],
  },
];
beforeEach(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), "aio-agent-authoring-"));
  root = path.join(home, "app");
  await fs.mkdir(root);
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const owner of owners.splice(0)) await owner.shutdown();
  for (const journal of journals.splice(0)) await journal.close();
  await fs.rm(home, { recursive: true, force: true });
});
async function fixture() {
  const agents = new AgentRepository(root);
  const caller = sanitizeImportedAgent({
    id: "creator",
    name: "Creator",
    profileId: "profile",
    modelId: "model",
    createdAt: "2026-12-08T00:00:00Z",
  });
  await agents.save({
    agent: caller,
    operationId: crypto.randomUUID(),
    expectedRevision: null,
  });
  const journal = new FileReplacementJournals(root);
  journals.push(journal);
  const assets = new AgentPrivateAssets(root, undefined, journal);
  const readImage = vi.fn(async () => ({
    type: "image" as const,
    b64: `data:image/png;base64,${pixel.toString("base64")}`,
  }));
  const registry = new BackendToolRegistry({
    debug() {},
    info() {},
    warn() {},
    error() {},
  });
  const tool = createAgentManagementTool({
    agents,
    assets,
    registry,
    readImage,
    profiles: async () => profiles,
    files: createFileReader(root, async () => ({
      sandboxMode: "whitelist",
      allowedDirectories: [home],
      blackListRules: [],
      maxFileSize: 1024 * 1024,
    })),
  });
  const invoke = async (
    method: string,
    args: ToolArguments = {},
    extra: Partial<ToolCallContext> = {}
  ) => {
    const context: ToolCallContext = {
      agent: {
        id: caller.id,
        revision: 1,
        knowledgeAccess: caller.knowledgeAccess!,
      },
      taskId: crypto.randomUUID(),
      signal: new AbortController().signal,
      settings: {},
      reportProgress() {},
      requestApproval: vi.fn(async () => {}),
      ...extra,
    };
    return JSON.parse(
      JSON.stringify(
        await tool.methods
          .find((entry) => entry.metadata.name === method)!
          .invoke(args, context)
      )
    ) as {
      agent: ChatAgent;
      revision: number;
      asset_url?: string;
    };
  };
  return { agents, assets, readImage, invoke };
}

it("creates a saved usable character with caller model, system preset and greeting, and survives a fresh repository", async () => {
  const { invoke } = await fixture();
  const created = await invoke("create_agent", {
    name: "青绡",
    system_prompt: "温和少话。",
    greeting: "我在这里。",
  });
  const saved = (await new AgentRepository(root).get(created.agent.id))!;
  expect(saved).toMatchObject({
    name: "青绡",
    profileId: "profile",
    modelId: "model",
    repositoryRevision: 1,
    greetings: [{ role: "assistant", content: "我在这里。" }],
    defaultGreetingId: "agent-greeting",
  });
  expect(getMessageText(saved.presetMessages![0])).toBe("温和少话。");
  expect(saved.presetMessages![0]).toMatchObject({
    role: "system",
    isEnabled: true,
  });
  expect(saved.toolCallConfig?.enabled).toBe(false);
});

it("merges nested role settings and replaces arrays while rejecting stale updates and unavailable model bindings", async () => {
  const { invoke, agents } = await fixture();
  const { agent } = await invoke("create_agent", {
    name: "角色",
    config: {
      tags: ["旧"],
      toolCallConfig: { toolToggles: { process: true } },
    },
  });
  const updated = await invoke("update_agent", {
    agent_id: agent.id,
    expected_revision: 1,
    config: {
      tags: ["新"],
      modelId: "other",
      toolCallConfig: {
        enabled: true,
        toolToggles: { "agent-manager": true },
        skillAccess: { bindings: { drawing: { enabled: true } } },
      },
    },
    system_prompt: "更新人设",
    greeting: "你好",
  });
  expect(await agents.get(agent.id)).toMatchObject({
    repositoryRevision: 2,
    modelId: "other",
    tags: ["新"],
    toolCallConfig: {
      enabled: true,
      mode: "auto",
      toolToggles: { process: true, "agent-manager": true },
      skillAccess: { bindings: { drawing: { enabled: true } } },
    },
  });
  await expect(
    invoke("update_agent", {
      agent_id: agent.id,
      expected_revision: 1,
      config: { name: "陈旧草稿" },
    })
  ).rejects.toMatchObject({ code: "AGENT_REVISION_CONFLICT" });
  await expect(
    invoke("update_agent", {
      agent_id: agent.id,
      expected_revision: 2,
      config: { modelId: "missing" },
    })
  ).rejects.toMatchObject({ code: "AGENT_MODEL_UNAVAILABLE" });
  expect((await agents.get(agent.id))?.name).toBe("角色");
  await invoke("update_agent", {
    agent_id: agent.id,
    expected_revision: updated.revision,
    system_prompt: "",
    greeting: "",
  });
  expect(await agents.get(agent.id)).toMatchObject({
    presetMessages: [],
    greetings: [],
  });
});

it("copies a current-chat image into role storage, sets its avatar and keeps its reference after the source goes away", async () => {
  const { invoke, agents, readImage } = await fixture();
  const { agent } = await invoke("create_agent", { name: "角色" });
  const args = {
    agent_id: agent.id,
    expected_revision: 1,
    asset_id: "image-1",
    handle: "focused",
    group: "expressions",
    as_avatar: true,
  };
  await expect(
    invoke("add_asset", args, {
      chatSessionId: "chat",
      referenceMediaAssetIds: [],
    })
  ).rejects.toMatchObject({ code: "REFERENCE_NOT_IN_CONTEXT" });
  expect(readImage).not.toHaveBeenCalled();
  const saved = await invoke("add_asset", args, {
    chatSessionId: "chat",
    referenceMediaAssetIds: ["image-1"],
  });
  readImage.mockResolvedValueOnce({ type: "image", b64: "" });
  const role = (await agents.get(agent.id))!;
  expect(saved.asset_url).toBe("agent-asset://expressions/focused");
  expect(role.assets![0]).toMatchObject({
    id: "focused",
    type: "image",
    mimeType: "image/png",
    group: "expressions",
  });
  expect(
    await fs.readFile(
      path.join(root, "agent-manager/agents", agent.id, role.assets![0].path)
    )
  ).toEqual(pixel);
  expect(role.icon).toBe(role.assets![0].path);
  expect(role.avatarHistory).toHaveLength(1);
});

it("copies a local SVG avatar with file access authorization, preserves image history and leaves the original intact", async () => {
  const { invoke, agents } = await fixture();
  const { agent } = await invoke("create_agent", {
    name: "角色",
    config: { icon: "🌿", avatarHistory: ["previous.png"] },
  });
  const source = path.join(home, "portrait.svg");
  const svg = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>'
  );
  await fs.writeFile(source, svg);
  await invoke("add_asset", {
    agent_id: agent.id,
    expected_revision: 1,
    source_path: source,
    handle: "portrait",
    as_avatar: true,
  });
  const saved = (await agents.get(agent.id))!;
  expect(await fs.readFile(source)).toEqual(svg);
  expect(saved.assets![0]).toMatchObject({
    type: "image",
    mimeType: "image/svg+xml",
  });
  expect(saved.avatarHistory).toEqual([
    `appdata://agent-manager/agents/${agent.id}/${saved.icon}`,
    "previous.png",
  ]);
  expect(
    await fs.readFile(
      path.join(root, "agent-manager/agents", agent.id, saved.assets![0].path)
    )
  ).toEqual(svg);
});

it("reports the retained asset when a concurrent hall edit prevents its role configuration from saving", async () => {
  const { invoke, assets, agents } = await fixture();
  const { agent } = await invoke("create_agent", { name: "角色" });
  const original = assets.restoreBytes.bind(assets);
  vi.spyOn(assets, "restoreBytes").mockImplementation(async (...args) => {
    const result = await original(...args);
    await agents.save({
      agent: { ...agent, name: "大厅更新" },
      expectedRevision: 1,
      operationId: crypto.randomUUID(),
    });
    return result;
  });
  await expect(
    invoke(
      "add_asset",
      {
        agent_id: agent.id,
        expected_revision: 1,
        asset_id: "image-1",
        handle: "portrait",
      },
      { chatSessionId: "chat", referenceMediaAssetIds: ["image-1"] }
    )
  ).rejects.toMatchObject({
    code: "AGENT_ASSET_SAVED",
    details: {
      asset: {
        id: "portrait",
        path: expect.stringContaining("assets/import-"),
      },
    },
  });
  expect(await agents.get(agent.id)).toMatchObject({
    name: "大厅更新",
    repositoryRevision: 2,
  });
});

it("registers character management in backend discovery and applies the saved caller's tool permissions", async () => {
  const owner = new BackendServices({
    root,
    readExportProfiles: async () => profiles,
  });
  owners.push(owner);
  const creator = sanitizeImportedAgent({
    id: "creator",
    name: "Creator",
    profileId: "profile",
    modelId: "model",
    createdAt: "2026-12-08T00:00:00Z",
  });
  creator.toolCallConfig!.enabled = true;
  creator.toolCallConfig!.toolToggles[AGENT_MANAGEMENT_TOOL_ID] = true;
  creator.toolCallConfig!.autoApproveTools[AGENT_MANAGEMENT_TOOL_ID] = true;
  await owner.agents.save({
    agent: creator,
    expectedRevision: null,
    operationId: crypto.randomUUID(),
  });
  const client = createBackendToolsClient({
    async call<M extends keyof ToolRuntimeRpc>(
      method: M,
      payload: ToolRuntimeRpc[M]["params"]
    ) {
      return (await owner.call(method, payload)) as ToolRuntimeRpc[M]["result"];
    },
  });
  const directory = (await owner.call("tools.describeAgent", {
    agent: { id: creator.id },
    kind: "definitions",
  })) as { text: string };
  expect(directory.text).toContain("create_agent");
  const command = {
    operationId: crypto.randomUUID(),
    toolId: AGENT_MANAGEMENT_TOOL_ID,
    method: "create_agent",
    args: { name: "青绡" },
    agent: { id: creator.id },
  };
  const receipt = await client.submitAgent(command);
  const done = await client.waitForTask(receipt.id);
  expect(done).toMatchObject({
    status: "completed",
    result: { agent: { name: "青绡", profileId: "profile" } },
  });
  expect((await client.submitAgent(command)).id).toBe(receipt.id);
  await expect(
    owner.vcpTools.submit({
      toolId: AGENT_MANAGEMENT_TOOL_ID,
      method: "create_agent",
      args: { name: "远程角色" },
      source: { serverId: "test-server", requestId: "create-agent" },
    })
  ).rejects.toMatchObject({ code: "VCP_AGENT_CONTEXT_REQUIRED" });
  const permissioned = await client.submitAgent({
    ...command,
    operationId: crypto.randomUUID(),
    args: {
      name: "执行助手",
      config: {
        toolCallConfig: {
          enabled: true,
          approveAll: true,
          toolToggles: { process: true },
        },
      },
    },
  });
  const waiting = await until(
    () => client.read(permissioned.id),
    (value) => value.snapshot.status === "waitingApproval"
  );
  expect(waiting.snapshot.approval).toMatchObject({
    kind: "permission",
    title: "配置角色工具权限",
    details: { 工具配置: { approveAll: true } },
  });
  await client.resolveApproval({
    taskId: permissioned.id,
    approvalId: waiting.snapshot.approval!.id,
    decision: "deny",
  });
  expect(await client.waitForTask(permissioned.id)).toMatchObject({
    status: "failed",
  });
  expect((await owner.agents.list()).agents).toHaveLength(2);
  const saved = (await owner.agents.get(creator.id))!;
  saved.toolCallConfig!.toolToggles[AGENT_MANAGEMENT_TOOL_ID] = false;
  await owner.agents.save({
    agent: saved,
    expectedRevision: saved.repositoryRevision!,
    operationId: crypto.randomUUID(),
  });
  await expect(
    client.submitAgent({ ...command, operationId: crypto.randomUUID() })
  ).rejects.toMatchObject({ code: "AGENT_TOOL_DISABLED" });
});
