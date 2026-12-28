import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RecallEntryLookup } from "../../../../backend/recall/api-runtime";
import { createPlaceholderRetrieval } from "../../../../backend/recall/placeholder-runtime";
import { parseRecallPlaceholder } from "../../../../shared/chat/retrieval/recall-placeholder";
import type { RecallRetrievalRequest } from "../../../../shared/recall/types/retrieval";
const mocks = {
  getEntries: vi.fn(),
  loadBaseMeta: vi.fn(),
  searchWithCache: vi.fn(),
};
const allowedId = "53ad5c43-4242-4be9-99fa-4063f9bfdbb3";
const unusedId = "5e1f6c24-7dc6-42bd-bffb-25a81d936132";
const secretId = "d09ff44a-9beb-4157-9e7a-993bf91ce3e8";
const disabledId = "d60ed263-f42e-47b7-9d76-5acec0daa727";

const { resolvePlaceholderRetrieval } = createPlaceholderRetrieval({
  ...mocks,
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
});

function entry(
  id: string,
  recallId: string,
  enabled = true
): RecallEntryLookup {
  return {
    id,
    key: id,
    content: `content-${id}`,
    tags: [],
    assets: [],
    priority: 100,
    enabled,
    createdAt: 1,
    updatedAt: 1,
    recallId,
    recallName: recallId,
  };
}

function request(
  overrides: Partial<RecallRetrievalRequest> = {}
): RecallRetrievalRequest {
  return {
    mode: "static",
    modeParams: [],
    userText: "query",
    aiText: "",
    turnCount: 1,
    recentMessageTexts: [],
    settings: {},
    enabledBindings: [{ recallId: "allowed", recallName: "Allowed" }],
    ...overrides,
  };
}

describe("Recall static placeholder retrieval", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("only searches on a tag match or the configured turn", async () => {
    mocks.searchWithCache.mockResolvedValue({ results: [], vector: null });
    const run = (mode: "gate" | "turn", modeParams: string[], turnCount = 1) =>
      resolvePlaceholderRetrieval(
        request({
          mode,
          modeParams,
          turnCount,
          recentMessageTexts: ["render in 3D"],
        })
      );
    expect((await run("gate", [])).activated).toBe(false);
    expect((await run("gate", ["3D,missing"])).activated).toBe(false);
    expect((await run("turn", ["2"])).activated).toBe(false);
    expect(mocks.searchWithCache).not.toHaveBeenCalled();
    expect((await run("gate", ["3D"])).activated).toBe(true);
    expect((await run("turn", ["2"], 2)).activated).toBe(true);
    expect(mocks.searchWithCache).toHaveBeenCalledTimes(2);
  });

  it("filters explicit entry IDs by enabled bindings and entry state", async () => {
    const stored = [
      entry(allowedId, "allowed"),
      entry(unusedId, "allowed"),
      entry(secretId, "secret"),
      entry(disabledId, "allowed", false),
    ];
    mocks.getEntries.mockImplementation(async (ids: string[]) =>
      stored.filter(({ id }) => ids.includes(id))
    );
    const placeholder = parseRecallPlaceholder(
      `【recall::when=static::entries=all,3,${allowedId},${secretId},${disabledId}】`,
      0
    );

    const response = await resolvePlaceholderRetrieval(
      request({ modeParams: placeholder.entries })
    );

    expect(response.resultCount).toBe(1);
    expect(mocks.getEntries).toHaveBeenCalledWith([
      allowedId,
      secretId,
      disabledId,
    ]);
    expect(response.content).toContain(`content-${allowedId}`);
    expect(response.content).not.toContain(`content-${unusedId}`);
    expect(response.content).not.toContain(`content-${secretId}`);
    expect(response.content).not.toContain(`content-${disabledId}`);
  });

  it("pauses a static lookup when only stale values remain", async () => {
    const response = await resolvePlaceholderRetrieval(
      request({ modeParams: ["all", "rust"] })
    );
    expect(response).toEqual({ activated: false, content: "", resultCount: 0 });
    expect(mocks.getEntries).not.toHaveBeenCalled();
    expect(mocks.loadBaseMeta).not.toHaveBeenCalled();
  });

  it("loads static all only from the selected authorized collection", async () => {
    mocks.loadBaseMeta.mockResolvedValue({
      entries: [
        { id: allowedId, enabled: true },
        { id: disabledId, enabled: false },
      ],
    });
    mocks.getEntries.mockResolvedValue([
      entry(allowedId, "allowed"),
      entry(allowedId, "secret"),
    ]);

    const response = await resolvePlaceholderRetrieval(
      request({ recallId: "allowed", modeParams: ["all"] })
    );

    expect(mocks.loadBaseMeta).toHaveBeenCalledTimes(1);
    expect(mocks.loadBaseMeta).toHaveBeenCalledWith("allowed");
    expect(mocks.getEntries).toHaveBeenCalledWith([allowedId]);
    expect(response.resultCount).toBe(1);
    expect(response.content).toContain(`content-${allowedId}`);
  });

  it("passes the resolved preset to the pipeline-backed search", async () => {
    mocks.searchWithCache.mockResolvedValue({ results: [], vector: null });

    await resolvePlaceholderRetrieval(
      request({
        mode: "always",
        presetId: "algorithmic",
        settings: { defaultPresetId: "comprehensive" },
      })
    );

    expect(mocks.searchWithCache).toHaveBeenCalledWith(
      expect.objectContaining({ presetId: "algorithmic" })
    );
  });
});
