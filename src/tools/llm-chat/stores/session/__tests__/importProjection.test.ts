// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import { ref } from "vue";
import type {
  ChatSessionIndex,
  ChatSessionDetail,
} from "@/shared/chat/session";
import { createSessionImportProjection } from "../importProjection";
const index = (id: string, revision: number) =>
  ({ id, name: id, repositoryRevision: revision }) as ChatSessionIndex;
it("adds unloaded imported sessions and delegates changed loaded content without replacing dirty drafts", async () => {
  const old = index("loaded", 1),
    detail = {
      id: "loaded",
      repositoryRevision: 1,
      nodes: { draft: { content: "unsaved" } },
    } as unknown as ChatSessionDetail;
  const state = {
    sessionIndexMap: ref(new Map([[old.id, old]])),
    sessionDetailMap: ref(new Map([[old.id, detail]])),
  };
  const refresh = vi.fn().mockRejectedValue(Error("draft conflict"));
  const read = createSessionImportProjection(state, {
    list: async () => ({ sessions: [index("loaded", 2), index("new", 1)] }),
    refresh,
  });
  await expect(read()).rejects.toThrow("draft conflict");
  expect(refresh).toHaveBeenCalledExactlyOnceWith("loaded", 2);
  expect(state.sessionIndexMap.value.get("new")).toMatchObject({
    repositoryRevision: 1,
  });
  expect(state.sessionIndexMap.value.get("loaded")!.repositoryRevision).toBe(1);
  expect(state.sessionDetailMap.value.get("loaded")!.nodes.draft.content).toBe(
    "unsaved"
  );
});
it("rereads invalidations arriving during a pending catalog read and releases the coalesced operation after failure", async () => {
  const state = {
    sessionIndexMap: ref(new Map<string, ChatSessionIndex>()),
    sessionDetailMap: ref(new Map<string, ChatSessionDetail>()),
  };
  let release!: (value: { sessions: ChatSessionIndex[] }) => void;
  const list = vi
    .fn()
    .mockImplementationOnce(() => new Promise((r) => (release = r)))
    .mockResolvedValueOnce({ sessions: [index("new", 2)] })
    .mockRejectedValueOnce(Error("offline"))
    .mockResolvedValue({ sessions: [index("new", 3)] });
  const read = createSessionImportProjection(state, { list, refresh: vi.fn() });
  const first = read();
  expect(read()).toBe(first);
  release({ sessions: [index("new", 1)] });
  await first;
  expect(list).toHaveBeenCalledTimes(2);
  expect(state.sessionIndexMap.value.get("new")!.repositoryRevision).toBe(2);
  await expect(read()).rejects.toThrow("offline");
  await read();
  expect(state.sessionIndexMap.value.get("new")!.repositoryRevision).toBe(3);
});
