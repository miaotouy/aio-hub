// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, expect, it, vi } from "vitest";
import type { SkillManifest } from "@/shared/skills/types";
const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  read: vi.fn(),
  save: vi.fn(),
}));
vi.mock("@/services/backend-skills-client", () => ({
  invokeSkill: mocks.invoke,
}));
vi.mock("@/services/file-operator-settings-client", () => ({
  fileOperatorSettingsClient: { read: mocks.read, save: mocks.save },
}));
import { prepareAgentPreset } from "./prepareAgentPreset";
let installed: Partial<SkillManifest>[];
let available: boolean;
beforeEach(() => {
  vi.clearAllMocks();
  installed = [];
  available = true;
  mocks.invoke.mockImplementation(
    async (method: string, args?: { skillId: string }) => {
      if (method === "get_all_skill_manifests") return [...installed];
      if (method === "get_skill_agent_catalog")
        return available ? installed : [];
      if (method === "install_builtin_skill")
        installed.push({
          name: args!.skillId,
          basePath: "C:/data/skills/aio-guide",
          metadata: { installedFrom: "builtin" },
        });
    }
  );
  mocks.read.mockResolvedValue({
    revision: "saved",
    config: {
      allowedDirectories: ["C:/work"],
      sandboxMode: "whitelist",
      blackListRules: [{ path: "C:/private", type: "block" }],
    },
  });
  mocks.save.mockResolvedValue({ revision: "next" });
});

it("installs missing bundled material and adds its references to the existing file policy", async () => {
  await prepareAgentPreset({ builtinSkillIds: ["aio-guide"] });
  expect(mocks.invoke).toHaveBeenCalledWith("install_builtin_skill", {
    skillId: "aio-guide",
  });
  expect(mocks.save).toHaveBeenCalledWith({
    operationId: expect.any(String),
    expectedRevision: "saved",
    config: {
      allowedDirectories: ["C:/work", "C:/data/skills/aio-guide/references"],
      sandboxMode: "whitelist",
      blackListRules: [{ path: "C:/private", type: "block" }],
    },
  });
  mocks.invoke.mockClear();
  mocks.save.mockClear();
  mocks.read.mockResolvedValue({
    config: { allowedDirectories: ["C:/data/skills/aio-guide/references"] },
  });
  await prepareAgentPreset({ builtinSkillIds: ["aio-guide"] });
  expect(
    mocks.invoke.mock.calls.some(
      ([method]) => method === "install_builtin_skill"
    )
  ).toBe(false);
  expect(mocks.save).not.toHaveBeenCalled();
});

it("preserves an existing skill and reports disabled bindings without changing file policy", async () => {
  installed = [{ name: "aio-guide", basePath: "C:/custom" }];
  await prepareAgentPreset({ builtinSkillIds: ["aio-guide"] });
  expect(
    mocks.invoke.mock.calls.some(
      ([method]) => method === "install_builtin_skill"
    )
  ).toBe(false);
  expect(mocks.save).not.toHaveBeenCalled();
  available = false;
  await expect(
    prepareAgentPreset({ builtinSkillIds: ["aio-guide"] })
  ).rejects.toThrow("启用技能");
  expect(mocks.save).not.toHaveBeenCalled();
});
