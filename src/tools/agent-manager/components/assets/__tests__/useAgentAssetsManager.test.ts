// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.
import { mount } from "@vue/test-utils";
import { defineComponent, nextTick, reactive, shallowRef } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentAsset, AssetGroup } from "@/shared/agents/types";
import { useAgentAssetsManager } from "../useAgentAssetsManager";

const mocks = vi.hoisted(() => ({
  open: vi.fn(),
  path: vi.fn(),
  confirm: vi.fn(),
  error: vi.fn(),
  success: vi.fn(),
  warning: vi.fn(),
}));

vi.mock("../../../services/agentPrivateAssetClient", () => ({
  getAgentPrivateAssetPath: mocks.path,
}));
vi.mock("element-plus", () => ({ ElMessageBox: { confirm: mocks.confirm } }));
vi.mock("@/platform/native/core", () => ({
  invoke: vi.fn(),
  convertFileSrc: (path: string) => "asset:" + path,
}));
vi.mock("@/platform/modules/dialog", () => ({ showOpenDialog: mocks.open }));
vi.mock("@vueuse/core", () => ({ useClipboard: () => ({ copy: vi.fn() }) }));
vi.mock("@/utils/appPath", () => ({ getAppConfigDir: vi.fn() }));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ error: mocks.error }),
}));
vi.mock("@/utils/logger", () => ({
  createModuleLogger: () => ({ info: vi.fn() }),
}));
vi.mock("@/utils/customMessage", () => ({
  customMessage: { success: mocks.success, warning: mocks.warning },
}));

const asset = (id: string, extra?: Partial<AgentAsset>): AgentAsset => ({
  id,
  entryId: id + "-entry",
  filename: id + ".png",
  path: "assets/" + id + ".png",
  type: "image",
  ...extra,
});

function createDraft() {
  return {
    stage: vi.fn(
      async (
        filename: string,
        _input: File | string,
        group: string,
        _current: AgentAsset[]
      ) => {
        const id = filename.replace(/\.png$/, "");
        const entryId = crypto.randomUUID();
        return asset(id, {
          filename,
          group,
          entryId,
          path: "draft:" + entryId,
        });
      }
    ),
    markRemoval: vi.fn(async (_asset: AgentAsset) => {}),
    preview: vi.fn((path: string) =>
      path.startsWith("draft:") ? "blob:" + path : undefined
    ),
  };
}

const cleanups: (() => void)[] = [];

function open(modelValue: AgentAsset[] = [], assetGroups: AssetGroup[] = []) {
  const props = reactive({
    agentId: "first",
    active: true,
    modelValue,
    assetGroups,
  });
  const draft = shallowRef(createDraft());
  const confirmRemoval = vi.fn(async (_assets: AgentAsset[]) => true);
  const emit = vi.fn();
  let manager!: ReturnType<typeof useAgentAssetsManager>;
  const wrapper = mount(
    defineComponent({
      setup() {
        manager = useAgentAssetsManager(props, emit);
        return () => null;
      },
    }),
    {
      global: {
        provide: {
          "agent-asset-draft": draft,
          "agent-confirm-asset-removal": confirmRemoval,
        },
      },
    }
  );
  cleanups.push(() => wrapper.unmount());
  return { manager, props, draft, confirmRemoval, emit };
}

describe("useAgentAssetsManager", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.open.mockResolvedValue(null);
    mocks.confirm.mockResolvedValue(true);
  });
  afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()));

  it("preserves the reordered group order across edits and reopening", () => {
    const saved = [
      { id: "music", displayName: "音乐" },
      { id: "scenes", displayName: "场景", sortOrder: 50 },
    ];
    const { manager, emit } = open([], saved);
    manager.saveGroup({ id: "voice", displayName: "语音" }, false);
    const groups = manager.sortedGroups.value;
    expect(groups.map((g) => g.id)).toEqual(["scenes", "music", "voice"]);

    manager.reorderGroups([groups[2], groups[0], groups[1]]);
    manager.saveGroup({ id: "music", displayName: "配乐" }, true);
    const [event, updated] = emit.mock.lastCall!;
    expect(event).toBe("update:assetGroups");
    expect(
      open([], updated).manager.sortedGroups.value.map((g) => g.displayName)
    ).toEqual(["语音", "场景", "配乐"]);
    expect(saved[1].sortOrder).toBe(50);
  });

  it("lets existing Chinese group IDs be edited and reserves built-in filter IDs", () => {
    const { manager } = open([], [{ id: "冬季限定", displayName: "冬季限定" }]);
    expect(
      manager.saveGroup({ id: "冬季限定", displayName: "雪天" }, true)
    ).toBe(true);
    expect(manager.sortedGroups.value[0].displayName).toBe("雪天");
    for (const id of ["all", "default"])
      expect(manager.saveGroup({ id, displayName: "保留项" }, false)).toBe(
        false
      );
  });

  it("stages picker paths as one draft update and previews new items directly", async () => {
    const saved = [asset("old")];
    const { manager, draft, emit } = open(saved, [
      { id: "music", displayName: "音乐" },
    ]);
    manager.selectedGroup.value = "music";
    mocks.open.mockResolvedValueOnce([
      "C:/fixtures/听歌.png",
      "C:/fixtures/场景.png",
    ]);
    await manager.selectAssetFiles();
    const staged = manager.assets.value.slice(1);
    expect(draft.value.stage.mock.calls).toEqual([
      ["听歌.png", "C:/fixtures/听歌.png", "music", saved],
      ["场景.png", "C:/fixtures/场景.png", "music", [...saved, staged[0]]],
    ]);
    expect(saved).toHaveLength(1);
    expect(emit.mock.calls).toEqual([
      ["update:modelValue", [...saved, ...staged]],
    ]);
    expect(await manager.getAssetUrl(staged[0].path)).toBe(
      "blob:" + staged[0].path
    );
    expect(mocks.path).not.toHaveBeenCalled();

    await manager.selectAssetFiles();
    expect(draft.value.stage).toHaveBeenCalledTimes(2);
    expect(emit).toHaveBeenCalledOnce();
  });

  it.each(["switch", "close"])(
    "discards a native selection after the asset window %s",
    async (change) => {
      const { manager, props, draft } = open();
      let finish!: (value: string[]) => void;
      mocks.open.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          })
      );
      const pending = manager.selectAssetFiles();
      if (change === "switch") props.agentId = "second";
      else props.active = false;
      finish(["C:/fixtures/听歌.png"]);
      await pending;
      expect(draft.value.stage).not.toHaveBeenCalled();
      expect(manager.assets.value).toEqual([]);
    }
  );

  it("stages clipboard files without consuming text paste or paste in a closed editor", async () => {
    const { manager, props, draft } = open();
    const image = new File(["test"], "听歌.png", { type: "image/png" });
    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();
    const event = (items: unknown[]) =>
      ({
        clipboardData: { items },
        preventDefault,
        stopPropagation,
      }) as unknown as ClipboardEvent;

    const imageItem = { kind: "file", getAsFile: () => image };
    await manager.handlePaste(event([{ kind: "string" }]));
    props.active = false;
    await manager.handlePaste(event([imageItem]));
    expect(preventDefault).not.toHaveBeenCalled();
    expect(draft.value.stage).not.toHaveBeenCalled();

    props.active = true;
    await manager.handlePaste(event([imageItem]));
    expect(draft.value.stage).toHaveBeenCalledExactlyOnceWith(
      "听歌.png",
      image,
      "default",
      []
    );
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(stopPropagation).toHaveBeenCalledOnce();
  });

  it("deduplicates matching path and File events for the same drop", async () => {
    const { manager, draft, emit } = open();
    const file = new File(["test"], "听歌.png", { type: "image/png" });
    await Promise.all([
      manager.handleFileObjectsUpload([file]),
      manager.handleFileUpload(["C:\\fixtures\\听歌.png"]),
    ]);
    expect(draft.value.stage).toHaveBeenCalledExactlyOnceWith(
      "听歌.png",
      file,
      "default",
      []
    );
    expect(manager.assets.value).toHaveLength(1);
    expect(emit).toHaveBeenCalledOnce();
  });

  it("refreshes a mounted window when the editor changes sessions, even for the same role", async () => {
    const { manager, props, draft, emit } = open([asset("initial")]);
    manager.toggleSelectionMode();
    manager.toggleAssetSelection(manager.assets.value[0]);
    let finish!: (value: AgentAsset) => void;
    draft.value.stage.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    const pending = manager.handleFileUpload(["C:/fixtures/late.png"]);
    await Promise.resolve();

    props.modelValue = [asset("reloaded")];
    draft.value = createDraft();
    await nextTick();
    finish(asset("late"));
    await pending;

    expect(emit).not.toHaveBeenCalled();
    expect(manager.assets.value).toEqual(props.modelValue);
    expect(manager.selectedAssetIds.value.size).toBe(0);
    expect(manager.isUploading.value).toBe(false);
  });

  it("registers removals only after reference confirmation and emits a single replacement array", async () => {
    const saved = [asset("a"), asset("b")];
    const { manager, draft, confirmRemoval, emit } = open(saved);
    manager.toggleSelectionMode();
    manager.toggleSelectAll();
    confirmRemoval.mockResolvedValueOnce(false);
    await manager.handleBatchDelete();
    expect(confirmRemoval).toHaveBeenCalledExactlyOnceWith(saved);
    expect(draft.value.markRemoval).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();

    await manager.handleBatchDelete();
    expect(draft.value.markRemoval.mock.calls).toEqual(
      saved.map((item) => [item])
    );
    expect(emit.mock.calls).toEqual([["update:modelValue", []]]);
    expect(saved.map(({ id }) => id)).toEqual(["a", "b"]);
    expect(manager.isSelectionMode.value).toBe(false);
  });

  it("keeps the whole batch in the draft when one deletion registration fails", async () => {
    const saved = [asset("a"), asset("b")];
    const { manager, draft, emit } = open(saved);
    manager.toggleSelectionMode();
    manager.toggleSelectAll();
    draft.value.markRemoval
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(Error("file locked"));
    await manager.handleBatchDelete();
    expect(emit).not.toHaveBeenCalled();
    expect(manager.assets.value).toEqual(saved);
    expect(manager.selectedAssetIds.value).toEqual(new Set(["a", "b"]));
    expect(mocks.error).toHaveBeenCalledOnce();
  });

  it("moves a batch without mutating saved items and refreshes the selection and groups after undo", async () => {
    const music = { id: "music", displayName: "音乐" };
    const saved = [asset("a"), asset("b")];
    const { manager, props, emit } = open(saved, [music]);
    manager.toggleSelectionMode();
    manager.toggleSelectAll();
    manager.handleBatchMove("music");
    const moved = saved.map((item) => ({ ...item, group: "music" }));
    expect(emit.mock.calls).toEqual([["update:modelValue", moved]]);
    expect(saved.every((item) => !item.group)).toBe(true);

    props.modelValue = moved;
    await nextTick();
    manager.selectedGroup.value = "music";
    manager.toggleAssetSelection(moved[0]);
    props.assetGroups = [];
    props.modelValue = [saved[1]];
    await nextTick();
    expect(manager.filteredAssets.value).toEqual([saved[1]]);
    expect(manager.selectedGroup.value).toBe("all");
    expect(manager.selectedAssetIds.value.size).toBe(0);
  });

  it("updates group members and group order together on deletion without mutating the input", async () => {
    const group = { id: "music", displayName: "音乐" };
    const saved = [asset("a", { group: group.id })];
    const groups = [group];
    const { manager, emit, draft } = open(saved, groups);
    await manager.deleteGroup(group);
    expect(emit.mock.calls).toEqual([
      ["update:modelValue", [{ ...saved[0], group: "default" }]],
      ["update:assetGroups", []],
    ]);
    expect(saved[0].group).toBe(group.id);
    expect(groups).toEqual([group]);
    expect(draft.value.markRemoval).not.toHaveBeenCalled();
  });

  it("keeps entry identity on edits and renews it on a same-name upload after deletion", async () => {
    const { manager } = open();
    const upload = () => manager.handleFileUpload(["C:/fixtures/听歌.png"]);
    await upload();
    const original = manager.assets.value[0];
    manager.saveEdit(original, {
      id: "听歌.v2",
      description: "描述",
      group: "default",
    });
    const edited = manager.assets.value[0];
    expect(edited).toMatchObject({ id: "听歌.v2", entryId: original.entryId });
    await manager.handleDeleteAsset(edited);
    await upload();
    expect(manager.assets.value[0].entryId).not.toBe(original.entryId);
  });

  it("applies a description batch once and preserves intervening edits or removals", async () => {
    const [a, b, c, d] = ["a", "b", "c", "d"].map((id) => asset(id));
    const { manager, props, emit } = open([a, b, c, d]);
    const descriptions = new Map(
      [a, b, c, d].map((snapshot) => [
        snapshot.path,
        { snapshot, description: "生成描述" },
      ])
    );
    props.modelValue = [a, { ...b, description: "用户描述" }, c];
    await nextTick();
    expect(manager.applyGeneratedDescriptions(descriptions)).toEqual(
      new Set([b.path, d.path])
    );
    expect(emit.mock.calls).toEqual([
      [
        "update:modelValue",
        [
          { ...a, description: "生成描述" },
          { ...b, description: "用户描述" },
          { ...c, description: "生成描述" },
        ],
      ],
    ]);
    expect(a.description).toBeUndefined();
  });

  it("closes an unchanged legacy edit without adding a history step", () => {
    const original = asset("legacy", { entryId: undefined });
    const { manager, emit } = open([original]);
    expect(
      manager.saveEdit(original, {
        id: original.id,
        description: "",
        group: "default",
      })
    ).toBe(true);
    expect(emit).not.toHaveBeenCalled();
  });
});
