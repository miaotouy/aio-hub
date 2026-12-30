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
import { computed, nextTick, ref } from "vue";
import type { Asset } from "@/types/asset-management";
import type { KnowledgeReference } from "@/shared/knowledge/types";
import { activeSessionMentions, mentionMarker } from "@/shared/chat/session-mentions";

const draftDisk = vi.hoisted(() => ({
  value: null as unknown,
  fail: false,
  loadFail: false,
}));
vi.mock("../../storage/useChatInputDraftStorage", () => ({
  loadChatInputDrafts: vi.fn(async () => {
    if (draftDisk.loadFail) throw new Error("draft read failed");
    return draftDisk.value ? JSON.parse(JSON.stringify(draftDisk.value)) : null;
  }),
  saveChatInputDrafts: vi.fn(async (state: unknown) => {
    if (draftDisk.fail) throw new Error("disk full");
    draftDisk.value = JSON.parse(JSON.stringify(state));
  }),
}));

const attachments = ref<Asset[]>([]);
const syncStateMock = vi.fn();
const syncListeners = new Map<string, (payload: any) => void>();
const addAttachmentsMock = vi.fn();
let completeImport: (oldId: string, asset: Asset) => void;

const storage = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  value: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
    clear: () => storage.clear(),
  },
  configurable: true,
});

vi.mock("@/platform/native/events", () => ({
  listen: vi.fn(async () => vi.fn()),
}));

vi.mock("@/composables/useWindowSyncBus", () => ({
  useWindowSyncBus: () => ({
    windowType: "main",
    syncState: syncStateMock,
    onMessage: vi.fn((name: string, fn: (payload: any) => void) => {
      syncListeners.set(name, fn);
      return () => syncListeners.delete(name);
    }),
  }),
}));

vi.mock("@/composables/useStateSyncEngine", () => ({
  registerSyncSource: vi.fn(() => vi.fn()),
}));

vi.mock("../../features/useAttachmentManager", () => ({
  useAttachmentManager: () => ({
    attachments,
    isProcessing: ref(false),
    hasAttachments: computed(() => attachments.value.length > 0),
    count: computed(() => attachments.value.length),
    isFull: computed(() => false),
    maxCount: 100,
    onImportComplete: (callback: typeof completeImport) => {
      completeImport = callback;
    },
    addAttachments: addAttachmentsMock,
    addAsset: (asset: Asset) => {
      attachments.value.push(asset);
      return true;
    },
    addAssets: (assetsToAdd: Asset[]) => {
      attachments.value.push(...assetsToAdd);
      return assetsToAdd.length;
    },
    removeAttachmentById: (assetId: string) => {
      attachments.value = attachments.value.filter(
        (asset) => asset.id !== assetId
      );
    },
    clearAttachments: () => {
      attachments.value = [];
    },
    syncAttachments: (newAssets: Asset[]) => {
      attachments.value = [...newAssets];
    },
  }),
}));

import { clearAllInstances, getInstance } from "@/utils/singleton";

const { useChatInputManager } = await import("../useChatInputManager");

function createAsset(id: string): Asset {
  return {
    id,
    type: "document",
    name: `${id}.txt`,
    mimeType: "text/plain",
    path: `texts/${id}.txt`,
    size: 12,
    sourceModule: "llm-chat",
    createdAt: "2026-01-01T00:00:00.000Z",
    origins: [],
  };
}

function createKnowledgeReference(id: string): KnowledgeReference {
  return {
    schemaVersion: 1,
    type: "knowledge",
    libraryIds: [id],
    mode: "search",
    libraries: [{ id, name: `Library ${id}`, availability: "available" }],
  };
}

describe("useChatInputManager session drafts", () => {
  beforeEach(async () => {
    draftDisk.fail = false;
    draftDisk.loadFail = false;
    attachments.value = [];
    syncStateMock.mockReset();
    addAttachmentsMock.mockReset();
    localStorage.clear();
    const manager = useChatInputManager();
    await manager.ready;
    manager.clearAllDrafts();
    manager.setActiveSessionId(null);
    await manager.flushDrafts();
  });

  it("deduplicates repeated inline imports and restores their attachment after undo", async () => {
    const manager = useChatInputManager();
    manager.setActiveSessionId("stickers");
    await nextTick();
    manager.setContent("甲，乙。");
    const image = { path: "sticker.png", src: "sticker.png", name: "偷看" };
    addAttachmentsMock.mockResolvedValue([]);
    const insertAt = (at: number) => (placeholder: string) => {
      const text = manager.inputText.value;
      manager.setContent(text.slice(0, at) + placeholder + text.slice(at));
    };
    const first = manager.insertInlineImage(image, insertAt(1));
    const second = manager.insertInlineImage(
      image,
      insertAt(manager.inputText.value.length - 1)
    );
    await Promise.all([first, second]);
    expect(addAttachmentsMock).toHaveBeenCalledTimes(1);
    const id = addAttachmentsMock.mock.calls[0][1].inlineImage.id;
    const fallback = `【file::uploading:${id}】`;
    expect(manager.getContent()).toBe(`甲${fallback}，乙${fallback}。`);

    const ordinary = createAsset("ordinary");
    const sticker: Asset = {
      ...createAsset("real-image"),
      type: "image",
      inlineOnly: true,
    };
    attachments.value = [ordinary, sticker];
    completeImport(id, sticker);
    await nextTick();
    const marker = "【file::real-image】";
    expect(manager.getContent()).toBe(`甲${marker}，乙${marker}。`);
    manager.setContent(`甲，乙${marker}。`);
    await nextTick();
    expect(manager.getAttachments()).toEqual([ordinary, sticker]);
    manager.setContent("甲，乙。");
    await nextTick();
    expect(manager.getAttachments()).toEqual([ordinary]);
    manager.setContent(`甲，乙${marker}。`);
    await nextTick();
    expect(manager.getAttachments()).toEqual([ordinary, sticker]);
  });

  it("restores both selections on a failed shared import and keeps subsequent typing", async () => {
    const manager = useChatInputManager();
    manager.setActiveSessionId("failed-import");
    await nextTick();
    manager.setContent("今天很热");
    const image = { path: "hot.png", src: "hot.png", name: "热" };
    addAttachmentsMock.mockResolvedValue([
      { path: image.path, reason: "读取失败" },
    ]);
    const first = manager.insertInlineImage(
      image,
      (marker) => manager.setContent("今天很热" + marker),
      "很热"
    );
    await manager.insertInlineImage(
      image,
      (marker) =>
        manager.setContent(
          "今天" + marker + manager.getContent().slice(2) + "！"
        ),
      "今天"
    );
    expect(await first).toBe("读取失败");
    expect(manager.getContent()).toBe("今天很热！");
    expect(manager.isProcessingAttachments.value).toBe(false);
  });

  it("invalidates an in-flight image selection when the draft switches", async () => {
    const manager = useChatInputManager();
    manager.setActiveSessionId("source-chat");
    await nextTick();
    manager.setContent("旧草稿");
    let finish!: () => void;
    addAttachmentsMock.mockImplementation(() =>
      new Promise<void>((resolve) => {
        finish = () => resolve();
      }).then(() => [])
    );
    const request = manager.insertInlineImage(
      { path: "sticker.png", src: "sticker.png", name: "偷看" },
      (marker) => manager.setContent("旧草稿" + marker),
      "草稿"
    );
    expect(manager.isProcessingAttachments.value).toBe(true);
    const isCurrent = addAttachmentsMock.mock.calls[0][1].inlineImage.isCurrent;
    manager.setActiveSessionId("target-chat");
    await nextTick();
    manager.setContent("新草稿");
    expect(isCurrent()).toBe(false);
    finish();
    await request;
    expect(manager.getDraftSnapshot("source-chat").text).toBe("旧草稿");
    expect(manager.getContent()).toBe("新草稿");
    expect(manager.getAttachments()).toEqual([]);
  });

  it("merges a recalled input with same-turn edits and persists it in the original session", async () => {
    const manager = useChatInputManager();
    manager.setActiveSessionId("queue-session");
    const current = createAsset("current");
    const recalled = createAsset("recalled");
    manager.setContent("new draft");
    manager.addAsset(current);
    manager.setKnowledgeReference(createKnowledgeReference("current-library"));
    manager.mergeDraft("queue-session", {
      text: "original {{macro}}",
      attachments: [current, recalled],
      virtualAttachments: [
        {
          id: "material",
          kind: "text",
          title: "Material",
          text: "full material",
        },
      ],
      knowledgeReference: createKnowledgeReference("recalled-library"),
    });
    await manager.flushDrafts();
    manager.setActiveSessionId("other-session");
    manager.setContent("other draft");
    manager.mergeDraft("queue-session", { text: "another recall" });
    expect(manager.inputText.value).toBe("other draft");
    manager.setActiveSessionId("queue-session");
    expect(manager.inputText.value).toBe(
      "new draft\n\noriginal {{macro}}\n\nanother recall"
    );
    expect(manager.attachments.value.map((asset) => asset.id)).toEqual([
      "current",
      "recalled",
    ]);
    expect(manager.virtualAttachments.value[0].text).toBe("full material");
    expect(manager.knowledgeReference.value?.libraryIds).toEqual([
      "current-library",
      "recalled-library",
    ]);
    await manager.flushDrafts();
    expect(
      (draftDisk.value as { drafts: Record<string, { text: string }> }).drafts[
        "queue-session"
      ].text
    ).toBe(manager.inputText.value);
  });

  it("preserves saved and legacy drafts after a failed restore and recovers on retry", async () => {
    const manager = useChatInputManager();
    manager.setActiveSessionId("restore-session");
    await nextTick();
    manager.setContent("已保存的材料");
    await manager.flushDrafts();
    getInstance<{ destroy(): void }>("ChatInputManager")?.destroy();
    clearAllInstances();
    // Finish the previous instance's final write before simulating the next startup.
    await manager.flushDrafts();
    const saved = JSON.parse(JSON.stringify(draftDisk.value));
    localStorage.setItem("llm-chat-input-drafts", JSON.stringify(saved));
    draftDisk.loadFail = true;
    const restored = useChatInputManager();
    await restored.ready;
    expect(restored.saveStatus.value).toBe("error");
    await expect(restored.flushDrafts()).rejects.toThrow();
    expect(draftDisk.value).toEqual(saved);
    expect(localStorage.getItem("llm-chat-input-drafts")).not.toBeNull();

    draftDisk.loadFail = false;
    await restored.flushDrafts();
    restored.setActiveSessionId("restore-session");
    expect(restored.inputText.value).toBe("已保存的材料");
    expect(restored.saveStatus.value).toBe("saved");
    expect(localStorage.getItem("llm-chat-input-drafts")).toBeNull();
  });

  it("restores the pending session input and attachments from draft storage after recreation", async () => {
    const manager = useChatInputManager();
    manager.setActiveSessionId("pending-session");
    await nextTick();
    const asset = createAsset("pending-attachment");
    manager.setContent("尚未发送的输入");
    manager.addAsset(asset);
    manager.setTemporaryModel({ profileId: "profile", modelId: "model" });
    manager.setKnowledgeReference(createKnowledgeReference("pending-library"));
    manager.setTemporaryThinking({ reasoningEffort: "" });

    window.dispatchEvent(new Event("beforeunload"));
    await manager.flushDrafts();
    const original = getInstance<{ destroy(): void }>("ChatInputManager");
    original?.destroy();
    clearAllInstances();
    attachments.value = [];
    const restored = useChatInputManager();
    // 与 Store 启动绑定顺序一致：先清空选择，再恢复稳定草稿 ID。
    restored.setActiveSessionId(null);
    restored.setActiveSessionId("pending-session");
    await restored.ready;
    expect(restored.inputText.value).toBe("尚未发送的输入");
    expect(restored.attachments.value).toEqual([asset]);
    expect(restored.temporaryModel.value).toEqual({
      profileId: "profile",
      modelId: "model",
    });
    expect(restored.temporaryThinking.value).toEqual({ reasoningEffort: "" });
    expect(restored.knowledgeReference.value?.libraryIds).toEqual([
      "pending-library",
    ]);
    restored.setActiveSessionId("history-session");
    expect(restored.inputText.value).toBe("");
    restored.setActiveSessionId("pending-session");
    expect(restored.inputText.value).toBe("尚未发送的输入");
  });

  it("restores independent companion drafts without replacing the parent editor", async () => {
    const input = useChatInputManager();
    await input.ready;
    input.setActiveSessionId("parent");
    await nextTick();
    input.setContent("主会话未发");
    input.setCompanionDraft("left", "补充材料");
    input.setCompanionDraft("right", "另一个问题");
    input.setCompanionDraft("right", "");
    await input.flushDrafts();
    getInstance<{ destroy(): void }>("ChatInputManager")?.destroy();
    clearAllInstances();
    const restored = useChatInputManager();
    await restored.ready;
    restored.setActiveSessionId("parent");
    expect(restored.inputText.value).toBe("主会话未发");
    expect(restored.companionDraft("left")).toBe("补充材料");
    expect(restored.companionDraft("right")).toBe("");
  });
  it("copies a draft with attachments to another session without clearing source", () => {
    const manager = useChatInputManager();
    const asset = createAsset("asset-copy");

    manager.setActiveSessionId("session-a");
    manager.setContent("draft text");
    manager.addAsset(asset);
    manager.moveDraftToSession("session-a", "session-b", "copy");

    expect(manager.getDraftSnapshot("session-a").text).toBe("draft text");
    expect(
      manager.getDraftSnapshot("session-a").attachments.map((item) => item.id)
    ).toEqual(["asset-copy"]);
    expect(manager.getDraftSnapshot("session-b").text).toBe("draft text");
    expect(
      manager.getDraftSnapshot("session-b").attachments.map((item) => item.id)
    ).toEqual(["asset-copy"]);
  });

  it("moves a draft with attachments and clears the source session", () => {
    const manager = useChatInputManager();
    const asset = createAsset("asset-move");

    manager.setActiveSessionId("session-a");
    manager.setContent("move me");
    manager.addAsset(asset);
    manager.moveDraftToSession("session-a", "session-b", "move");

    expect(manager.getDraftSnapshot("session-a").text).toBe("");
    expect(manager.getDraftSnapshot("session-a").attachments).toEqual([]);
    expect(manager.getDraftSnapshot("session-b").text).toBe("move me");
    expect(
      manager.getDraftSnapshot("session-b").attachments.map((item) => item.id)
    ).toEqual(["asset-move"]);
  });

  // 保护完整 file URL 的替换边界与失败重试行为；只断言输入、附件与转换结果。
  it.each([
    [
      "file://G:\\work\\Tencent Files\\image.png",
      '"',
      "G:\\work\\Tencent Files\\image.png",
    ],
    [
      "file:///G:/work/Tencent Files/image.png",
      "'",
      "G:\\work\\Tencent Files\\image.png",
    ],
    [
      "FILE://G:\\work\\Tencent Files\\image.png",
      '"',
      "G:\\work\\Tencent Files\\image.png",
    ],
    [
      "file://G:\\work\\O'Brien\\image.png",
      '"',
      "G:\\work\\O'Brien\\image.png",
    ],
  ])("converts the complete QQ image URL %s", async (url, quote, path) => {
    const manager = useChatInputManager();
    const asset = {
      ...createAsset("qq-image"),
      name: "image.png",
      path,
    };
    addAttachmentsMock.mockImplementation(async () => {
      attachments.value.push(asset);
    });
    manager.setContent(`QQ 消息\n<img src=${quote}${url}${quote} />\n后续消息`);

    expect(await manager.convertPathsToAttachments()).toEqual({
      successCount: 1,
      failedCount: 0,
      totalCount: 1,
      failures: [],
    });
    expect(addAttachmentsMock).toHaveBeenCalledExactlyOnceWith([asset.path], {
      notify: false,
    });
    expect(manager.inputText.value).toBe(
      `QQ 消息\n<img src=${quote}【file::qq-image】${quote} />\n后续消息`
    );
  });

  it("retains the complete file URL when an attachment import fails", async () => {
    const manager = useChatInputManager();
    const text = '<img src="file://G:\\work\\missing.png" />';
    manager.setContent(text);
    addAttachmentsMock.mockResolvedValue([
      {
        path: "G:\\work\\missing.png",
        reason: "文件不存在，请检查路径是否完整",
      },
    ]);

    expect(await manager.convertPathsToAttachments()).toEqual({
      successCount: 0,
      failedCount: 1,
      totalCount: 1,
      failures: [
        {
          path: "file://G:\\work\\missing.png",
          reason: "文件不存在，请检查路径是否完整",
        },
      ],
    });
    expect(manager.inputText.value).toBe(text);
  });

  it("converts paths without per-file attachment notifications", async () => {
    const manager = useChatInputManager();
    addAttachmentsMock.mockImplementation(async ([path]: string[]) => {
      const fileName = path.split("\\").pop() || path;
      attachments.value.push({
        id: `asset-${fileName}`,
        uploadingId: `uploading-${fileName}`,
        type: "document",
        name: fileName,
        mimeType: "text/plain",
        path,
        size: 12,
        sourceModule: "llm-chat",
        createdAt: "2026-01-01T00:00:00.000Z",
        origins: [],
        importStatus: "pending",
      });
    });
    manager.setContent("C:\\first.txt\nD:\\second.txt");

    const result = await manager.convertPathsToAttachments();

    expect(addAttachmentsMock).toHaveBeenNthCalledWith(1, ["C:\\first.txt"], {
      notify: false,
    });
    expect(addAttachmentsMock).toHaveBeenNthCalledWith(2, ["D:\\second.txt"], {
      notify: false,
    });
    expect(result).toEqual({
      successCount: 2,
      failedCount: 0,
      totalCount: 2,
      failures: [],
    });
    expect(manager.inputText.value).toBe(
      "【file::uploading:uploading-first.txt】\n【file::uploading:uploading-second.txt】"
    );
  });

  it.each([
    ["E:/docs/my notes.md", "  gpt刚写的", "E:\\docs\\my notes.md"],
    ["C:/docs/REPORT.MARKDOWN", "这是说明", "C:\\docs\\REPORT.MARKDOWN"],
    ["file:///C:/my%20notes.md", " 这是说明", "C:\\my notes.md"],
    [
      "/home/mty/folder.md/my notes.md",
      "，说明包含 1/2",
      "/home/mty/folder.md/my notes.md",
    ],
  ])(
    "converts %s while preserving inline prose in the body and materials",
    async (path, prose, localPath) => {
      const manager = useChatInputManager();
      const text = path + prose;
      addAttachmentsMock.mockImplementation(async ([candidate]: string[]) => {
        if (candidate === localPath) {
          attachments.value.push({ ...createAsset("notes"), path: candidate });
          return [];
        }
        return [{ path: candidate, reason: "文件不存在，请检查路径是否完整" }];
      });
      manager.setContent(text);
      manager.addVirtualAttachment({
        id: "material",
        kind: "text",
        title: "材料",
        text,
      });
      const result = await manager.convertPathsToAttachments();
      expect(result).toEqual({
        successCount: 1,
        failedCount: 0,
        totalCount: 1,
        failures: [],
      });
      expect(manager.inputText.value).toBe("【file::notes】" + prose);
      expect(manager.virtualAttachments.value[0].text).toBe(
        "【file::notes】" + prose
      );
    }
  );

  it.each([
    "C:/docs/old.md notes.txt",
    "/home/mty/README",
    "C:/docs/file.custom",
  ])("preserves the complete existing filename %s", async (path) => {
    const manager = useChatInputManager();
    addAttachmentsMock.mockImplementation(async ([candidate]: string[]) => {
      attachments.value.push({ ...createAsset("full-name"), path: candidate });
      return [];
    });
    manager.setContent(path);
    expect((await manager.convertPathsToAttachments()).successCount).toBe(1);
    expect(manager.inputText.value).toBe("【file::full-name】");
    expect(addAttachmentsMock).toHaveBeenCalledTimes(1);
  });

  it("prefers the longer existing filename over an existing prefix when prose follows", async () => {
    const manager = useChatInputManager();
    manager.setContent("C:/docs/old.md notes.txt 说明");
    addAttachmentsMock.mockImplementation(async ([path]: string[]) => {
      if (["C:\\docs\\old.md", "C:\\docs\\old.md notes.txt"].includes(path)) {
        attachments.value.push({
          ...createAsset(path.endsWith(".txt") ? "full-name" : "prefix"),
          path,
        });
      }
      return [];
    });
    expect((await manager.convertPathsToAttachments()).successCount).toBe(1);
    expect(manager.inputText.value).toBe("【file::full-name】 说明");
    expect(attachments.value.map(({ id }) => id)).toEqual(["full-name"]);
  });

  it.each(["C:/docs/folder.md/README", "C:/docs/file.mdbackup"])(
    "keeps the missing path %s intact",
    async (path) => {
      const manager = useChatInputManager();
      manager.setContent(path);
      addAttachmentsMock.mockResolvedValue([{ path, reason: "文件不存在" }]);
      expect((await manager.convertPathsToAttachments()).failures).toEqual([
        { path, reason: "文件不存在" },
      ]);
      expect(manager.inputText.value).toBe(path);
      expect(addAttachmentsMock).toHaveBeenCalledTimes(1);
    }
  );

  it("converts Linux paths and encoded file URIs without changing path separators", async () => {
    const manager = useChatInputManager();
    addAttachmentsMock.mockImplementation(async ([path]: string[]) => {
      attachments.value.push({
        ...createAsset(`asset-${attachments.value.length}`),
        path,
        name: path.split("/").pop()!,
      });
    });
    manager.setContent(
      "/home/mty/测试 file.txt\nfile:///tmp/hello%20world.txt"
    );
    const result = await manager.convertPathsToAttachments();
    expect(result).toEqual({
      successCount: 2,
      failedCount: 0,
      totalCount: 2,
      failures: [],
    });
    expect(addAttachmentsMock).toHaveBeenNthCalledWith(
      1,
      ["/home/mty/测试 file.txt"],
      { notify: false }
    );
    expect(addAttachmentsMock).toHaveBeenNthCalledWith(
      2,
      ["/tmp/hello world.txt"],
      { notify: false }
    );
    expect(manager.inputText.value).toBe(
      "【file::asset-0】\n【file::asset-1】"
    );
  });

  it("keeps a Windows file URI as a single encoded path", async () => {
    const manager = useChatInputManager();
    addAttachmentsMock.mockImplementation(async ([path]: string[]) => {
      attachments.value.push({ ...createAsset("windows-uri"), path });
    });
    manager.setContent("file:///C:/my%20file.txt");
    expect(await manager.convertPathsToAttachments()).toEqual({
      successCount: 1,
      failedCount: 0,
      totalCount: 1,
      failures: [],
    });
    expect(addAttachmentsMock).toHaveBeenCalledWith(
      [String.raw`C:\my file.txt`],
      { notify: false }
    );
    expect(manager.inputText.value).toBe("【file::windows-uri】");
  });

  // Protect the reported regression: a draft containing only pasted material must convert and persist links.
  it.each(["import callback", "repair scan"])(
    "converts links inside text-only attachments and repairs imported IDs through %s",
    async (repair) => {
      const manager = useChatInputManager();
      manager.setActiveSessionId("pasted-links");
      const material = {
        id: "pasted-record",
        kind: "text" as const,
        title: "粘贴文本 1",
        text: '聊天记录\n<img src="file:///C:/chat/image.png" />\n后续消息',
      };
      manager.addVirtualAttachment(material);
      await nextTick();
      addAttachmentsMock.mockImplementation(async ([path]: string[]) => {
        attachments.value.push({
          ...createAsset("pending-image"),
          path,
          uploadingId: "image-upload",
          importStatus: "pending",
        });
      });

      expect(await manager.convertPathsToAttachments()).toEqual({
        successCount: 1,
        failedCount: 0,
        totalCount: 1,
        failures: [],
      });
      expect(addAttachmentsMock).toHaveBeenCalledExactlyOnceWith(
        ["C:\\chat\\image.png"],
        { notify: false }
      );
      expect(manager.inputText.value).toBe("");
      expect(manager.virtualAttachments.value[0]).toEqual({
        ...material,
        text: material.text.replace(
          "file:///C:/chat/image.png",
          "【file::uploading:image-upload】"
        ),
      });
      attachments.value[0].id = "imported-image";
      attachments.value[0].importStatus = "complete";
      if (repair === "import callback") {
        manager.updatePlaceholderId("image-upload", "imported-image");
      } else {
        // Set completion and scan in the same turn, before the attachment watcher runs.
        manager.scanAndFixPlaceholders();
      }
      const converted = {
        ...material,
        text: material.text.replace(
          "file:///C:/chat/image.png",
          "【file::imported-image】"
        ),
      };
      expect(manager.virtualAttachments.value).toEqual([converted]);
      expect(material.text).toContain("file:///C:/chat/image.png");
      await nextTick();
      await manager.flushDrafts();
      manager.setActiveSessionId("other-draft");
      manager.setActiveSessionId("pasted-links");
      expect(manager.virtualAttachments.value).toEqual([converted]);
      getInstance<{ destroy(): void }>("ChatInputManager")?.destroy();
      clearAllInstances();
      const restored = useChatInputManager();
      restored.setActiveSessionId("pasted-links");
      await restored.ready;
      expect(restored.inputText.value).toBe("");
      expect(restored.virtualAttachments.value).toEqual([converted]);
      expect(restored.attachments.value[0].id).toBe("imported-image");
    }
  );

  it("deduplicates paths across the body and materials while retaining failed links", async () => {
    const manager = useChatInputManager();
    const path = "C:\\chat\\shared.png";
    const missing = "file:///C:/chat/missing.png";
    const first = {
      id: "first-record",
      kind: "text" as const,
      title: "第一段",
      text: '<img src="' + path + '" />\n<img src="' + missing + '" />',
    };
    const second = {
      ...first,
      id: "second-record",
      title: "第二段",
      text: path,
    };
    manager.setContent(path);
    manager.addVirtualAttachment(first);
    manager.addVirtualAttachment(second);
    await nextTick();
    addAttachmentsMock.mockImplementation(async ([candidate]: string[]) => {
      if (candidate === path)
        attachments.value.push({ ...createAsset("shared-image"), path });
    });

    expect(await manager.convertPathsToAttachments()).toEqual({
      successCount: 1,
      failedCount: 1,
      totalCount: 2,
      failures: [{ path: missing, reason: "添加附件失败，请检查文件后重试" }],
    });
    expect(addAttachmentsMock).toHaveBeenCalledTimes(2);
    expect(manager.inputText.value).toBe("【file::shared-image】");
    expect(manager.virtualAttachments.value).toEqual([
      { ...first, text: first.text.replace(path, "【file::shared-image】") },
      { ...second, text: "【file::shared-image】" },
    ]);
    expect(manager.virtualAttachments.value[0].text).toContain(missing);
  });

  it("keeps Knowledge references isolated per session and clears them after send", () => {
    const manager = useChatInputManager();
    const reference = createKnowledgeReference("library-a");

    manager.setActiveSessionId("session-a");
    manager.setContent("query a");
    manager.setKnowledgeReference(reference);
    manager.setActiveSessionId("session-b");

    expect(manager.knowledgeReference.value).toBeNull();
    expect(manager.getDraftSnapshot("session-a").knowledgeReference).toEqual(
      reference
    );

    manager.setActiveSessionId("session-a");
    manager.clear("session-a");
    expect(manager.knowledgeReference.value).toBeNull();
    expect(manager.getDraftSnapshot("session-a").knowledgeReference).toBeNull();
  });

  it("restores queued mentions without redirecting a colliding draft marker", async () => {
    const manager = useChatInputManager();
    const text = mentionMarker("same", "新对话");
    const current = { sessionId: "current-source", label: "新对话" };
    const restored = { sessionId: "other-source", label: "新对话", leafId: "old-leaf" };
    manager.setActiveSessionId("mentions");
    manager.setDraftTextWithSessionMentions(text, { same: current });
    manager.mergeDraft("mentions", { text, sessionMentions: { same: restored } });
    const merged = manager.getDraftSnapshot("mentions");
    expect(merged.text).toMatch(/^【@新对话·same】\n\n【@新对话·[a-z0-9]+】$/);
    expect(activeSessionMentions(merged.text, merged.sessionMentions)).toEqual(
      expect.objectContaining({ same: current })
    );
    expect(Object.values(merged.sessionMentions ?? {})).toEqual([
      current,
      { sessionId: restored.sessionId, label: restored.label, pinnedLeafId: restored.leafId },
    ]);

    manager.cutDraft();
    manager.setActiveSessionId("mentions-destination");
    manager.pasteDraft();
    await manager.flushDrafts();
    expect(draftDisk.value).toMatchObject({
      drafts: {
        "mentions-destination": {
          text: merged.text,
          sessionMentions: merged.sessionMentions,
        },
      },
    });
  });

  it("keeps a changed branch choice when the original send is accepted", () => {
    const manager = useChatInputManager();
    const text = mentionMarker("source", "讨论");
    const source = { sessionId: "session-source", label: "讨论" };
    manager.setActiveSessionId("mentions-send");
    manager.setDraftTextWithSessionMentions(text, { source });
    const submitted = manager.getDraftSnapshot("mentions-send");
    manager.setDraftTextWithSessionMentions(text, {
      source: { ...source, pinnedLeafId: "new-choice" },
    });
    manager.clearSubmittedDraft("mentions-send", submitted);
    expect(manager.getDraftSnapshot("mentions-send")).toMatchObject({
      text,
      sessionMentions: { source: { ...source, pinnedLeafId: "new-choice" } },
    });
    manager.setDraftTextWithSessionMentions(text, {
      source: { ...source, pinnedLeafId: "new-choice", leafId: undefined },
    });
    const sent = JSON.parse(JSON.stringify(manager.getDraftSnapshot("mentions-send")));
    manager.clearSubmittedDraft("mentions-send", sent);
    expect(manager.inputText.value).toBe("");
    manager.setDraftTextWithSessionMentions(text, { source });
    manager.setContent("讨论·source");
    expect(manager.getDraftSnapshot("mentions-send").sessionMentions).toBeUndefined();
  });
  // 保护跨工具前置/追加材料的顺序，连同正文和草稿持久化一起验证。
  it("preserves prepended and appended text material order after restoring a draft", async () => {
    const manager = useChatInputManager();
    manager.setActiveSessionId("ordered-materials");
    manager.setContent("原有问题");
    const material = {
      id: "middle",
      kind: "text" as const,
      title: "中间材料",
      text: "中间内容",
    };
    manager.addVirtualAttachment(material);
    manager.addVirtualAttachment(
      { ...material, id: "first" },
      undefined,
      "prepend"
    );
    manager.addVirtualAttachment({ ...material, id: "last" });
    await manager.flushDrafts();
    manager.setActiveSessionId("other-session");
    manager.setActiveSessionId("ordered-materials");
    expect(manager.virtualAttachments.value.map((item) => item.id)).toEqual([
      "first",
      "middle",
      "last",
    ]);
    expect(manager.inputText.value).toBe("原有问题");
  });

  it.each([false, true])(
    "preserves same-turn body and file changes when removing text material (clear files: %s)",
    async (clearFiles) => {
      const manager = useChatInputManager();
      manager.setActiveSessionId("remove-material");
      manager.setContent("原有问题");
      const asset = createAsset("image");
      manager.addAsset(asset);
      const material = {
        id: "pasted-material",
        kind: "text" as const,
        title: "粘贴材料",
        text: "恢复到正文的材料",
      };
      manager.addVirtualAttachment(material);
      await nextTick();

      // Restoring a card and clearing a mixed list both change refs before Vue's watchers run.
      manager.inputText.value = "原有问题\n恢复到正文的材料";
      if (clearFiles) manager.clearAttachments();
      manager.removeVirtualAttachment(material.id);
      await manager.flushDrafts();

      const draft = manager.getDraftSnapshot("remove-material");
      expect(draft.text).toBe("原有问题\n恢复到正文的材料");
      expect(draft.attachments).toEqual(clearFiles ? [] : [asset]);
      expect(draft.virtualAttachments).toEqual([]);
      expect(manager.inputText.value).toBe(draft.text);
      expect(manager.attachments.value).toEqual(draft.attachments);
    }
  );

  it("keeps copied text materials independent across sessions and restores their full text", async () => {
    const manager = useChatInputManager();
    manager.setActiveSessionId("text-source");
    await nextTick();
    const material = {
      id: "material",
      kind: "text" as const,
      title: "代码",
      text: "  首行\r\n\t{{literal}} 😀  ",
    };
    manager.addVirtualAttachment(material);
    expect(manager.hasAttachments.value).toBe(true);
    manager.moveDraftToSession("text-source", "text-copy", "copy");
    const copied = manager.getDraftSnapshot("text-copy").virtualAttachments![0];
    expect(copied.id).not.toBe(material.id);
    await manager.updateVirtualAttachment(
      copied,
      { ...copied, text: "修改后的副本" },
      "text-copy"
    );
    expect(
      manager.getDraftSnapshot("text-source").virtualAttachments![0].text
    ).toBe(material.text);
    await manager.flushDrafts();
    getInstance<{ destroy(): void }>("ChatInputManager")?.destroy();
    clearAllInstances();
    const restored = useChatInputManager();
    restored.setActiveSessionId("text-source");
    await restored.ready;
    expect(restored.virtualAttachments.value[0]).toEqual(material);
    restored.setActiveSessionId("text-copy");
    expect(restored.virtualAttachments.value[0].text).toBe("修改后的副本");
  });

  it("clears imported images and text after the submitted draft passes through the JSON outbox", async () => {
    const manager = useChatInputManager();
    manager.setActiveSessionId("image-send");
    await nextTick();
    manager.setContent("看看这两张图");
    manager.addAssets(
      ["a", "b"].map((id) => ({
        ...createAsset(id),
        type: "image" as const,
        importStatus: "complete" as const,
        inlineOnly: undefined,
      }))
    );
    await nextTick();
    const submitted = JSON.parse(
      JSON.stringify(manager.getDraftSnapshot("image-send"))
    );
    manager.clearSubmittedDraft("image-send", submitted);
    await nextTick();
    expect(manager.inputText.value).toBe("");
    expect(manager.attachments.value).toEqual([]);
  });

  it("preserves a changed attachment order while awaiting the send receipt", async () => {
    const manager = useChatInputManager();
    manager.setActiveSessionId("reordered");
    await nextTick();
    const files = [createAsset("a"), createAsset("b")];
    manager.addAssets(files);
    const submitted = manager.getDraftSnapshot("reordered");
    manager.reorderAttachments([...files].reverse());
    manager.clearSubmittedDraft("reordered", submitted);
    expect(manager.attachments.value.map((file) => file.id)).toEqual(["b", "a"]);
  });

  it("retains unsaved material on disk errors and preserves edits made after submission", async () => {
    const manager = useChatInputManager();
    manager.setActiveSessionId("text-send");
    await nextTick();
    const material = {
      id: "material",
      kind: "text" as const,
      title: "材料",
      text: "正文",
    };
    manager.addVirtualAttachment(material);
    const submitted = manager.getDraftSnapshot("text-send");
    draftDisk.fail = true;
    await expect(manager.flushDrafts()).rejects.toThrow("disk full");
    expect(manager.virtualAttachments.value).toEqual([material]);
    manager.setContent("下一条问题");
    manager.clearSubmittedDraft("text-send", submitted);
    expect(manager.inputText.value).toBe("下一条问题");
    expect(manager.virtualAttachments.value).toEqual([material]);
    draftDisk.fail = false;
    await manager.flushDrafts();
    manager.clearSubmittedDraft(
      "text-send",
      manager.getDraftSnapshot("text-send")
    );
    expect(manager.virtualAttachments.value).toEqual([]);
    expect(manager.inputText.value).toBe("");
  });
});

it("keeps temporary thinking through cut/paste and resets it on model changes", async () => {
  const manager = useChatInputManager();
  manager.setActiveSessionId("thinking-a");
  manager.setContent("draft");
  manager.setTemporaryModel({ profileId: "profile", modelId: "alias" });
  manager.setTemporaryThinking({
    thinkingEnabled: true,
    thinkingBudget: 8192,
    maxTokens: 12288,
  });
  await nextTick();
  manager.cutDraft();
  manager.setActiveSessionId("thinking-b");
  manager.pasteDraft();
  expect(manager.temporaryThinking.value).toEqual({
    thinkingEnabled: true,
    thinkingBudget: 8192,
    maxTokens: 12288,
  });
  manager.setTemporaryModel({ profileId: "profile", modelId: "alias" });
  expect(manager.temporaryThinking.value?.thinkingBudget).toBe(8192);
  manager.setTemporaryModel({ profileId: "profile", modelId: "other" });
  expect(manager.temporaryThinking.value).toBeNull();
  manager.setTemporaryThinking({ thinkingEnabled: null });
  manager.clearTemporaryModel();
  expect(manager.temporaryThinking.value).toBeNull();
});
it("applies a remote thinking-only change to active and inactive drafts", async () => {
  const manager = useChatInputManager();
  manager.setActiveSessionId("remote-thinking");
  manager.setTemporaryModel({ profileId: "profile", modelId: "alias" });
  await nextTick();
  const state = {
    ...manager.getDraftSnapshot("remote-thinking"),
    sessionId: "remote-thinking",
    temporaryThinking: { reasoningEffort: "low" },
    timestamp: Date.now() + 1000,
  };
  // Use the registered public state key to exercise the real receiver.
  const { CHAT_STATE_KEYS } = await import("../../../types/sync");
  const deliver = (data: any, version: number) =>
    syncListeners.get("state-sync")!({
      stateType: CHAT_STATE_KEYS.INPUT_STATE,
      version,
      isFull: true,
      data,
    });
  deliver(state, Date.now() + 10000);
  await nextTick();
  expect(manager.temporaryThinking.value).toEqual({ reasoningEffort: "low" });
  manager.setActiveSessionId("elsewhere");
  deliver(
    { ...state, temporaryThinking: { reasoningEffort: "" } },
    Date.now() + 20000
  );
  await nextTick();
  expect(manager.temporaryThinking.value).toBeNull();
  manager.setActiveSessionId("remote-thinking");
  expect(manager.temporaryThinking.value).toEqual({ reasoningEffort: "" });
});
