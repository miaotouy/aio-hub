// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import type { RecallWorkspaceSnapshot } from "@/shared/runtime/recall-workspace";
import { createRecallWorkspaceDraft } from "../composables/workspaceDraft";
import { DEFAULT_WORKSPACE_CONFIG } from "../../../shared/recall/defaults";
it("keeps a failed editor's content and displayed version across remote updates and retries", async () => {
  const save = vi
    .fn()
    .mockRejectedValue(new Error("settings changed elsewhere"));
  const editor = createRecallWorkspaceDraft(save);
  editor.observe({ revision: "displayed", config: DEFAULT_WORKSPACE_CONFIG });
  const config = {
    ...DEFAULT_WORKSPACE_CONFIG,
    defaultEmbeddingModel: "my-edit",
  };
  editor.update(config);
  editor.observe({
    revision: "remote",
    config: { ...DEFAULT_WORKSPACE_CONFIG, defaultEmbeddingModel: "remote" },
  });
  expect(await editor.save()).toBe(false);
  editor.observe({ revision: "newer", config: DEFAULT_WORKSPACE_CONFIG });
  expect(editor.config.value.defaultEmbeddingModel).toBe("my-edit");
  expect(editor.revision.value).toBe("displayed");
  expect(editor.error.value).toBe("settings changed elsewhere");
  await editor.save();
  expect(save.mock.calls).toEqual([
    [config, "displayed"],
    [config, "displayed"],
  ]);
  editor.reset({ revision: "remote", config: DEFAULT_WORKSPACE_CONFIG });
  expect(editor.dirty.value).toBe(false);
  expect(editor.error.value).toBe("");
});
it("adopts the accepted snapshot while isolating updates during an in-flight save", async () => {
  let finish!: (value: RecallWorkspaceSnapshot) => void;
  const save = vi.fn(
    () =>
      new Promise<RecallWorkspaceSnapshot>((resolve) => {
        finish = resolve;
      })
  );
  const editor = createRecallWorkspaceDraft(save);
  editor.observe({ revision: "displayed", config: DEFAULT_WORKSPACE_CONFIG });
  editor.update({
    ...DEFAULT_WORKSPACE_CONFIG,
    defaultEmbeddingModel: "saved-model",
  });
  const pending = editor.save();
  editor.observe({
    revision: "old-notification",
    config: DEFAULT_WORKSPACE_CONFIG,
  });
  expect(await editor.save()).toBe(false);
  finish({
    revision: "accepted",
    config: {
      ...DEFAULT_WORKSPACE_CONFIG,
      defaultEmbeddingModel: "saved-model",
    },
  });
  await pending;
  expect(editor.revision.value).toBe("accepted");
  expect(editor.config.value.defaultEmbeddingModel).toBe("saved-model");
  expect(editor.dirty.value).toBe(false);
});

it("retains keystrokes entered during a save and bases the next save on its exact accepted revision", async () => {
  let finish!: (
    value: RecallWorkspaceSnapshot & { acceptedRevision?: string }
  ) => void;
  const save = vi.fn(
    () =>
      new Promise<RecallWorkspaceSnapshot & { acceptedRevision?: string }>(
        (resolve) => {
          finish = resolve;
        }
      )
  );
  const editor = createRecallWorkspaceDraft(save);
  editor.observe({ revision: "first", config: DEFAULT_WORKSPACE_CONFIG });
  editor.update({
    ...DEFAULT_WORKSPACE_CONFIG,
    tagGeneration: {
      ...DEFAULT_WORKSPACE_CONFIG.tagGeneration,
      prompt: "first edit",
    },
  });
  const saving = editor.save();
  editor.update({
    ...editor.config.value,
    tagGeneration: {
      ...editor.config.value.tagGeneration,
      prompt: "continued typing",
    },
  });
  finish({
    revision: "accepted",
    acceptedRevision: "accepted",
    config: { ...DEFAULT_WORKSPACE_CONFIG },
  });
  await saving;
  expect(editor.config.value.tagGeneration.prompt).toBe("continued typing");
  expect(editor.revision.value).toBe("accepted");
  expect(editor.dirty.value).toBe(true);
  const second = editor.save();
  expect(save.mock.calls[1]).toEqual([{ ...editor.config.value }, "accepted"]);
  editor.update({
    ...editor.config.value,
    defaultEmbeddingModel: "another-local-edit",
  });
  finish({
    revision: "remote",
    acceptedRevision: "second-save",
    config: DEFAULT_WORKSPACE_CONFIG,
  });
  await second;
  expect(editor.config.value.defaultEmbeddingModel).toBe("another-local-edit");
  expect(editor.revision.value).toBe("accepted");
  expect(editor.error.value).toContain("其他窗口");
});
