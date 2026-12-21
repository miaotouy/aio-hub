// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ChatSettingsRepository } from "./settings-repository";
import { ChatContextConfiguration } from "./context-configuration";
import { BackgroundRuntimeServices } from "../../background-runtime/services";
import { BACKGROUND_RUNTIME_PROTOCOL_VERSION } from "../../background-runtime/protocol";
let root: string;
const stores: ChatSettingsRepository[] = [];
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-chat-settings-"));
});
afterEach(async () => {
  await Promise.all(stores.splice(0).map((store) => store.shutdown()));
  await fs.rm(root, { recursive: true, force: true });
  vi.restoreAllMocks();
});
function store(changed?: () => void) {
  const result = new ChatSettingsRepository(root, changed);
  stores.push(result);
  return result;
}
it("preserves saved execution settings, layouts, plugin data and unknown legacy records", async () => {
  const original = Buffer.from(
    "\ufeff" +
      JSON.stringify({
        version: "1.1.0",
        requestSettings: { timeout: 90000 },
        continuation: { mode: "prompt" },
        plugins: { demo: { prefix: "saved" } },
        uiPreferences: {
          bubbleLayout: { mode: "compact", assistantAlign: "right" },
          inputToolbar: {
            version: 1,
            pinnedActionIds: [],
            statusIds: [],
            groupQuickActionsBySet: true,
          },
        },
        future: { keep: true },
        knowledgeBase: { embeddingCacheMaxItems: 123 },
      })
  );
  await fs.mkdir(path.join(root, "llm-chat"));
  await fs.writeFile(path.join(root, "llm-chat/chat-settings.json"), original);
  const changed = vi.fn(),
    repository = store(changed);
  const before = await repository.read();
  expect(before.settings).toMatchObject({
    requestSettings: { timeout: 90000 },
    continuation: { mode: "prompt" },
    plugins: { demo: { prefix: "saved" } },
    uiPreferences: {
      bubbleLayout: { mode: "card", continuous: true, assistantAlign: "right" },
      inputToolbar: {
        pinnedActionIds: ["search", "agent-parameters"],
        statusIds: ["thinking-control"],
      },
    },
  });
  expect(before.legacy).toBeUndefined();
  const command = {
    operationId: "save",
    expectedRevision: before.revision,
    settings: before.settings,
  };
  command.settings.worldbookIds = ["book"];
  command.settings.uiPreferences.inputToolbar.statusIds = [];
  const receipt = await repository.save(command);
  const reopened = await store().read();
  expect(reopened.revision).toBe(receipt.revision);
  expect(reopened.legacy).toBeUndefined();
  expect(reopened.settings.uiPreferences.inputToolbar.statusIds).toEqual([]);
  expect(await new ChatContextConfiguration(root).loadSettings()).toEqual(
    (await repository.read()).settings
  );
  const saved = JSON.parse(
    await fs.readFile(path.join(root, "llm-chat/chat-settings.json"), "utf8")
  );
  expect(saved).toMatchObject({
    future: { keep: true },
    knowledgeBase: { embeddingCacheMaxItems: 123 },
  });
  expect(await repository.save(command)).toEqual(receipt);
  expect(changed).toHaveBeenCalledTimes(1);
});
it("serializes independent editors, rejects the stale version and replays the original receipt after newer edits", async () => {
  const first = store(),
    second = store();
  const baseline = await first.read();
  const a = {
    operationId: "first",
    expectedRevision: baseline.revision,
    settings: structuredClone(baseline.settings),
  };
  const b = {
    operationId: "second",
    expectedRevision: baseline.revision,
    settings: structuredClone(baseline.settings),
  };
  a.settings.uiPreferences.fontSize = 18;
  b.settings.requestSettings.timeout = 120000;
  const values = await Promise.allSettled([first.save(a), second.save(b)]);
  expect(values.map((value) => value.status)).toEqual([
    "fulfilled",
    "rejected",
  ]);
  expect(values[1]).toMatchObject({
    reason: { code: "CHAT_SETTINGS_CONFLICT" },
  });
  const latest = await second.read();
  const next = await second.save({
    ...b,
    expectedRevision: latest.revision,
    settings: {
      ...latest.settings,
      requestSettings: b.settings.requestSettings,
    },
  });
  expect(await first.save(a)).toEqual(
    (values[0] as PromiseFulfilledResult<{ revision: string }>).value
  );
  expect((await first.read()).revision).toBe(next.revision);
  await expect(
    first.save({ ...a, settings: baseline.settings })
  ).rejects.toMatchObject({ code: "CHAT_SETTINGS_OPERATION_CONFLICT" });
});
it.each([
  [true, { tool: "collapsed" }],
  [false, { tool: "expanded" }],
  [undefined, undefined],
])(
  "migrates the persisted tool preference %s and keeps it cleared after saving",
  async (legacy, expected) => {
    const directory = path.join(root, "llm-chat");
    const file = path.join(directory, "chat-settings.json");
    await fs.mkdir(directory);
    await fs.writeFile(
      file,
      JSON.stringify({ uiPreferences: { defaultToolCallCollapsed: legacy } })
    );
    const repository = store();
    const before = await repository.read();
    expect(before.settings.uiPreferences.toolDisplay).toEqual(expected);
    expect(
      before.settings.uiPreferences.defaultToolCallCollapsed
    ).toBeUndefined();

    // Save a full settings draft after choosing to follow defaults for call details.
    before.settings.uiPreferences.toolDisplay = {
      record: "writing",
      failure: "summary",
      tools: { sample: { methods: { write: "expanded" } } },
    };
    const receipt = await repository.save({
      operationId: "follow-tool-default",
      expectedRevision: before.revision,
      settings: before.settings,
    });
    const reopened = await store().read();
    expect(reopened.revision).toBe(receipt.revision);
    expect(reopened.settings.uiPreferences.toolDisplay).toEqual({
      record: "writing",
      failure: "summary",
      tools: { sample: { methods: { write: "expanded" } } },
    });
    const saved = JSON.parse(await fs.readFile(file, "utf8"));
    expect(saved.uiPreferences.defaultToolCallCollapsed).toBeUndefined();
  }
);
it("keeps the same normalized revision when saving the same business content", async () => {
  const repository = store();
  const baseline = await repository.read();
  const first = await repository.save({
    operationId: "same-1",
    expectedRevision: baseline.revision,
    settings: baseline.settings,
  });
  const second = await repository.save({
    operationId: "same-2",
    expectedRevision: first.revision,
    settings: baseline.settings,
  });
  expect(second.revision).toBe(first.revision);
  expect(
    await repository.save({
      operationId: "stale",
      expectedRevision: first.revision,
      settings: baseline.settings,
    })
  ).toEqual({ revision: first.revision });
});
it("retains the prior configuration after a failed atomic publish and retries the same operation", async () => {
  const repository = store();
  const baseline = await repository.read();
  const rename = vi
    .spyOn(fs, "rename")
    .mockRejectedValueOnce(new Error("disk unavailable"));
  const command = {
    operationId: "retry",
    expectedRevision: baseline.revision,
    settings: baseline.settings,
  };
  command.settings.requestSettings.timeout = 120000;
  await expect(repository.save(command)).rejects.toThrow("disk unavailable");
  expect((await repository.read()).revision).toBe(baseline.revision);
  rename.mockRestore();
  const receipt = await repository.save(command);
  expect((await repository.read()).revision).toBe(receipt.revision);
});
it("leaves corrupt settings untouched and refuses invalid command fields", async () => {
  const repository = store();
  const baseline = await repository.read();
  await expect(
    repository.save({
      operationId: "invalid",
      expectedRevision: baseline.revision,
      settings: { ...baseline.settings, uiPreferences: "invalid" },
    })
  ).rejects.toMatchObject({ code: "CHAT_SETTINGS_INVALID" });
  await fs.mkdir(path.join(root, "llm-chat"), { recursive: true });
  const file = path.join(root, "llm-chat/chat-settings.json");
  await fs.writeFile(file, "broken");
  await expect(repository.read()).rejects.toMatchObject({
    code: "CHAT_SETTINGS_INVALID",
  });
  expect(await fs.readFile(file, "utf8")).toBe("broken");
});
it("routes public settings RPC through the same saved owner and broadcasts only accepted changes", async () => {
  const changed = vi.fn();
  const owner = new BackgroundRuntimeServices(
    root,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    changed
  );
  const call = (method: string, payload: unknown) =>
    owner.dispatch(
      {
        protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
        id: crypto.randomUUID(),
        method,
        payload,
      },
      {}
    );
  try {
    await owner.backend!.initialize();
    await owner.backend!.startup.start();
    const read = await call("chat.readSettings", null);
    expect(read.ok).toBe(true);
    const snapshot = read.result as Awaited<
      ReturnType<ChatSettingsRepository["read"]>
    >;
    snapshot.settings.continuation.mode = "prompt";
    const command = {
      operationId: "rpc",
      expectedRevision: snapshot.revision,
      settings: snapshot.settings,
    };
    expect((await call("chat.saveSettings", command)).ok).toBe(true);
    expect((await call("chat.saveSettings", command)).ok).toBe(true);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(
      (await new ChatContextConfiguration(root).loadSettings()).continuation
        .mode
    ).toBe("prompt");
    expect((await call("chat.readSettings", {})).error?.code).toBe(
      "CHAT_SETTINGS_INVALID"
    );
  } finally {
    await owner.shutdown();
  }
});
