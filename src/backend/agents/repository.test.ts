// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import {
  LEGACY_WIZARD_WORKFLOW,
  WIZARD_WORKFLOW,
} from "../../shared/agents/config-wizard-workflow";
import { textMessageParts } from "../../shared/chat/content";
import { AgentRepository } from "./repository";
import { BackendServices } from "../services";
import {
  DEFAULT_AGENT_EXTENSION_CONFIG,
  DEFAULT_TOOL_CALL_CONFIG,
  type ChatAgent,
} from "../../shared/agents/types";

let root: string;
const fixture = (
  id = "agent-1"
): ChatAgent &
  Required<Pick<ChatAgent, "toolCallConfig" | "extensionConfig">> => ({
  id,
  name: "Agent",
  profileId: "profile",
  modelId: "model",
  createdAt: "2026-11-07T00:00:00Z",
  parameters: {},
  presetMessages: [],
  greetings: [],
  toolCallConfig: structuredClone(DEFAULT_TOOL_CALL_CONFIG),
  extensionConfig: structuredClone(DEFAULT_AGENT_EXTENSION_CONFIG),
});
async function put(relative: string, value: string | object) {
  const filename = path.join(root, relative);
  await fs.mkdir(path.dirname(filename), { recursive: true });
  await fs.writeFile(
    filename,
    typeof value === "string" ? value : JSON.stringify(value),
    "utf8"
  );
  return filename;
}
const save = (
  repository: AgentRepository,
  agent: ChatAgent,
  expectedRevision: number | null = agent.repositoryRevision ?? null,
  operationId = crypto.randomUUID()
) => repository.save({ agent, expectedRevision, operationId });
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-agents-"));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});

describe("Agent authoritative repository", () => {
  it("reads stable legacy asset identities without a write and persists them on the next edit", async () => {
    const legacy = {
      ...fixture(),
      assets: [
        {
          id: "tea",
          filename: "tea.png",
          path: "assets/tea.png",
          type: "image",
        },
      ],
    };
    const file = await put("agent-manager/agents/agent-1/agent.json", legacy);
    const first = (await new AgentRepository(root).get(legacy.id))!;
    const repository = new AgentRepository(root);
    const current = (await repository.get(legacy.id))!;
    const identity = current.assets![0].entryId;
    expect(identity).toBeTruthy();
    expect(first.assets![0].entryId).toBe(identity);
    expect(first.shortId).toMatch(/^[a-z0-9]{8}$/);
    expect(current.shortId).toBe(first.shortId);
    expect(current.repositoryRevision).toBe(1);
    expect(JSON.parse(await fs.readFile(file, "utf8"))).toEqual(legacy);
    current.assets![0].id = "teatime";
    await save(repository, current);
    expect(JSON.parse(await fs.readFile(file, "utf8")).assets[0].entryId).toBe(
      identity
    );
  });
  it("preserves a restored short ID, repairs old duplicates and owns IDs on every save", async () => {
    const repository = new AgentRepository(root);
    const restored = { ...fixture("agent-a"), shortId: "abc123xy" };
    await put("agent-manager/agents/agent-a/agent.json", restored);
    for (const id of ["agent-b", "agent-c"]) {
      await put(`agent-manager/repository/${id}.json`, {
        schema: 1,
        id,
        revision: 2,
        operations: {},
        document: { ...fixture(id), shortId: "dup123xy" },
        projection: { before: null, after: null },
      });
    }
    const snapshot = await repository.list();
    const codes = snapshot.agents.map((agent) => agent.shortId);
    expect(new Set(codes).size).toBe(3);
    expect(codes).toContain("abc123xy");
    expect(codes).toContain("dup123xy");
    const target = snapshot.agents.find(({ id }) => id === restored.id)!;
    const restarted = new AgentRepository(root);
    expect((await restarted.get(target.id))?.shortId).toBe("abc123xy");
    const draft = { ...target, name: "Renamed", shortId: "dup123xy" };
    const operationId = crypto.randomUUID();
    const receipt = await save(restarted, draft, 1, operationId);
    expect(receipt.shortId).toBe("abc123xy");
    expect(await save(repository, draft, 1, operationId)).toEqual(receipt);
    await expect(
      save(
        repository,
        {
          ...target,
          assetLibraries: [{ agentId: "agent-b", groupIds: [""] }],
        },
        2
      )
    ).rejects.toMatchObject({ code: "INVALID_AGENT" });
  });
  it("migrates legacy details and assets once, preserving originals and explicit deletion across restarts", async () => {
    const legacy = {
      ...fixture(),
      parameters: undefined,
      greetings: undefined,
      category: "编程",
      icon: "appdata://llm-chat/agents/agent-1/avatar.png",
    };
    const original = JSON.stringify(legacy, null, 4);
    const filename = await put("llm-chat/agents/agent-1/agent.json", original);
    await put("llm-chat/agents/agent-1/avatar.png", "image-data");
    const repository = new AgentRepository(root);
    const loaded = await repository.get("agent-1");
    expect(loaded).toMatchObject({
      id: "agent-1",
      parameters: {},
      greetings: [],
      category: "expert",
      repositoryRevision: 1,
    });
    expect(await fs.readFile(filename, "utf8")).toBe(original);
    expect(
      await fs.readFile(
        path.join(root, "agent-manager/agents/agent-1", loaded!.icon!),
        "utf8"
      )
    ).toBe("image-data");
    expect(
      await fs.readFile(
        path.join(root, "agent-manager/agents/agent-1/avatar.png"),
        "utf8"
      )
    ).toBe("image-data");
    const operationId = crypto.randomUUID();
    const removed = await repository.delete({
      id: "agent-1",
      expectedRevision: 1,
      operationId,
    });
    const restarted = new AgentRepository(root);
    expect((await restarted.list()).agents).toEqual([]);
    expect(
      await restarted.delete({
        id: "agent-1",
        expectedRevision: 1,
        operationId,
      })
    ).toEqual(removed);
    await expect(save(restarted, fixture())).rejects.toMatchObject({
      code: "AGENT_REVISION_CONFLICT",
    });
    expect(await fs.readFile(filename, "utf8")).toBe(original);
  });
  it("merges file grants once and requires review for mixed permissions", async () => {
    const repository = new AgentRepository(root);
    const agent = fixture();
    agent.toolCallConfig.methodToggles = {
      "aio-file-operator_copy_file": true,
      "aio-file-operator_move_file": false,
      "aio-file-operator_list_directory": true,
    };
    agent.toolCallConfig.autoApproveMethods = {
      "aio-file-operator_copy_file": true,
      "aio-file-operator_write_file": true,
      "aio-file-operator_append_file": true,
    };
    agent.toolCallConfig.overrides = {
      "aio-file-operator:copy_file": {
        enabled: true,
        description: "旧版复制说明",
      },
    };
    await save(repository, agent);
    const current = (await repository.get(agent.id))!;
    expect(current.toolCallConfig?.methodToggles).toEqual({
      "aio-file-operator_transfer": false,
      "aio-file-operator_inspect": true,
    });
    expect(current.toolCallConfig?.autoApproveMethods).toEqual({
      "aio-file-operator_transfer": false,
      "aio-file-operator_write": true,
    });
    expect(
      current.toolCallConfig?.overrides?.["aio-file-operator:transfer"]
    ).toMatchObject({
      enabled: false,
      description: expect.stringContaining("旧版复制说明"),
    });
    expect(
      (await new AgentRepository(root).get(agent.id))?.repositoryRevision
    ).toBe(current.repositoryRevision);
  });
  it("combines media grants without extending partial access or approval", async () => {
    const repository = new AgentRepository(root);
    const key = "media-generator:agent_generate";
    const all = Object.fromEntries(
      ["image", "video", "music", "speech"].map((kind) => [
        `${key}_${kind}`,
        true,
      ])
    );
    const agent = fixture();
    agent.toolCallConfig.methodToggles = all;
    agent.toolCallConfig.autoApproveMethods = { [`${key}_image`]: true };
    await save(repository, agent);
    const saved = await repository.get(agent.id);
    expect(saved?.toolCallConfig?.methodToggles).toEqual({ [key]: true });
    expect(saved?.toolCallConfig?.autoApproveMethods).toEqual({ [key]: false });
    const partial = fixture("partial");
    partial.toolCallConfig.methodToggles = { [`${key}_image`]: true };
    await save(repository, partial);
    expect(
      (await repository.get(partial.id))?.toolCallConfig?.methodToggles
    ).toEqual({ [key]: false });
  });
  it("cleans accepted and legacy bindings once and reports one startup summary", async () => {
    const existing = fixture();
    const legacy = fixture("legacy-agent");
    const override = { enabled: true, description: "keep description" };
    existing.toolCallConfig = {
      ...existing.toolCallConfig,
      toolToggles: { "directory-tree": true, "missing-plugin": true },
      autoApproveTools: { "directory-tree": true },
      methodToggles: {
        "directory-tree_read": false,
        "missing-plugin_read": true,
      },
      autoApproveMethods: { "directory-tree_read": true },
      toolSettings: {
        "directory-tree": { depth: 2 },
        "missing-plugin": { keep: true },
      },
      overrides: {
        "directory-tree": override,
        "directory-tree:read": override,
        "media-generator:generate_image": override,
        "media-generator:agent": override,
        "media-generator:agent:generate_image": override,
      },
    };
    legacy.extensionConfig.extensionToggles = {
      "directory-tree": true,
      "missing-plugin": false,
    };
    const oldTool = "llm-chat-agent-mgmt";
    existing.toolCallConfig.toolToggles![oldTool] = true;
    existing.toolCallConfig.autoApproveMethods![`${oldTool}_list_agents`] =
      true;
    const wizard = {
      id: "wizard-tools",
      name: "工具定义注入",
      parentId: null,
      childrenIds: [],
      role: "system" as const,
      status: "complete" as const,
      content: textMessageParts(LEGACY_WIZARD_WORKFLOW),
    };
    existing.presetMessages = [wizard];
    legacy.toolCallConfig.toolToggles = { [oldTool]: true };
    const custom = {
      ...wizard,
      content: textMessageParts(LEGACY_WIZARD_WORKFLOW + "用户补充"),
    };
    legacy.presetMessages = [custom];
    const currentRaw = JSON.stringify(existing);
    const currentFile = await put(
      "agent-manager/agents/agent-1/agent.json",
      JSON.stringify(existing, null, 4)
    );
    const currentHash = createHash("sha256").update(currentRaw).digest("hex");
    await put("agent-manager/repository/agent-1.json", {
      schema: 1,
      id: existing.id,
      revision: 3,
      document: existing,
      projection: { before: null, after: currentHash },
      operations: {},
    });
    const legacyFile = await put(
      "llm-chat/agents/legacy-agent/agent.json",
      legacy
    );
    const repository = new AgentRepository(root);
    const cleaned = await repository.get(existing.id);
    expect(cleaned?.repositoryRevision).toBe(4);
    expect(cleaned?.presetMessages?.[0].content).toEqual(
      textMessageParts(WIZARD_WORKFLOW)
    );
    const imported = await repository.get(legacy.id);
    expect(imported?.presetMessages?.[0].content).toEqual(custom.content);
    expect(imported?.toolCallConfig?.toolToggles).toEqual({});
    expect(cleaned?.toolCallConfig).toEqual({
      ...existing.toolCallConfig,
      toolToggles: { "missing-plugin": true },
      autoApproveTools: {},
      methodToggles: { "missing-plugin_read": true },
      autoApproveMethods: {},
      toolSettings: { "missing-plugin": { keep: true } },
      overrides: {
        "media-generator:agent": override,
        "media-generator:agent:generate_image": override,
      },
    });
    expect(
      JSON.parse(await fs.readFile(currentFile, "utf8")).toolCallConfig
    ).toEqual(cleaned?.toolCallConfig);
    expect(
      (await repository.get(legacy.id))?.extensionConfig?.extensionToggles
    ).toEqual({ "missing-plugin": false });
    expect(JSON.parse(await fs.readFile(legacyFile, "utf8"))).toEqual(legacy);
    await repository.list(); // Internal readers leave the notification for a window.
    expect((await repository.list(true)).retiredBindingsCleanup).toEqual({
      agents: expect.arrayContaining([
        {
          name: existing.name,
          changes: expect.arrayContaining([
            "已移除旧绑定：目录树",
            "已移除旧绑定：媒体生成（旧模型方法）",
            "配置向导已改为生成可导入的 YAML",
          ]),
        },
        {
          name: legacy.name,
          changes: [
            "已移除旧绑定：智能体配置编辑（旧版）",
            "已移除旧绑定：目录树",
          ],
        },
      ]),
    });
    expect(
      (await repository.list(true)).retiredBindingsCleanup
    ).toBeUndefined();
    const restarted = new AgentRepository(root);
    expect(await restarted.get(existing.id)).toEqual(cleaned);
    expect((await restarted.list(true)).retiredBindingsCleanup).toBeUndefined();
  });

  it("cleans new saves and external refreshes while keeping unrelated edits", async () => {
    const repository = new AgentRepository(root);
    const agent = fixture();
    agent.toolCallConfig.autoApproveTools = { "directory-tree": true };
    const receipt = await save(repository, agent);
    expect(
      (await repository.get(agent.id))?.toolCallConfig?.autoApproveTools
    ).toEqual({});
    expect(
      (await repository.list(true)).retiredBindingsCleanup?.agents[0].changes
    ).toEqual(["已移除旧绑定：目录树"]);
    const file = await put("agent-manager/agents/agent-1/agent.json", {
      ...agent,
      name: "Renamed externally",
      toolCallConfig: {
        ...agent.toolCallConfig,
        autoApproveTools: {},
        toolToggles: { "json-formatter": true },
      },
    });
    const refreshed = await repository.refreshFile({
      operationId: crypto.randomUUID(),
      id: agent.id,
      expectedRevision: receipt.revision,
    });
    expect(refreshed.agent?.name).toBe("Renamed externally");
    expect(refreshed.agent?.toolCallConfig?.toolToggles).toEqual({});
    expect(JSON.parse(await fs.readFile(file, "utf8"))).toMatchObject({
      name: "Renamed externally",
      toolCallConfig: { toolToggles: {} },
    });
    expect(
      (await repository.list(true)).retiredBindingsCleanup?.agents[0].changes
    ).toEqual(["已移除旧绑定：JSON 格式化"]);
  });

  it("uses the current module before historical copies and keeps unreadable indexed entities visible as issues", async () => {
    await put("agent-manager/agents/agent-1.json", {
      ...fixture(),
      name: "Current",
      icon: "legacy.png",
    });
    await put("agent-manager/agents/legacy.png", "flat-avatar");
    await put("llm-chat/agents/agent-1/agent.json", {
      ...fixture(),
      name: "Old",
    });
    await put("llm-chat/agents/agent-1/assets/old-picture.png", "old-picture");
    await put("llm-chat/agents/shared-assets/preview.png", "shared-image");
    await put("agent-manager/agents-index.json", {
      agents: [{ id: "agent-1" }, { id: "broken" }],
    });
    await put("agent-manager/agents/broken/agent.json", "{broken");
    const result = await new AgentRepository(root).list();
    expect(result.agents.map((agent) => agent.name)).toEqual(["Current"]);
    expect(result.indexedCount).toBe(2);
    expect(
      await fs.readFile(
        path.join(root, "agent-manager/agents/agent-1/legacy.png"),
        "utf8"
      )
    ).toBe("flat-avatar");
    expect(
      await fs.readFile(
        path.join(root, "agent-manager/agents/agent-1/assets/old-picture.png"),
        "utf8"
      )
    ).toBe("old-picture");
    expect(result.issues).toEqual([expect.objectContaining({ id: "broken" })]);
  });
  it("serializes separate owners, rejects stale drafts, and replays accepted writes without advancing versions", async () => {
    const first = new AgentRepository(root),
      second = new AgentRepository(root);
    await save(first, fixture());
    const a = (await first.get("agent-1"))!,
      b = (await second.get("agent-1"))!;
    const operationId = crypto.randomUUID();
    a.name = "A";
    b.name = "B";
    const results = await Promise.allSettled([
      save(first, a, 1, operationId),
      save(second, b),
    ]);
    expect(results.map((result) => result.status)).toEqual([
      "fulfilled",
      "rejected",
    ]);
    expect(results[1]).toMatchObject({
      reason: { code: "AGENT_REVISION_CONFLICT" },
    });
    expect(
      await save(
        second,
        Object.fromEntries(Object.entries(a).reverse()) as ChatAgent,
        1,
        operationId
      )
    ).toMatchObject({
      revision: 2,
    });
    await expect(save(second, b, 1, operationId)).rejects.toMatchObject({
      code: "AGENT_OPERATION_REUSED",
    });
    expect(await second.get("agent-1")).toMatchObject({
      name: "A",
      repositoryRevision: 2,
    });
  });
  it("rebases patches, preserves removed fields and rejects only overlapping changes", async () => {
    const repository = new AgentRepository(root);
    await save(repository, {
      ...fixture(),
      description: "old",
      parameters: { temperature: 0.3 },
    });
    const initial = (await repository.get("agent-1"))!;
    const change = {
      id: initial.id,
      operationId: crypto.randomUUID(),
      expectedRevision: 1,
      edits: [
        { key: "description", before: "old" },
        {
          key: "parameters",
          before: initial.parameters,
          after: { temperature: 0.7 },
        },
      ],
    };
    await save(repository, {
      ...initial,
      name: "Other window",
      parameters: { ...initial.parameters, topP: 0.4 },
    });
    const saved = await repository.patch(change);
    expect(saved).toMatchObject({
      name: "Other window",
      parameters: { temperature: 0.7, topP: 0.4 },
      repositoryRevision: 3,
    });
    expect(saved.description).toBeUndefined();
    expect(await repository.patch(change)).toEqual(saved);
    await expect(
      repository.patch({
        ...change,
        operationId: crypto.randomUUID(),
        edits: [
          {
            key: "parameters",
            before: initial.parameters,
            after: { temperature: 0.9 },
          },
        ],
      })
    ).rejects.toMatchObject({ code: "AGENT_REVISION_CONFLICT" });
    expect(await new AgentRepository(root).get(initial.id)).toEqual(saved);
  });
  it("notifies an open window on file edits and combines a later missed edit with a parameter patch", async () => {
    const notify = vi.fn();
    const repository = new AgentRepository(root, notify);
    await save(repository, fixture());
    const file = path.join(root, "agent-manager/agents/agent-1/agent.json");
    const original = JSON.parse(await fs.readFile(file, "utf8"));
    await repository.watchFiles((action) => action());
    try {
      notify.mockClear();
      const edited = { ...original, name: "Outside" };
      await fs.writeFile(file, JSON.stringify(edited));
      await vi.waitFor(() => expect(notify).toHaveBeenCalled(), {
        timeout: 4000,
      });
      expect(await repository.get("agent-1")).toMatchObject({
        name: "Outside",
        repositoryRevision: 2,
      });
      expect(await fs.readFile(file, "utf8")).toBe(JSON.stringify(edited));
    } finally {
      repository.stopWatching();
    }
    await fs.writeFile(
      file,
      JSON.stringify({ ...original, name: "Offline edit" })
    );
    const updated = await repository.patch({
      id: "agent-1",
      operationId: crypto.randomUUID(),
      expectedRevision: 1,
      edits: [{ key: "parameters", before: {}, after: { temperature: 0.7 } }],
    });
    expect(updated).toMatchObject({
      name: "Offline edit",
      parameters: { temperature: 0.7 },
      repositoryRevision: 4,
    });
    await fs.writeFile(file, "{");
    expect(await repository.get("agent-1")).toEqual(updated);
    expect(await fs.readFile(file, "utf8")).toBe("{");
  });
  it("keeps tool grants pending until the exact external file is confirmed", async () => {
    const repository = new AgentRepository(root);
    await save(repository, fixture());
    const file = path.join(root, "agent-manager/agents/agent-1/agent.json");
    const edit = JSON.parse(await fs.readFile(file, "utf8"));
    edit.toolCallConfig.autoApproveTools = { process: true };
    await fs.writeFile(file, JSON.stringify(edit));
    expect((await repository.get("agent-1"))?.repositoryRevision).toBe(1);
    const refresh = (expectedFileHash?: string) =>
      repository.refreshFile({
        id: "agent-1",
        operationId: crypto.randomUUID(),
        expectedRevision: 1,
        expectedFileHash,
      });
    const { review } = await refresh();
    expect(review?.changes.length).toBeGreaterThan(0);
    expect((await repository.get("agent-1"))?.repositoryRevision).toBe(1);
    await fs.writeFile(file, JSON.stringify({ ...edit, name: "Further edit" }));
    await expect(refresh(review!.fileHash)).rejects.toMatchObject({
      code: "AGENT_EXTERNAL_CHANGED",
    });
    const confirmed = await refresh((await refresh()).review!.fileHash);
    expect(confirmed.agent?.toolCallConfig?.autoApproveTools.process).toBe(
      true
    );
  });
  it("records usage across restarts without publishing or invalidating the agent draft", async () => {
    const repository = new AgentRepository(root);
    await save(repository, fixture());
    const draft = (await repository.get("agent-1"))!;
    const filename = path.join(root, "agent-manager/agents/agent-1/agent.json");
    const original = await fs.readFile(filename, "utf8");
    const at = await repository.markUsed(draft.id);
    expect(await fs.readFile(filename, "utf8")).toEqual(original);
    const restarted = new AgentRepository(root);
    expect((await restarted.list()).usage?.[draft.id]).toBe(at);
    expect(
      (await save(restarted, { ...draft, name: "Changed" })).revision
    ).toBe(2);
    await fs.writeFile(filename, "external edit in progress");
    await restarted.markUsed(draft.id);
    expect(await fs.readFile(filename, "utf8")).toBe(
      "external edit in progress"
    );
  });
  it("reloads a published file from a stale window but still checks real imports and previews", async () => {
    const repository = new AgentRepository(root);
    await save(repository, fixture());
    const preview = await repository.previewFile("agent-1");
    await save(repository, { ...preview.document, name: "Latest" });
    const refresh = (expectedRevision: number, expectedFileHash?: string) =>
      repository.refreshFile({
        id: "agent-1",
        operationId: crypto.randomUUID(),
        expectedRevision,
        expectedFileHash,
      });
    for (const revision of [1, 2]) {
      expect((await refresh(revision)).agent).toMatchObject({
        name: "Latest",
        repositoryRevision: 2,
      });
    }
    await expect(refresh(1, preview.fileHash)).rejects.toMatchObject({
      code: "AGENT_REVISION_CONFLICT",
    });
    await put("agent-manager/agents/agent-1/agent.json", {
      ...fixture(),
      name: "External",
    });
    await expect(refresh(1)).rejects.toMatchObject({
      code: "AGENT_REVISION_CONFLICT",
    });
    expect((await repository.get("agent-1"))?.name).toBe("Latest");
  });
  it("imports external edits explicitly with CAS and retains canonical data when the projection is missing", async () => {
    const repository = new AgentRepository(root);
    await save(repository, fixture());
    const draft = (await repository.get("agent-1"))!;
    const external = { ...fixture(), name: "External", shortId: "foreign1" };
    const filename = await put(
      "agent-manager/agents/agent-1/agent.json",
      external
    );
    expect((await repository.get("agent-1"))?.name).toBe("Agent");
    await expect(
      save(repository, { ...draft, name: "Draft" })
    ).rejects.toMatchObject({ code: "AGENT_EXTERNAL_CHANGED" });
    const preview = await repository.previewFile(draft.id);
    expect(preview.document.name).toBe("External");
    expect(preview.document.shortId).toBe(draft.shortId);
    expect((await repository.get(draft.id))?.name).toBe("Agent");
    await fs.writeFile(
      filename,
      JSON.stringify({ ...external, name: "Later" })
    );
    await expect(
      repository.refreshFile({
        id: draft.id,
        expectedRevision: 1,
        operationId: crypto.randomUUID(),
        expectedFileHash: preview.fileHash,
      })
    ).rejects.toMatchObject({ code: "AGENT_EXTERNAL_CHANGED" });
    await fs.writeFile(filename, JSON.stringify(external));
    const refreshed = await repository.refreshFile({
      id: draft.id,
      expectedRevision: 1,
      operationId: crypto.randomUUID(),
    });
    expect(refreshed.agent).toMatchObject({
      name: "External",
      shortId: draft.shortId,
      repositoryRevision: 2,
    });
    await expect(save(repository, draft)).rejects.toMatchObject({
      code: "AGENT_REVISION_CONFLICT",
    });
    // A file editor may reformat the imported source before the app has
    // published its added defaults. The source still describes the same agent.
    await fs.writeFile(filename, JSON.stringify(external, null, 4));
    expect((await repository.list()).issues).toEqual([]);
    await fs.unlink(filename);
    expect(
      await repository.refreshFile({
        id: draft.id,
        expectedRevision: 2,
        operationId: crypto.randomUUID(),
      })
    ).toEqual({ agent: null, missing: true, removed: false });
    const restarted = new AgentRepository(root);
    const rebuilt = (await restarted.get(draft.id))!;
    expect(rebuilt).toMatchObject({ name: "External", repositoryRevision: 2 });
    await save(restarted, { ...rebuilt, name: "Edited" });
    expect(JSON.parse(await fs.readFile(filename, "utf8")).name).toBe("Edited");
  });
  it("recovers an accepted write after projection I/O failure and backend restart", async () => {
    const repository = new AgentRepository(root);
    const rename = fs.rename.bind(fs);
    const fault = vi
      .spyOn(fs, "rename")
      .mockImplementation(async (source, target) => {
        if (String(target).endsWith(`${path.sep}agent.json`))
          throw Object.assign(new Error("projection unavailable"), {
            code: "EACCES",
          });
        return rename(source, target);
      });
    const agent = fixture();
    const operationId = crypto.randomUUID();
    const receipt = await save(repository, agent, null, operationId);
    expect(receipt.revision).toBe(1);
    fault.mockRestore();
    const restarted = new AgentRepository(root);
    expect(await restarted.get(agent.id)).toMatchObject({
      name: "Agent",
      repositoryRevision: 1,
    });
    expect(await save(restarted, agent, null, operationId)).toEqual(receipt);
    expect(
      JSON.parse(
        await fs.readFile(
          path.join(root, "agent-manager/agents/agent-1/agent.json"),
          "utf8"
        )
      )
    ).toMatchObject({ name: "Agent" });
    const latest = (await restarted.get(agent.id))!;
    await save(restarted, { ...latest, name: "Next" });
    expect(
      JSON.parse(
        await fs.readFile(
          path.join(root, "agent-manager/agents/agent-1/agent.json"),
          "utf8"
        )
      )
    ).toMatchObject({ name: "Next" });
  });
  it("retains the accepted document when an interrupted later write fails before commit", async () => {
    const repository = new AgentRepository(root);
    await save(repository, fixture());
    const draft = (await repository.get("agent-1"))!;
    const rename = fs.rename.bind(fs);
    vi.spyOn(fs, "rename").mockImplementation(async (source, target) => {
      if (String(target).includes(`${path.sep}repository${path.sep}`))
        throw new Error("disk unavailable");
      return rename(source, target);
    });
    await expect(save(repository, { ...draft, name: "Lost" })).rejects.toThrow(
      "disk unavailable"
    );
    vi.restoreAllMocks();
    expect(await new AgentRepository(root).get(draft.id)).toMatchObject({
      name: "Agent",
      repositoryRevision: 1,
    });
  });
  it("validates completeness and confines RPC identities to the host-owned root", async () => {
    const services = new BackendServices({ root });
    try {
      await expect(
        services.call("agents.save", {
          operationId: crypto.randomUUID(),
          expectedRevision: null,
          agent: { ...fixture(), parameters: undefined },
        })
      ).rejects.toMatchObject({ code: "INVALID_AGENT" });
      await expect(
        services.call("agents.get", { id: "../escape" })
      ).rejects.toMatchObject({ code: "INVALID_AGENT_ID" });
      await services.call("agents.save", {
        operationId: crypto.randomUUID(),
        expectedRevision: null,
        agent: fixture(),
      });
      expect(await services.call("agents.list", null)).toMatchObject({
        indexedCount: 1,
        agents: [expect.objectContaining({ repositoryRevision: 1 })],
      });
    } finally {
      await services.shutdown();
    }
  });
});

// Protect invalidation after durable acceptance; observer failures and receipt replay cannot change repository semantics.
it("publishes only committed Agent mutations, including baseline admission and external-file refresh", async () => {
  const changed = vi.fn(),
    repository = new AgentRepository(root, changed),
    operationId = crypto.randomUUID();
  const command = { operationId, expectedRevision: null, agent: fixture() };
  await repository.save(command);
  expect(changed).toHaveBeenCalledTimes(1);
  await repository.save(command);
  await repository.list();
  await repository.get("agent-1");
  expect(changed).toHaveBeenCalledTimes(1);
  await expect(
    save(repository, { ...fixture(), name: "Stale" }, 5)
  ).rejects.toMatchObject({ code: "AGENT_REVISION_CONFLICT" });
  expect(changed).toHaveBeenCalledTimes(1);
  await put("agent-manager/agents/agent-1/agent.json", {
    ...fixture(),
    name: "External",
  });
  await repository.refreshFile({
    id: "agent-1",
    operationId: crypto.randomUUID(),
    expectedRevision: 1,
  });
  expect(changed).toHaveBeenCalledTimes(2);
  await repository.delete({
    id: "agent-1",
    operationId: crypto.randomUUID(),
    expectedRevision: 2,
  });
  expect(changed).toHaveBeenCalledTimes(3);
  await repository.materializeMissing(fixture());
  expect(changed).toHaveBeenCalledTimes(4);
  await repository.materializeMissing(fixture());
  expect(changed).toHaveBeenCalledTimes(4);
});
it("keeps acceptance durable when a projection observer throws and emits nothing for a rejected disk commit", async () => {
  const changed = vi.fn(() => {
      throw Error("detached observer");
    }),
    repository = new AgentRepository(root, changed);
  await expect(save(repository, fixture())).resolves.toMatchObject({
    revision: 1,
  });
  expect(changed).toHaveBeenCalledOnce();
  const rename = fs.rename.bind(fs);
  vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
    if (String(to).includes(`${path.sep}repository${path.sep}`))
      throw Error("disk unavailable");
    return rename(from, to);
  });
  await expect(
    save(repository, { ...fixture(), name: "Lost" }, 1)
  ).rejects.toThrow("disk unavailable");
  expect(changed).toHaveBeenCalledOnce();
  vi.restoreAllMocks();
  expect((await repository.get("agent-1"))!.name).toBe("Agent");
});

it("bounds accumulated retry receipts on the next edit while retaining migration backups across saves and external refresh", async () => {
  const agent = fixture();
  const original = JSON.stringify(agent);
  const projection = await put(
    "agent-manager/agents/agent-1/agent.json",
    original
  );
  const repository = new AgentRepository(root);
  const draft = (await repository.get(agent.id))!;
  const backups = path.join(root, "agent-manager/repository-backups/agent-1");
  const before = await fs.readdir(backups);
  expect(before).toHaveLength(1);
  const authority = path.join(root, "agent-manager/repository/agent-1.json");
  const record = JSON.parse(await fs.readFile(authority, "utf8"));
  record.operations = Object.fromEntries(
    Array.from({ length: 200 }, (_, index) => [
      "old-" + index,
      {
        fingerprint: "a".repeat(64),
        receipt: { id: agent.id, revision: 1, deleted: false },
      },
    ])
  );
  await fs.writeFile(authority, JSON.stringify(record));
  const command = {
    operationId: "1",
    expectedRevision: draft.repositoryRevision!,
    agent: { ...draft, name: "Edited" },
  };
  const accepted = await repository.save(command);
  expect(await new AgentRepository(root).save(command)).toEqual(accepted);
  expect(
    Object.keys(JSON.parse(await fs.readFile(authority, "utf8")).operations)
  ).toHaveLength(64);
  const external = { ...(await repository.get(agent.id))!, name: "External" };
  await fs.writeFile(projection, JSON.stringify(external));
  const refreshed = await repository.refreshFile({
    id: agent.id,
    operationId: "refresh",
    expectedRevision: accepted.revision,
  });
  expect(refreshed.agent?.name).toBe("External");
  expect(await fs.readdir(backups)).toEqual(before);
  expect(await fs.readFile(path.join(backups, before[0]), "utf8")).toBe(
    original
  );
});

it("preserves module configs and unavailable source ownership across saves and reloads", async () => {
  const repository = new AgentRepository(root);
  const agent = {
    ...fixture(),
    moduleConfig: {
      "vcp-connector": {
        memory: { enabled: false, directiveText: "《《工作日记本》》" },
      },
      future: { raw: [1] },
    },
    presetSources: ["future:memory" as const],
  };
  await save(repository, agent);
  const reopened = new AgentRepository(root);
  const saved = (await reopened.get(agent.id))!;
  expect(saved.moduleConfig).toEqual(agent.moduleConfig);
  expect(saved.presetSources).toEqual(agent.presetSources);
});
