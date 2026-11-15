// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LlmProfile } from "../../types/llm-profiles";
const backend = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("../../services/background-js-runtime-bridge", () => ({
  backgroundJsRuntimeBridge: backend,
}));
vi.mock("../../platform/core/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/core/env")>()),
  hasNativeRuntimeMarker: () => true,
}));

beforeEach(async () => {
  vi.resetModules();
  backend.call.mockReset();
  const { createPinia, setActivePinia } = await import("pinia");
  setActivePinia(createPinia());
  const { logger } = await import("../../utils/logger");
  logger.setLogToFile(false);
  logger.setLogToConsole(false);
});

const scopes: Array<{ stop(): void }> = [];
afterEach(() => {
  for (const scope of scopes.splice(0)) scope.stop();
  vi.useRealTimers();
});

async function setupEditor() {
  let saved: LlmProfile[] = [
    {
      id: "channel",
      name: "Local channel",
      type: "openai",
      enabled: true,
      baseUrl: "https://example.test",
      apiKeys: [],
      models: [{ id: "existing", name: "Existing model" }],
    },
  ];
  let revision = 1;
  backend.call.mockImplementation(
    async (
      method: string,
      payload: { profiles: LlmProfile[]; expectedRevision: string }
    ) => {
      if (method === "configuration.save") {
        expect(payload.expectedRevision).toBe("revision-" + revision);
        saved = structuredClone(payload.profiles);
        revision++;
      } else if (method !== "configuration.load")
        throw Error("unexpected method");
      return {
        profiles: structuredClone(saved),
        revision: "revision-" + revision,
      };
    }
  );
  const { useLlmProfiles } = await import("../useLlmProfiles");
  const store = useLlmProfiles();
  await store.loadProfiles();
  const { effectScope, nextTick } = await import("vue");
  const { useProfileEditor } =
    await import("../../views/Settings/llm-service/composables/useProfileEditor");
  const scope = effectScope();
  scopes.push(scope);
  vi.useFakeTimers();
  const editor = scope.run(useProfileEditor)!;
  editor.selectProfile("channel");
  await nextTick();
  return { editor, store, nextTick, saved: () => saved };
}

describe("desktop profile configuration facade", () => {
  it("hydrates backend configuration and uses each confirmed revision for subsequent drafts", async () => {
    const initial = {
      id: "channel",
      name: "Initial",
      type: "openai",
      enabled: true,
      baseUrl: "https://example.test",
      apiKeys: ["fixture-key"],
      models: [],
    };
    let revision = 1;
    const writes: { profiles: { name: string }[]; expectedRevision: string }[] =
      [];
    backend.call.mockImplementation(
      async (method: string, payload: (typeof writes)[number]) => {
        if (method === "configuration.load")
          return { profiles: [initial], revision: "revision-1" };
        if (method !== "configuration.save") throw Error("unexpected method");
        writes.push(structuredClone(payload));
        expect(payload.expectedRevision).toBe("revision-" + revision);
        return {
          profiles: payload.profiles,
          revision: "revision-" + ++revision,
        };
      }
    );
    const { useLlmProfiles } = await import("../useLlmProfiles");
    const store = useLlmProfiles();
    await store.loadProfiles();
    expect(store.profiles.value[0].apiKeys).toEqual(["fixture-key"]);
    const first = store.saveProfile({
      ...store.profiles.value[0],
      name: "First",
    });
    await first;
    const second = store.saveProfile({
      ...store.profiles.value[0],
      name: "Second",
    });
    await Promise.all([first, second]);
    expect(
      writes.map((write) => [write.profiles[0].name, write.expectedRevision])
    ).toEqual([
      ["First", "revision-1"],
      ["Second", "revision-2"],
    ]);
    expect(store.getProfileById("channel")?.name).toBe("Second");
  }, 60000);
  it("autosaves models added after an earlier channel edit through the real profile facade", async () => {
    let saved: LlmProfile[] = [
      {
        id: "channel",
        name: "Local channel",
        type: "openai",
        enabled: true,
        baseUrl: "https://example.test",
        apiKeys: [],
        models: [{ id: "existing", name: "Existing model", capabilities: {} }],
      },
    ];
    let revision = 1;
    backend.call.mockImplementation(
      async (
        method: string,
        payload: { profiles: LlmProfile[]; expectedRevision: string }
      ) => {
        if (method === "configuration.save") {
          expect(payload.expectedRevision).toBe("revision-" + revision);
          saved = structuredClone(payload.profiles);
          revision++;
        } else if (method !== "configuration.load")
          throw Error("unexpected method");
        return {
          profiles: structuredClone(saved),
          revision: "revision-" + revision,
        };
      }
    );
    const { useLlmProfiles } = await import("../useLlmProfiles");
    const store = useLlmProfiles();
    await store.loadProfiles();
    const { effectScope, nextTick } = await import("vue");
    const { useProfileEditor } =
      await import("../../views/Settings/llm-service/composables/useProfileEditor");
    const scope = effectScope();
    vi.useFakeTimers();
    try {
      const editor = scope.run(useProfileEditor)!;
      editor.selectProfile("channel");
      await nextTick();
      editor.editForm.value.models[0].name = "Renamed model";
      await nextTick();
      await vi.advanceTimersByTimeAsync(1000);
      expect(saved[0].models[0].name).toBe("Renamed model");
      editor.editForm.value.models.push({
        id: "added",
        name: "Added model",
        capabilities: {},
      });
      await nextTick();
      await vi.advanceTimersByTimeAsync(1000);
      expect(saved[0].models.map((model) => model.id)).toEqual([
        "existing",
        "added",
      ]);
      editor.editForm.value.models[1].capabilities = { vision: true };
      await nextTick();
      await vi.advanceTimersByTimeAsync(1000);
      expect(saved[0].models[1].capabilities?.vision).toBe(true);
      expect(store.getProfileById("channel")?.models).toEqual(saved[0].models);
    } finally {
      scope.stop();
      vi.useRealTimers();
    }
  }, 60000);
  it.each(["blank", "preset"] as const)(
    "saves the pending channel edit before creating a %s channel",
    async (kind) => {
      const { editor, nextTick, saved } = await setupEditor();
      editor.editForm.value.name = "Saved before creating another channel";
      await nextTick();
      if (kind === "blank") editor.createNewProfile();
      else
        editor.createFromPresetTemplate({
          name: "Preset channel",
          description: "Local test preset",
          type: "openai",
          defaultBaseUrl: "https://preset.test",
        });
      await nextTick();
      await vi.advanceTimersByTimeAsync(1000);
      expect(saved().find((profile) => profile.id === "channel")?.name).toBe(
        "Saved before creating another channel"
      );
      expect(
        saved().some((profile) => profile.id === editor.selectedProfileId.value)
      ).toBe(true);
    },
    60000
  );

  it("keeps a selected channel disabled after subsequent form edits", async () => {
    const { editor, store, nextTick, saved } = await setupEditor();
    editor.handleToggle(store.getProfileById("channel")!);
    await nextTick();
    await vi.advanceTimersByTimeAsync(1000);
    expect(saved()[0].enabled).toBe(false);
    editor.editForm.value.name = "Edited after disabling";
    await nextTick();
    await vi.advanceTimersByTimeAsync(1000);
    expect(saved()[0].enabled).toBe(false);
    expect(saved()[0].name).toBe("Edited after disabling");
  }, 60000);

  it("keeps rejected models out of the selectable store and retries the retained draft", async () => {
    const { editor, store, nextTick, saved } = await setupEditor();
    backend.call.mockRejectedValueOnce(new Error("Temporary write failure"));
    const draft = JSON.parse(
      JSON.stringify(editor.editForm.value)
    ) as LlmProfile;
    draft.models.push({ id: "added", name: "Added model" });
    await expect(store.saveProfile(draft)).rejects.toThrow(
      "Temporary write failure"
    );
    expect(
      store.getProfileById("channel")?.models.map((model) => model.id)
    ).toEqual(["existing"]);
    editor.editForm.value = draft;
    await nextTick();
    await vi.advanceTimersByTimeAsync(1000);
    expect(saved()[0].models.map((model) => model.id)).toEqual([
      "existing",
      "added",
    ]);
  }, 60000);
  it("keeps the newer queued edit when an earlier write fails", async () => {
    const { store, saved } = await setupEditor();
    let rejectFirst!: (error: Error) => void;
    backend.call.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectFirst = reject;
        })
    );
    const first = store.saveProfile({
      ...store.profiles.value[0],
      name: "First edit",
    });
    const rejected = expect(first).rejects.toThrow("First write failed");
    await vi.advanceTimersByTimeAsync(0);
    const second = store.saveProfile({
      ...store.profiles.value[0],
      name: "Newer edit",
    });
    rejectFirst(new Error("First write failed"));
    await rejected;
    await second;
    expect(saved()[0].name).toBe("Newer edit");
    expect(store.getProfileById("channel")?.name).toBe("Newer edit");
  }, 60000);
  it("persists multi-key dialog edits together with later channel form edits", async () => {
    const { nextTick, saved } = await setupEditor();
    const { shallowMount } = await import("@vue/test-utils");
    const { createMemoryHistory, createRouter } = await import("vue-router");
    const { default: Settings } =
      await import("../../views/Settings/llm-service/LlmServiceSettings.vue");
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: "/settings", component: { template: "<div />" } }],
    });
    await router.push("/settings?profileId=channel");
    const wrapper = shallowMount(Settings, {
      global: {
        plugins: [router],
        renderStubDefaultSlot: true,
        config: {
          warnHandler: (message: string) => {
            if (!message.startsWith("Failed to resolve component: el-"))
              throw new Error(message);
          },
        },
        stubs: {
          ElForm: { template: "<form><slot /></form>" },
          ElFormItem: { template: "<div><slot /></div>" },
          ElInput: {
            name: "TestTextInput",
            props: ["modelValue", "placeholder"],
            template:
              '<input :value="modelValue" :placeholder="placeholder" />',
          },
        },
      },
    });
    try {
      await nextTick();
      const keys = wrapper.findComponent({ name: "MultiKeyManagerDialog" });
      keys.vm.$emit("update:profile", {
        ...keys.props("profile"),
        apiKeys: ["imported-fixture-key"],
      });
      await nextTick();
      await vi.advanceTimersByTimeAsync(1000);
      expect(saved()[0].apiKeys).toEqual(["imported-fixture-key"]);
      const name = wrapper
        .findAllComponents({ name: "TestTextInput" })
        .find((input) => input.props("placeholder") === "例如: 我的 OpenAI")!;
      name.vm.$emit("update:modelValue", "Edited after importing a key");
      await nextTick();
      await vi.advanceTimersByTimeAsync(1000);
      expect(saved()[0].name).toBe("Edited after importing a key");
      expect(saved()[0].apiKeys).toEqual(["imported-fixture-key"]);
    } finally {
      wrapper.unmount();
    }
  }, 60000);
});

it("publishes only confirmed saves and rejects a stale editor after a queued model capability patch", async () => {
  const { editor, store, nextTick } = await setupEditor();
  const original = JSON.parse(JSON.stringify(store.profiles.value));
  let finish!: () => void;
  backend.call.mockImplementationOnce(
    (_method, payload) =>
      new Promise((resolve) => {
        finish = () =>
          resolve({
            profiles: structuredClone(payload.profiles),
            revision: "revision-2",
          });
      })
  );
  const pending = store.patchProfileModel("channel", "existing", {
    capabilities: { iterativeRefinement: true },
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(store.profiles.value).toEqual(original);
  editor.editForm.value.name = "Local rename";
  finish();
  await pending;
  await nextTick();
  expect(editor.editForm.value.name).toBe("Local rename");
  expect(editor.saveError.value).toBeTruthy();
  backend.call.mockImplementation(async (_method, payload) => {
    expect(payload.expectedRevision).toBe("revision-1");
    throw Object.assign(new Error("revision conflict"), {
      code: "LLM_CONFIG_CONFLICT",
    });
  });
  expect(await editor.saveCurrentProfile()).toBe(false);
  expect(
    store.getProfileById("channel")?.models[0].capabilities?.iterativeRefinement
  ).toBe(true);
  expect(store.getProfileById("channel")?.name).toBe(original[0].name);
}, 60000);

it("never carries fields from a failed write into a later independent confirmed write", async () => {
  const { store } = await setupEditor();
  backend.call.mockRejectedValueOnce(new Error("disk full"));
  await expect(
    store.saveProfile({ ...store.profiles.value[0], name: "Failed rename" })
  ).rejects.toThrow("disk full");
  await store.patchProfileModel("channel", "existing", {
    capabilities: { vision: true },
  });
  expect(store.getProfileById("channel")?.name).toBe("Local channel");
  expect(store.getProfileById("channel")?.models[0].capabilities?.vision).toBe(
    true
  );
}, 60000);

it("retains the confirmed public configuration when an explicit refresh fails", async () => {
  const { store } = await setupEditor();
  const before = JSON.parse(JSON.stringify(store.profiles.value));
  backend.call.mockRejectedValueOnce(new Error("backend unavailable"));
  await expect(store.refreshProfiles()).rejects.toThrow("backend unavailable");
  expect(store.profiles.value).toEqual(before);
});

it.each(["retry", "reload-then-retry", "discard"] as const)(
  "recovers a new draft after initial load failure via %s without losing existing channels",
  async (recovery) => {
    let healthy = false;
    let saved: LlmProfile[] = [
      {
        id: "existing-channel",
        name: "Existing channel",
        type: "openai",
        enabled: true,
        baseUrl: "https://example.test",
        apiKeys: [],
        models: [],
      },
    ];
    let revision = 1;
    backend.call.mockImplementation(async (method: string, payload: any) => {
      if (!healthy) throw new Error("RUNTIME_STOPPED");
      if (method === "configuration.save") {
        expect(payload.expectedRevision).toBe("revision-" + revision);
        saved = structuredClone(payload.profiles);
        revision++;
      } else if (method !== "configuration.load")
        throw new Error("unexpected method");
      return {
        profiles: structuredClone(saved),
        revision: "revision-" + revision,
      };
    });
    const { useLlmProfiles } = await import("../useLlmProfiles");
    const store = useLlmProfiles();
    await store.loadProfiles();
    expect(store.isLoaded.value).toBe(false);
    const { effectScope, nextTick } = await import("vue");
    const { useProfileEditor } =
      await import("../../views/Settings/llm-service/composables/useProfileEditor");
    const scope = effectScope();
    scopes.push(scope);
    vi.useFakeTimers();
    const editor = scope.run(useProfileEditor)!;
    editor.createNewProfile();
    await nextTick();
    await editor.saveCurrentProfile();
    editor.editForm.value.name = "Latest recovered draft";
    await nextTick();
    expect(await editor.saveCurrentProfile()).toBe(false);
    healthy = true;
    if (recovery !== "discard") {
      if (recovery === "reload-then-retry") await store.refreshProfiles();
      expect(await editor.saveCurrentProfile()).toBe(true);
      expect(saved.map((profile) => profile.name)).toEqual([
        "Existing channel",
        "Latest recovered draft",
      ]);
    } else {
      await editor.refreshCurrentProfile();
      expect(editor.selectedProfileId.value).toBe("existing-channel");
      expect(editor.editForm.value.name).toBe("Existing channel");
      editor.editForm.value.name = "Edited after refresh";
      await nextTick();
      expect(await editor.saveCurrentProfile()).toBe(true);
      expect(saved.map((profile) => profile.name)).toEqual([
        "Edited after refresh",
      ]);
    }
    expect(store.isLoaded.value).toBe(true);
    expect(store.profiles.value.map((profile) => profile.name)).toEqual(
      saved.map((profile) => profile.name)
    );
  },
  60000
);
