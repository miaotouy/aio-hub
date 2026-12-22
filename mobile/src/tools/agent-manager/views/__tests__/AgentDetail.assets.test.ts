// @vitest-environment jsdom

import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { createPinia } from "pinia";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMemoryHistory, createRouter, RouterView } from "vue-router";
import i18n from "@/i18n";
import agentManager from "@/tools/agent-manager/agent-manager.registry";
import { useAgentStorage } from "@/tools/agent-manager/composables/useAgentStorage";
import type { ChatAgent } from "@/tools/agent-manager/types/agent";
import {
  normalizeAgentAttachmentRefs,
  resolveAgentAttachmentParts,
} from "@/tools/llm-chat/core/context-utils/preset-attachment-resolver";

const mock = vi.hoisted(() => ({
  files: new Map<string, string | Uint8Array>(),
  dirs: new Set<string>(),
  failSave: false,
  failCleanup: false,
  dialog: vi.fn(),
  message: vi.fn(),
}));

vi.mock("@tauri-apps/api/path", () => ({
  join: async (...parts: string[]) => parts.join("/"),
  appDataDir: async () => "/synthetic",
}));

vi.mock("@tauri-apps/plugin-fs", () => ({
  exists: async (path: string) => mock.files.has(path) || mock.dirs.has(path),
  mkdir: async (path: string) => {
    mock.dirs.add(path);
  },
  readDir: async () => {
    throw new Error("Unexpected synthetic directory scan");
  },
  readTextFile: async (path: string) => {
    const value = mock.files.get(path);
    if (typeof value !== "string")
      throw new Error(`Missing fixture text ${path}`);
    return value;
  },
  readFile: async (path: string) => {
    const value = mock.files.get(path);
    if (value === undefined || typeof value === "string")
      throw new Error(`Missing fixture bytes ${path}`);
    return value.slice();
  },
  writeTextFile: async (path: string, text: string) => {
    if (mock.failSave && path.endsWith("/agent.json"))
      throw new Error("Write failed");
    mock.files.set(path, text);
  },
  writeFile: async (path: string, bytes: Uint8Array) => {
    mock.files.set(path, bytes.slice());
  },
  remove: async (path: string) => {
    if (mock.failCleanup) throw new Error("Remove failed");
    if (!mock.files.delete(path))
      throw new Error(`Missing fixture file ${path}`);
  },
}));

vi.mock("@/tools/llm-api/stores/llmProfiles", () => ({
  useLlmProfilesStore: () => ({
    isLoaded: true,
    init: async () => {},
    enabledProfiles: [
      {
        id: "fixture-profile",
        name: "Fixture",
        models: [{ id: "fixture-model", name: "Fixture" }],
      },
    ],
  }),
}));

vi.mock("@/tools/llm-chat/stores/worldbookStore", () => ({
  useWorldbookStore: () => ({ init: async () => {}, sortedWorldbooks: [] }),
}));

vi.mock("@/utils/feedback", () => ({
  customDialog: mock.dialog,
  customMessage: mock.message,
}));

const id = "fixture-agent";
const assetId = "manual";
const relativePath = "assets/manual.txt";
const body = "synthetic private reference material";
const fixture: ChatAgent = {
  id,
  name: "fixture-agent",
  displayName: "Fixture Agent",
  agentSchemaVersion: 5,
  profileId: "fixture-profile",
  modelId: "fixture-model",
  createdAt: "2026-01-01T00:00:00Z",
  assets: [
    {
      id: assetId,
      filename: "manual.txt",
      path: relativePath,
      type: "file",
      mimeType: "text/plain",
    },
  ],
  presetMessages: [
    {
      id: "setup",
      parentId: null,
      childrenIds: [],
      role: "system",
      status: "complete",
      content: [
        { id: "setup-text", type: "text", text: "Fixture instructions" },
      ],
      presetAttachments: [{ assetId }],
    },
  ],
  greetings: [
    {
      id: "welcome",
      role: "assistant",
      content: "Hello",
      attachments: [{ path: `fixture-agent/${relativePath}` }],
    },
  ],
};

const syntheticList = { template: "<main>Fixture list</main>" };
const listPath = "/tools/agent-manager/list";
const detailPath = `/tools/agent-manager/${id}`;
const cardSelector = `[data-testid="agent-asset-${assetId}"]`;
let wrapper: VueWrapper | undefined;

async function mountEditor(agent = fixture) {
  const storage = useAgentStorage();
  await storage.saveAgent(structuredClone(agent));
  await storage.saveAgentAsset(
    id,
    relativePath,
    new TextEncoder().encode(body)
  );

  const [, detailRoute] = agentManager.route.children;
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      {
        ...agentManager.route,
        children: [{ path: "list", component: syntheticList }, detailRoute],
      },
      { path: "/tools/llm-chat/worldbooks", component: syntheticList },
    ],
  });
  await router.push(listPath);
  const view = mount(RouterView, {
    global: { plugins: [router, createPinia(), i18n] },
  });
  wrapper = view;

  async function openResources() {
    await router.push(detailPath);
    await flushPromises();
    await view.get('[data-testid="segmented-tab-resources"]').trigger("click");
  }

  await openResources();
  expect(view.get(cardSelector).isVisible()).toBe(true);

  async function persisted() {
    const [agent] = await storage.loadAgents();
    expect(agent?.id).toBe(id);
    const preset = normalizeAgentAttachmentRefs(
      agent.presetMessages?.[0].presetAttachments
    );
    const greeting = normalizeAgentAttachmentRefs(
      agent.greetings?.[0].attachments
    );
    return {
      assets: agent.assets?.map((asset) => asset.id),
      preset: preset.map((ref) => ref.assetId),
      greeting: greeting.map((ref) => ref.path),
      bytes: await storage.readAgentAsset(id, relativePath),
      presetResolution: await resolveAgentAttachmentParts(
        preset,
        id,
        agent.assets,
        storage.readAgentAsset
      ),
      greetingResolution: await resolveAgentAttachmentParts(
        greeting,
        id,
        agent.assets,
        storage.readAgentAsset
      ),
    };
  }

  async function deleteFile(confirm: boolean) {
    mock.dialog.mockResolvedValueOnce(confirm);
    await view
      .get(`[data-testid="agent-asset-delete-${assetId}"]`)
      .trigger("click");
    await flushPromises();
  }

  async function leave(button: "agent-save" | "agent-detail-back") {
    await view.get(`[data-testid="${button}"]`).trigger("click");
    await vi.waitFor(() =>
      expect(router.currentRoute.value.path).toBe(listPath)
    );
    await flushPromises();
  }

  return { view, persisted, deleteFile, leave, openResources, router };
}

afterEach(() => {
  wrapper?.unmount();
  wrapper = undefined;
  mock.files.clear();
  mock.dirs.clear();
  mock.failSave = false;
  mock.failCleanup = false;
  mock.dialog.mockReset();
  mock.message.mockReset();
});

describe("Agent editor: private asset file and saved references", () => {
  it("keeps the saved file and both references at confirmation and after discarding", async () => {
    const page = await mountEditor();
    await page.deleteFile(true);
    expect(page.view.find(cardSelector).exists()).toBe(false);
    expectSavedAttachment(await page.persisted());

    mock.dialog.mockResolvedValueOnce(true);
    await page.leave("agent-detail-back");
    await page.openResources();
    expect(page.view.get(cardSelector).isVisible()).toBe(true);
    expectSavedAttachment(await page.persisted());
  });

  it("saving removes the file, its Handle reference and the imported path reference", async () => {
    const page = await mountEditor();
    await page.deleteFile(true);
    await page.leave("agent-save");
    expect(await page.persisted()).toMatchObject({
      assets: [],
      preset: [],
      greeting: [],
      bytes: null,
    });
  });

  it("keeps the file and references still used by a second asset at the same path", async () => {
    const agent = structuredClone(fixture);
    agent.assets!.push({ ...agent.assets![0], id: "second" });
    agent.presetMessages![0].presetAttachments!.push({ assetId: "second" });
    const page = await mountEditor(agent);
    await page.deleteFile(true);
    await page.leave("agent-save");

    const onDisk = await page.persisted();
    expect(onDisk).toMatchObject({
      assets: ["second"],
      preset: ["second"],
      greeting: [`fixture-agent/${relativePath}`],
      bytes: new TextEncoder().encode(body),
    });
    expect(onDisk.greetingResolution.stats.missingCount).toBe(0);
  });

  it("canceling deletion preserves the file and references", async () => {
    const page = await mountEditor();
    await page.deleteFile(false);
    await page.leave("agent-detail-back");
    expectSavedAttachment(await page.persisted());
  });

  it("preserves the saved attachment when writing the edited agent fails", async () => {
    const page = await mountEditor();
    await page.deleteFile(true);
    mock.failSave = true;
    await page.view.get('[data-testid="agent-save"]').trigger("click");
    await flushPromises();

    expect(page.router.currentRoute.value.path).toBe(detailPath);
    expectSavedAttachment(await page.persisted());
    mock.dialog.mockResolvedValueOnce(true);
    await page.leave("agent-detail-back");
    await page.openResources();
    expect(page.view.get(cardSelector).isVisible()).toBe(true);
  });

  it("keeps the saved configuration and retries file cleanup on the next save", async () => {
    const page = await mountEditor();
    await page.deleteFile(true);
    mock.failCleanup = true;
    await page.view.get('[data-testid="agent-save"]').trigger("click");
    await flushPromises();

    expect(page.router.currentRoute.value.path).toBe(detailPath);
    expect(mock.message).toHaveBeenCalledWith(
      expect.stringContaining("manual.txt"),
      "warning"
    );
    expect(await page.persisted()).toMatchObject({
      assets: [],
      preset: [],
      greeting: [],
      bytes: new TextEncoder().encode(body),
    });
    mock.failCleanup = false;
    await page.leave("agent-save");
    expect(await page.persisted()).toMatchObject({
      assets: [],
      preset: [],
      greeting: [],
      bytes: null,
    });
  });
});

function expectSavedAttachment(
  onDisk: Awaited<
    ReturnType<Awaited<ReturnType<typeof mountEditor>>["persisted"]>
  >
) {
  expect(onDisk).toMatchObject({
    assets: [assetId],
    preset: [assetId],
    greeting: [`fixture-agent/${relativePath}`],
    bytes: new TextEncoder().encode(body),
  });
  for (const result of [onDisk.presetResolution, onDisk.greetingResolution]) {
    expect(result.stats.missingCount).toBe(0);
    expect(result.parts).toEqual([
      expect.objectContaining({
        type: "text",
        text: expect.stringContaining(body),
      }),
    ]);
  }
}
