// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { flushPromises, shallowMount } from "@vue/test-utils";
import { createPinia, disposePinia } from "pinia";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { useAssetManager } from "@/composables/useAssetManager";
import { open } from "@/platform/native/dialog";
import type { Asset } from "@/types/asset-management";
import { logger } from "@/utils/logger";
import MediaGenerationInput from "../components/MediaGenerationInput.vue";
import { useMediaGenStore } from "../stores/mediaGenStore";
import { useMediaTaskManager } from "../composables/useMediaTaskManager";
import type { GenerationSessionDetail, MediaTask } from "../types";

const executeGeneration = vi.hoisted(() =>
  vi.fn<(task: MediaTask) => Promise<void>>()
);
vi.mock("../composables/useMediaGenerationManager", async (importOriginal) => {
  const original =
    await importOriginal<
      typeof import("../composables/useMediaGenerationManager")
    >();
  return {
    ...original,
    useMediaGenerationManager: () => ({
      ...original.useMediaGenerationManager(),
      executeGeneration,
    }),
  };
});
const storage = vi.hoisted(() => ({
  persistSession: vi.fn(),
  saveSession: vi.fn(),
  deleteSession: vi.fn(),
  loadSessionDetail: vi.fn(),
  updateCurrentSessionId: vi.fn(),
}));
vi.mock("../composables/useMediaStorage", () => ({
  useMediaStorage: () => storage,
}));

const importAssetFromPath = vi.hoisted(() =>
  vi.fn<ReturnType<typeof useAssetManager>["importAssetFromPath"]>()
);
vi.mock("@/composables/useAssetManager", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/composables/useAssetManager")>()),
  useAssetManager: () => ({ importAssetFromPath }),
}));
vi.mock("@/composables/useWindowSyncBus", () => ({
  useWindowSyncBus: () => ({ onMessage: () => () => {}, syncState: vi.fn() }),
}));
vi.mock("@/platform/native/events", () => ({
  emit: vi.fn(),
  listen: async () => () => {},
}));

let cleanup: (() => void) | undefined;

const { logToFile } = logger.getLogConfig();
beforeAll(() => logger.setLogToFile(false));
afterAll(() => logger.setLogToFile(logToFile));

afterEach(() => {
  cleanup?.();
  vi.restoreAllMocks();
});

function image(id: string): Asset {
  return {
    id,
    type: "image",
    sourceModule: "media-generator",
    mimeType: "image/png",
    name: `${id}.png`,
    path: `images/${id}.png`,
    size: 1,
    createdAt: "2026-01-01T00:00:00Z",
    origins: [],
  };
}

function mountInput(mode: "session" | "quick") {
  const pinia = createPinia();
  const store = useMediaGenStore(pinia);
  store.currentConfig.types.image.modelCombo = "test-profile:test-model";
  const wrapper = shallowMount(MediaGenerationInput, {
    props: { mode },
    global: {
      plugins: [pinia],
      stubs: {
        MediaGenerationInputToolbar: false,
        ElIcon: true,
        ElButton: true,
        ElTooltip: true,
      },
    },
  });
  cleanup = () => {
    wrapper.unmount();
    disposePinia(pinia);
  };

  const textarea = wrapper.get<HTMLTextAreaElement>("textarea");
  const send = wrapper.get<HTMLButtonElement>('button[aria-label="发送"]');
  const attachments = () =>
    wrapper
      .findAllComponents({ name: "AttachmentCard" })
      .map((card) => card.props("asset"));

  async function addReference(asset: Asset) {
    vi.mocked(open).mockResolvedValueOnce([asset.path]);
    importAssetFromPath.mockResolvedValueOnce(asset);
    await wrapper.get("button.attachment-tool").trigger("click");
    await flushPromises();
  }

  return { store, wrapper, textarea, send, attachments, addReference };
}

it("keeps the next draft and its branch when the prior task finishes and is cleared", async () => {
  const { store, textarea, send, attachments, addReference } =
    mountInput("session");
  await store.createNewSession();
  store.settings.autoOpenAsset = false;
  store.settings.enableAutoNaming = false;
  const pool = useMediaTaskManager();
  let finish!: () => void;
  executeGeneration.mockImplementation(async (task) => {
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    pool.updateTaskStatus(task.id, "completed", {
      resultAssets: [image("result")],
    });
  });
  const first = image("first-reference");
  const next = image("next-reference");

  await textarea.setValue("First prompt");
  await addReference(first);
  await send.trigger("click");
  const previous = store.tasks[0];
  expect(previous.input).toMatchObject({
    prompt: "First prompt",
    referenceAssetIds: [first.path],
  });
  expect(attachments()).toEqual([]);

  await textarea.setValue("Next prompt");
  await addReference(next);
  expect(attachments()).toEqual([next]);
  finish();
  await flushPromises();

  expect(textarea.element.value).toBe("Next prompt");
  expect(attachments()).toEqual([next]);

  // 清理上一轮，保留它的图片和正在生成的子分支。
  await send.trigger("click");
  const current = store.tasks[0];
  expect(await store.clearFinishedTasks()).toBe(1);
  expect(store.tasks.map((t) => t.id)).toEqual([current.id]);
  expect(store.messages.map((m) => m.id)).toEqual(
    expect.arrayContaining([previous.id, current.id])
  );
  expect(store.nodes[previous.id].metadata.taskSnapshot?.resultAssets).toEqual([
    image("result"),
  ]);
  finish();
  await flushPromises();
  expect(store.nodes[current.id].status).toBe("complete");
  await store.removeTask(current.id);
});

it("emits the quick draft once and immediately empties the input", async () => {
  const { wrapper, textarea, send, attachments, addReference } =
    mountInput("quick");
  const reference = image("quick-reference");

  await textarea.setValue("Quick prompt");
  await addReference(reference);
  await send.trigger("click");

  expect(wrapper.emitted("send")).toEqual([
    [
      expect.objectContaining({
        prompt: "Quick prompt",
        inputAttachments: [reference],
      }),
      "image",
    ],
  ]);
  expect(textarea.element.value).toBe("");
  expect(attachments()).toEqual([]);
  expect(send.element.disabled).toBe(true);
});

it.each(["C", "A"] as const)(
  "keeps the last session selection (%s) during a cold read",
  async (last) => {
    const pinia = createPinia();
    cleanup = () => disposePinia(pinia);
    const store = useMediaGenStore(pinia);
    const ids = {} as Record<"A" | "B" | "C", string>;
    for (const name of ["A", "B", "C"] as const) {
      await store.createNewSession();
      const id = store.currentSessionId!;
      ids[name] = id;
      store.sessionDetailMap.get(id)!.inputPrompt = `draft-${name}`;
    }
    await store.switchSession(ids.A);
    storage.updateCurrentSessionId.mockClear();
    const detail = store.sessionDetailMap.get(ids.B)!;
    store.sessionDetailMap.delete(ids.B);
    let finishRead!: (detail: GenerationSessionDetail) => void;
    storage.loadSessionDetail.mockReturnValueOnce(
      new Promise<GenerationSessionDetail>((resolve) => {
        finishRead = resolve;
      })
    );

    const first = store.switchSession(ids.B);
    await store.switchSession(ids[last]);
    finishRead(detail);
    await first;

    expect(store.currentSessionId).toBe(ids[last]);
    expect(store.inputPrompt).toBe(`draft-${last}`);
    expect(storage.updateCurrentSessionId.mock.calls).toEqual(
      last === "C" ? [[ids.C]] : []
    );
  }
);

it.each(["switch", "new"] as const)(
  "keeps a user action (%s) ahead of a slow replacement after deleting",
  async (action) => {
    const pinia = createPinia();
    cleanup = () => disposePinia(pinia);
    const store = useMediaGenStore(pinia);
    await store.createNewSession();
    const candidate = store.currentSessionDetail!;
    store.sessionDetailMap.delete(candidate.id);
    await store.createNewSession();
    const otherId = store.currentSessionId!;
    await store.createNewSession();
    const removedId = store.currentSessionId!;
    store.inputPrompt = "Deleted draft";
    storage.updateCurrentSessionId.mockClear();

    let finishRead!: (detail: GenerationSessionDetail) => void;
    storage.loadSessionDetail.mockReturnValueOnce(
      new Promise<GenerationSessionDetail>((resolve) => {
        finishRead = resolve;
      })
    );
    const deleting = store.deleteSession(removedId);
    await flushPromises();
    expect(store.currentSessionId).toBeNull();
    expect(store.inputPrompt).toBe("");
    if (action === "switch") await store.switchSession(otherId);
    else await store.createNewSession();
    const chosen = store.currentSessionId!;

    finishRead(candidate);
    expect(await deleting).toBe(true);
    expect(store.currentSessionId).toBe(chosen);
    expect(chosen).not.toBe(candidate.id);
    expect(storage.updateCurrentSessionId.mock.calls).toEqual(
      action === "switch" ? [[otherId]] : []
    );
  }
);
