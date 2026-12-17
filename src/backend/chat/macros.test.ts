// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { it, expect, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createBackendMacroScope } from "./macros";
import { BackendServices } from "../services";
import {
  DEFAULT_TOOL_CALL_CONFIG,
  DEFAULT_AGENT_EXTENSION_CONFIG,
} from "../../shared/agents/types";

it("preserves dollar signs in forwarded Markdown when expanding input macros", async () => {
  const scope = createBackendMacroScope({
    userProfile: null,
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    errorHandler: { handle: vi.fn() },
  });
  try {
    const input = "公式用 `$x$` 或 `$$x$$`，原文含 $& 和 $'";
    expect(
      await scope.processText("<details>{{input}}</details>", { input })
    ).toBe(`<details>${input}</details>`);
  } finally {
    await scope.dispose();
  }
});

it("binds each assembly to its accepted Agent/profile and cancels it on backend shutdown", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "aiohub-macro-owner-"));
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const owner = new BackendServices({
    root,
    listKnowledgeLibraries: async () => {
      entered();
      await gate;
      return [];
    },
  });
  try {
    const profile = {
      id: "persona",
      name: "Accepted persona",
      content: "Profile context",
      regexConfig: { presets: [] },
      enabled: true,
      createdAt: "2026-11-07",
    };
    await owner.userProfiles.save({
      operationId: crypto.randomUUID(),
      expectedRevision: null,
      profile,
    });
    const settings = await owner.userProfiles.list();
    await owner.userProfiles.selectGlobal({
      operationId: crypto.randomUUID(),
      expectedRevision: settings.settingsRevision,
      globalProfileId: profile.id,
    });
    const agent = {
      id: "macro-agent",
      name: "Accepted Agent",
      profileId: "profile",
      modelId: "model",
      createdAt: "2026-11-07",
      parameters: {},
      knowledgeAccess: {
        enabled: true,
        allowedLibraryIds: ["library"],
        allowSearchAll: true,
        allowResearch: false,
        allowDocumentRead: false,
      },
      presetMessages: [],
      greetings: [],
      toolCallConfig: structuredClone(DEFAULT_TOOL_CALL_CONFIG),
      extensionConfig: structuredClone(DEFAULT_AGENT_EXTENSION_CONFIG),
    };
    const receipt = await owner.agents.save({
      operationId: crypto.randomUUID(),
      expectedRevision: null,
      agent,
    });
    const old = await owner.createAgentMacroScope(
      {
        id: agent.id,
        expectedRevision: receipt.revision,
      },
      undefined,
      { "--primary-color": "#123456" }
    );
    expect(await old.processText("{{user}} / {{char}}")).toBe(
      "Accepted persona / Accepted Agent"
    );
    await owner.agents.save({
      operationId: crypto.randomUUID(),
      expectedRevision: receipt.revision,
      agent: { ...agent, name: "Updated Agent" },
    });
    const stored = (await owner.userProfiles.get(profile.id))!;
    await owner.userProfiles.save({
      operationId: crypto.randomUUID(),
      expectedRevision: stored.repositoryRevision!,
      profile: { ...stored, name: "Updated persona" },
    });
    expect(await old.processText("{{user}} / {{char}}")).toBe(
      "Accepted persona / Accepted Agent"
    );
    const current = await owner.createAgentMacroScope(
      { id: agent.id },
      undefined,
      { "--primary-color": "#abcdef" }
    );
    expect(await old.processText("{{cssvar::primary-color}}")).toBe("#123456");
    expect(
      await current.processText(
        "{{cssvar::--primary-color}} / {{cssvar::missing}}"
      )
    ).toBe("#abcdef / (未定义: --missing)");
    expect(await current.processText("{{user}} / {{char}}")).toBe(
      "Updated persona / Updated Agent"
    );
    await current.dispose();
    const reading = old.processText("{{knowledge_list}}");
    const canceled = expect(reading).rejects.toMatchObject({
      name: "AbortError",
    });
    await started;
    let closed = false;
    const closing = owner.shutdown().then(() => {
      closed = true;
    });
    await canceled;
    await new Promise((resolve) => setImmediate(resolve));
    expect(closed).toBe(false);
    release();
    await closing;
    await expect(old.processText("{{char}}")).rejects.toMatchObject({
      name: "AbortError",
    });
    await expect(
      owner.createAgentMacroScope({ id: agent.id })
    ).rejects.toMatchObject({ name: "AbortError" });
  } finally {
    release();
    await owner.shutdown();
    const absolute = path.resolve(root);
    const relative = path.relative(path.resolve(os.tmpdir()), absolute);
    if (relative && !relative.startsWith("..") && !path.isAbsolute(relative))
      await fs.rm(absolute, { recursive: true, force: true });
  }
});
