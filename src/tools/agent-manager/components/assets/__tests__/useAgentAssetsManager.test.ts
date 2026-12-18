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

import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAgentAssetsManager } from "../useAgentAssetsManager";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  open: vi.fn(),
  importAsset: vi.fn(),
  removeAssets: vi.fn(),
  confirm: vi.fn(),
  error: vi.fn(),
  success: vi.fn(),
  warning: vi.fn(),
}));

vi.mock("../../../services/agentPrivateAssetClient", () => ({
  importAgentPrivateAsset: mocks.importAsset,
  removeAgentPrivateAssets: mocks.removeAssets,
  getAgentPrivateAssetPath: vi.fn(),
}));
vi.mock("element-plus", () => ({ ElMessageBox: { confirm: mocks.confirm } }));
vi.mock("@/platform/native/core", () => ({
  invoke: mocks.invoke,
  convertFileSrc: vi.fn(),
}));

vi.mock("@/platform/modules/dialog", () => ({ showOpenDialog: mocks.open }));

vi.mock("@vueuse/core", () => ({
  useClipboard: () => ({ copy: vi.fn() }),
}));

vi.mock("@/utils/appPath", () => ({
  getAppConfigDir: vi.fn(),
}));

vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ error: mocks.error }),
}));

vi.mock("@/utils/logger", () => ({
  createModuleLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));

vi.mock("@/utils/customMessage", () => ({
  customMessage: {
    success: mocks.success,
    warning: mocks.warning,
  },
}));

describe("useAgentAssetsManager", () => {
  beforeEach(() => {
    mocks.invoke.mockReset();
    mocks.open.mockReset().mockResolvedValue(null);
    mocks.error.mockReset();
    mocks.success.mockReset();
    mocks.warning.mockReset();
    mocks.importAsset.mockReset();
    mocks.removeAssets.mockReset();
    mocks.confirm.mockReset().mockResolvedValue(true);
    mocks.importAsset.mockResolvedValue({
      filename: "听歌.png",
      path: "assets/听歌.png",
      mimeType: "image/png",
      size: 3,
    });
  });

  it("appends after legacy weights and keeps the dragged order across edits and reopening", () => {
    const assetGroups = [
      { id: "music", displayName: "音乐" },
      { id: "scenes", displayName: "场景", sortOrder: 50 },
    ];
    const emit = vi.fn();
    const manager = useAgentAssetsManager(
      { modelValue: [], agentId: "agent-1", assetGroups },
      emit
    );
    manager.saveGroup({ id: "voice", displayName: "语音" }, false);
    const groups = manager.sortedGroups.value;
    expect(groups.map((g) => g.id)).toEqual(["scenes", "music", "voice"]);

    manager.reorderGroups([groups[2], groups[0], groups[1]]);
    manager.saveGroup({ id: "music", displayName: "配乐" }, true);
    const [event, saved] = emit.mock.lastCall!;
    expect(event).toBe("update:assetGroups");
    const reopened = useAgentAssetsManager(
      { modelValue: [], agentId: "agent-1", assetGroups: saved },
      vi.fn()
    );
    expect(reopened.sortedGroups.value.map((g) => g.displayName)).toEqual([
      "语音",
      "场景",
      "配乐",
    ]);
    expect(assetGroups[1].sortOrder).toBe(50);
  });

  it("edits an imported Chinese group and reserves the built-in filters for new groups", () => {
    const emit = vi.fn();
    const manager = useAgentAssetsManager(
      {
        modelValue: [],
        agentId: "agent-1",
        assetGroups: [{ id: "冬季限定", displayName: "冬季限定" }],
      },
      emit
    );
    expect(
      manager.saveGroup({ id: "冬季限定", displayName: "雪天" }, true)
    ).toBe(true);
    expect(manager.sortedGroups.value[0]).toMatchObject({
      id: "冬季限定",
      displayName: "雪天",
    });
    for (const id of ["all", "default"])
      expect(manager.saveGroup({ id, displayName: "保留项" }, false)).toBe(
        false
      );
  });
  it("imports native picker results as local paths and leaves cancellation unchanged", async () => {
    const manager = useAgentAssetsManager(
      { modelValue: [], agentId: "agent-1" },
      vi.fn()
    );
    mocks.open.mockResolvedValueOnce(["C:/fixtures/听歌.png"]);
    await manager.selectAssetFiles();
    expect(mocks.open).toHaveBeenCalledWith({
      multiple: true,
      directory: false,
    });
    expect(mocks.importAsset).toHaveBeenCalledWith(
      "agent-1",
      "听歌.png",
      "C:/fixtures/听歌.png",
      "听歌"
    );
    await manager.selectAssetFiles();
    expect(mocks.importAsset).toHaveBeenCalledOnce();
    expect(manager.assets.value).toHaveLength(1);
  });

  it("keeps entry identity on edits but renews it on a same-name upload after deletion", async () => {
    const manager = useAgentAssetsManager(
      { modelValue: [], agentId: "agent-1" },
      vi.fn()
    );
    const upload = () => manager.handleFileUpload(["C:/fixtures/听歌.png"]);
    await upload();
    const original = manager.assets.value[0];
    expect(original.entryId).toBeTruthy();
    manager.saveEdit(original, {
      id: "听歌.v2",
      group: "faces",
      description: "",
    });
    expect(manager.assets.value[0]).toMatchObject({
      id: "听歌.v2",
      entryId: original.entryId,
    });
    mocks.removeAssets.mockResolvedValueOnce({
      removed: [original.path],
      failed: [],
    });
    await manager.handleDeleteAsset(manager.assets.value[0]);
    await upload();
    expect(manager.assets.value[0].entryId).toBeTruthy();
    expect(manager.assets.value[0].entryId).not.toBe(original.entryId);
  });

  it.each(["switch", "close"])(
    "discards a native selection after the editor %s",
    async (change) => {
      const props = { modelValue: [], agentId: "agent-1", active: true };
      const manager = useAgentAssetsManager(props, vi.fn());
      let finish!: (value: string[]) => void;
      mocks.open.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          })
      );
      const pending = manager.selectAssetFiles();
      if (change === "switch") props.agentId = "agent-2";
      else props.active = false;
      finish(["C:/fixtures/听歌.png"]);
      await pending;
      expect(mocks.importAsset).not.toHaveBeenCalled();
      expect(manager.assets.value).toEqual([]);
    }
  );

  it("imports clipboard files while preserving text paste and inactive editors", async () => {
    const props = { modelValue: [], agentId: "agent-1", active: true };
    const manager = useAgentAssetsManager(props, vi.fn());
    const image = new File([new Uint8Array([1, 2, 3])], "听歌.png", {
      type: "image/png",
    });
    const preventDefault = vi.fn(),
      stopPropagation = vi.fn();
    const event = (items: unknown[]) =>
      ({
        clipboardData: { items },
        preventDefault,
        stopPropagation,
      }) as unknown as ClipboardEvent;
    const imageItem = { kind: "file", getAsFile: () => image };
    await manager.handlePaste(event([{ kind: "string" }]));
    expect(preventDefault).not.toHaveBeenCalled();
    props.active = false;
    await manager.handlePaste(event([imageItem]));
    expect(mocks.importAsset).not.toHaveBeenCalled();
    props.active = true;
    await manager.handlePaste(event([imageItem]));
    expect(mocks.importAsset).toHaveBeenCalledWith(
      "agent-1",
      "听歌.png",
      image,
      "听歌"
    );
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(stopPropagation).toHaveBeenCalledOnce();
    expect(manager.assets.value).toHaveLength(1);
  });

  it("同时收到同名路径和 File 导入时只保存一次", async () => {
    const emit = vi.fn();
    const manager = useAgentAssetsManager(
      {
        modelValue: [],
        assetGroups: [],
        agentId: "agent-1",
      },
      emit
    );
    const file = {
      name: "听歌.png",
      arrayBuffer: vi.fn().mockResolvedValue(new Uint8Array([1, 2, 3]).buffer),
    } as unknown as File;

    await Promise.all([
      manager.handleFileObjectsUpload([file]),
      manager.handleFileUpload(["C:\\fixtures\\听歌.png"]),
    ]);

    expect(mocks.importAsset).toHaveBeenCalledTimes(1);
    expect(mocks.importAsset).toHaveBeenCalledWith(
      "agent-1",
      "听歌.png",
      file,
      "听歌"
    );
    expect(manager.assets.value).toHaveLength(1);
    expect(manager.assets.value[0]).toMatchObject({
      filename: "听歌.png",
      group: "default",
    });
    expect(emit).toHaveBeenCalledWith("physical-change");
  });
  it("keeps late uploads with their original Agent and preserves the selected upload group", async () => {
    const props = { modelValue: [], assetGroups: [], agentId: "first" };
    const emit = vi.fn();
    const manager = useAgentAssetsManager(props, emit);
    manager.selectedGroup.value = "scenes";
    let finish!: (v: unknown) => void;
    mocks.importAsset.mockImplementationOnce(
      () => new Promise((r) => (finish = r))
    );
    const pending = manager.handleFileUpload(["C:/fixture/late.png"]);
    await Promise.resolve();
    props.agentId = "second";
    manager.assets.value = [];
    finish({
      filename: "late.png",
      path: "assets/late.png",
      mimeType: "image/png",
      size: 3,
    });
    await pending;
    expect(manager.assets.value).toEqual([]);
    expect(emit).not.toHaveBeenCalled();
    expect(mocks.success).not.toHaveBeenCalled();
    await manager.handleFileUpload(["C:/fixture/current.png"]);
    expect(manager.assets.value[0].group).toBe("scenes");
  });
  it("removes successful physical deletions only and keeps failed items selected", async () => {
    const a = {
      id: "a",
      path: "assets/a.png",
      filename: "a.png",
      type: "image" as const,
    };
    const b = { ...a, id: "b", path: "assets/b.png" };
    const manager = useAgentAssetsManager(
      { modelValue: [a, b], agentId: "first" },
      vi.fn()
    );
    manager.selectedAssetIds.value = new Set(["a", "b"]);
    manager.isSelectionMode.value = true;
    mocks.removeAssets.mockResolvedValue({
      removed: [a.path],
      failed: [{ path: b.path, message: "locked" }],
    });
    await manager.handleBatchDelete();
    expect(manager.assets.value).toEqual([b]);
    expect([...manager.selectedAssetIds.value]).toEqual(["b"]);
    expect(manager.isSelectionMode.value).toBe(true);
  });
  it("applies generated descriptions immutably and protects edited or removed assets", () => {
    const original = {
      id: "sample",
      path: "assets/sample.png",
      filename: "sample.png",
      type: "image" as const,
      description: "",
    };
    const emit = vi.fn();
    const manager = useAgentAssetsManager(
      { modelValue: [original], agentId: "agent-1" },
      emit
    );
    expect(manager.applyGeneratedDescription({ ...original }, "图片描述")).toBe(
      true
    );
    expect(original.description).toBe("");
    expect(manager.assets.value[0].description).toBe("图片描述");
    const snapshot = { ...manager.assets.value[0] };
    manager.assets.value[0].description = "用户新输入";
    expect(manager.applyGeneratedDescription(snapshot, "迟到的描述")).toBe(
      false
    );
    manager.assets.value = [];
    expect(
      manager.applyGeneratedDescription(snapshot, "已删除的资产描述")
    ).toBe(false);
    expect(emit.mock.calls.map(([event]) => event)).toEqual([
      "update:modelValue",
    ]);
  });

  it("saves edits against the current asset after an immutable description update", () => {
    const original = {
      id: "sample",
      path: "assets/sample.png",
      filename: "sample.png",
      type: "image" as const,
    };
    const manager = useAgentAssetsManager(
      { modelValue: [original], agentId: "agent-1" },
      vi.fn()
    );
    manager.applyGeneratedDescription(original, "生成描述");
    expect(
      manager.saveEdit(original, {
        id: "renamed",
        description: "修改后的描述",
        group: "scenes",
      })
    ).toBe(true);
    expect(manager.assets.value[0]).toMatchObject({
      id: "renamed",
      description: "修改后的描述",
      group: "scenes",
    });
    expect(original.id).toBe("sample");
  });
});
