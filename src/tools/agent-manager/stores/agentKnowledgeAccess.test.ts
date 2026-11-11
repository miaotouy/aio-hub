import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { useAgentStore } from "./agentStore";
import type { ChatAgent } from "../../../shared/agents/types";

const invoke = vi.hoisted(() => vi.fn());

vi.mock("@/platform/native/core", () => ({ invoke }));
vi.mock("@/composables/useLlmProfiles", () => ({
  useLlmProfiles: () => ({ enabledProfiles: { value: [] } }),
}));
vi.mock("../config/defaultAgentTemplate", () => ({
  createDefaultAgentTemplate: () => ({}),
}));
vi.mock("../composables/storage/useAgentStorage", () => ({
  useAgentStorage: () => ({
    getAgentDirPath: async (agentId: string) => `agents/${agentId}`,
  }),
}));
vi.mock("../services/agentExportService", () => ({ exportAgents: vi.fn() }));
vi.mock("../services/agentImportService", () => ({
  preflightImportAgents: vi.fn(),
  preflightParsedAgentImportBundle: vi.fn(),
  commitImportAgents: vi.fn(),
}));
vi.mock("../services/agentAssetService", () => ({
  importPresetAssetsInBackground: vi.fn(),
}));

describe("Agent Knowledge access lifecycle", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    invoke.mockReset();
    invoke.mockResolvedValue(false);
  });

  it("creates agents with the final access schema only", () => {
    const store = useAgentStore();
    store.persistAgent = vi.fn();

    const id = store.createAgent("agent", "profile", "model");
    const agent = store.getAgentById(id)!;

    expect(agent.knowledgeAccess).toEqual({
      enabled: false,
      allowedLibraryIds: [],
      allowSearchAll: false,
      allowDocumentRead: false,
      allowResearch: false,
    });
    expect(agent).not.toHaveProperty("knowledgeConfig");
    expect(agent).not.toHaveProperty("knowledgeSettings");
  });

  it("normalizes access and removes legacy fields on updates", () => {
    const store = useAgentStore();
    store.persistAgent = vi.fn();
    const id = store.createAgent("agent", "profile", "model");
    const agent = store.getAgentById(id)! as ChatAgent &
      Record<string, unknown>;
    agent.knowledgeConfig = { enabled: true };
    agent.knowledgeSettings = { defaultLimit: 4 };

    store.updateAgent(id, {
      knowledgeAccess: {
        enabled: true,
        allowedLibraryIds: [" library-a", "library-a", ""],
        allowSearchAll: true,
      },
      knowledgeConfig: { enabled: false },
    } as never);

    expect(agent.knowledgeAccess).toEqual({
      enabled: true,
      allowedLibraryIds: ["library-a"],
      allowSearchAll: true,
      allowDocumentRead: false,
      allowResearch: false,
    });
    expect(agent).not.toHaveProperty("knowledgeConfig");
    expect(agent).not.toHaveProperty("knowledgeSettings");
  });
});
