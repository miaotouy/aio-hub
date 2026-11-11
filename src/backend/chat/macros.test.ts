// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { it, expect } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { BackendServices } from "../services";
import {
  DEFAULT_TOOL_CALL_CONFIG,
  DEFAULT_AGENT_EXTENSION_CONFIG,
} from "../../shared/agents/types";

it("binds each assembly to its accepted Agent/profile and cancels it on backend shutdown", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "aiohub-macro-owner-"));
  const owner = new BackendServices({ root });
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
    const old = await owner.createAgentMacroScope({
      id: agent.id,
      expectedRevision: receipt.revision,
    });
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
    const current = await owner.createAgentMacroScope({ id: agent.id });
    expect(await current.processText("{{user}} / {{char}}")).toBe(
      "Updated persona / Updated Agent"
    );
    current.dispose();
    await owner.shutdown();
    await expect(old.processText("{{char}}")).rejects.toMatchObject({
      name: "AbortError",
    });
    await expect(
      owner.createAgentMacroScope({ id: agent.id })
    ).rejects.toMatchObject({ name: "AbortError" });
  } finally {
    await owner.shutdown();
    const absolute = path.resolve(root);
    const relative = path.relative(path.resolve(os.tmpdir()), absolute);
    if (relative && !relative.startsWith("..") && !path.isAbsolute(relative))
      await fs.rm(absolute, { recursive: true, force: true });
  }
});
