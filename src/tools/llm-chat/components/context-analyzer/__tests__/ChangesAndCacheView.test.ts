import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { ElRadioButton, ElRadioGroup } from "element-plus";
import type { WireJsonValue } from "@aiohub/llm-core";
import ChangesAndCacheView from "../ChangesAndCacheView.vue";
import { snapshotAttemptSummary } from "@/shared/chat/contextTrajectory";
import { projectSnapshot } from "../../../../../backend/chat/execution/request-snapshot-projection";
import type { ChatRequestAttemptSnapshot } from "../../../../../shared/chat/types/requestSnapshot";
import type { ChatSessionDetail } from "../../../../../shared/chat/session";

const { list, detail } = vi.hoisted(() => ({ list: vi.fn(), detail: vi.fn() }));
vi.mock("../../../services/requestSnapshots", async () => {
  const { ref } = await import("vue");
  return {
    requestSnapshots: { history: list, detail },
    snapshotStorageError: ref(""),
    snapshotRevision: ref(0),
  };
});
vi.mock("@/utils/logger", () => ({
  createModuleLogger: () => ({ debug: vi.fn() }),
}));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ handle: vi.fn() }),
}));
vi.mock("@/utils/customMessage", () => ({
  customMessage: { success: vi.fn() },
}));

// Verify rendered cache states and selected text, independent of the storage backend.
const slot = { template: "<div><slot /></div>" };
const card = {
  template:
    "<section><header><slot name='header' /></header><slot /></section>",
};
const mounted: ReturnType<typeof mount>[] = [];
const sessionDetail = {
  id: "session",
  nodes: {
    "before-assistant": { id: "before-assistant", parentId: null },
    "current-user": { id: "current-user", parentId: "before-assistant" },
  },
} as unknown as ChatSessionDetail;

async function snapshot(
  id: string,
  body: WireJsonValue
): Promise<ChatRequestAttemptSnapshot> {
  return {
    attemptId: id,
    requestId: id,
    attemptIndex: 1,
    sessionId: "session",
    assistantNodeIds: [`${id}-assistant`],
    triggerNodeId: id === "after" ? "current-user" : undefined,
    startedAt: id === "after" ? 2 : 1,
    status: "completed",
    route: {
      logicalProfileId: "p",
      logicalModelId: "m",
      actualProfileId: "p",
      actualModelId: "m",
      providerType: "anthropic",
    },
    sources: [],
    providerUsageStatus: "missing",
    ...(await projectSnapshot({
      method: "POST",
      url: "https://example.test",
      headers: {},
      body: { kind: "json", value: body },
      streaming: false,
    })),
  };
}

async function render(before: WireJsonValue, after: WireJsonValue) {
  return renderSnapshots([
    await snapshot("before", before),
    await snapshot("after", after),
  ]);
}

async function renderSnapshots(records: ChatRequestAttemptSnapshot[]) {
  list.mockResolvedValue({
    attempts: records.map(snapshotAttemptSummary),
    entries: [],
    detailBytes: 0,
  });
  detail.mockImplementation(
    async (_id, attemptId) =>
      records.find((record) => record.attemptId === attemptId) ?? null
  );
  const wrapper = mount(ChangesAndCacheView, {
    props: { sessionDetail, nodeId: "after-assistant", isActive: true },
    global: {
      components: { ElRadioButton, ElRadioGroup },
      stubs: {
        InfoCard: card,
        ElSelect: {
          props: ["modelValue"],
          emits: ["update:modelValue"],
          template: `<select :value="modelValue" @change="$emit('update:modelValue', $event.target.value)"><slot /></select>`,
        },
        ElOption: { template: "<option />" },
        ElPopover: true,
        ElButton: slot,
        ElIcon: slot,
        ElTag: slot,
        ElAlert: true,
      },
    },
  });
  mounted.push(wrapper);
  await flushPromises();
  return wrapper;
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => mounted.splice(0).forEach((wrapper) => wrapper.unmount()));

const messages = [{ role: "user", content: "existing message" }];
const delta = { role: "assistant", content: "added answer" };
const region = '[role="region"][aria-label="请求文本差异"]';

describe("request changes presentation", () => {
  it("reads only the selected pair and ignores a late response for a replaced baseline", async () => {
    const first = await snapshot("before", { messages });
    const alternate = await snapshot("alternate", {
      messages: [{ role: "user", content: "late baseline" }],
    });
    const current = await snapshot("after", {
      messages: [{ role: "user", content: "current" }],
    });
    const wrapper = await renderSnapshots([first, alternate, current]);
    expect(detail.mock.calls.map(([, id]) => id).sort()).toEqual([
      "after",
      "before",
    ]);
    let finish!: (value: ChatRequestAttemptSnapshot) => void;
    detail.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    const baseline = wrapper.get("select");
    await baseline.setValue("alternate");
    expect(detail).toHaveBeenLastCalledWith("session", "alternate");
    await baseline.setValue("before");
    await flushPromises();
    finish(alternate);
    await flushPromises();
    expect(wrapper.get(region).text()).toContain("existing message");
    expect(detail.mock.calls.filter(([, id]) => id === "after")).toHaveLength(
      1
    );
  });

  it("locates a removed reasoning item inside the stable prefix without moving the actual change", async () => {
    const input: WireJsonValue[] = [
      { role: "user", content: "hello" },
      { type: "reasoning", id: "rs_old" },
    ];
    const first = await snapshot("before", { input });
    const current = await snapshot("after", {
      input: [...input, { role: "user", content: "question" }],
    });
    current.reasoningRemovals = { prefix_mismatch: 1 };
    current.reasoningRemovalItems = [
      {
        idHash: current.messages[1].reasoningIdHash!,
        reason: "prefix_mismatch",
      },
    ];
    const wrapper = await renderSnapshots([first, current]);
    const scroll = vi.fn();
    const blocks = wrapper.findAll(".prefix-block");
    Object.defineProperty(blocks[1].element, "scrollIntoView", {
      value: scroll,
    });
    expect(blocks[2].attributes("aria-pressed")).toBe("true");
    await wrapper.get(".removal-link").trigger("click");
    await flushPromises();
    expect(blocks[1].attributes("aria-pressed")).toBe("true");
    expect(scroll).toHaveBeenCalled();
    expect(blocks[2].classes()).toContain("status-breakpoint");
  });

  it("drops the previous session's request choices if loading another session fails", async () => {
    const wrapper = await render(
      { messages },
      { messages: [...messages, delta] }
    );
    expect(wrapper.get(region).text()).toContain(delta.content);
    expect(wrapper.find('option[value="after"]').exists()).toBe(true);
    await wrapper.setProps({ isActive: false });
    await wrapper.setProps({
      sessionDetail: { ...sessionDetail, id: "other" },
    });
    list.mockRejectedValueOnce(new Error("read failed"));
    await wrapper.setProps({ isActive: true });
    await flushPromises();
    expect(wrapper.find('option[value="after"]').exists()).toBe(false);
    expect(wrapper.find(region).exists()).toBe(false);
  });

  it.each(["replace", "remove"])(
    "marks downstream messages as affected after a top-level system %s",
    async (change) => {
      const wrapper = await render(
        { system: "old instructions", messages },
        {
          ...(change === "replace" ? { system: "new instructions" } : {}),
          messages,
        }
      );
      expect(
        wrapper
          .get('button[aria-label="顶层指令 · SYS · 变化断裂点"]')
          .attributes("aria-pressed")
      ).toBe("true");
      expect(
        wrapper
          .get('button[aria-label="#1 · USER · 受牵连"]')
          .attributes("aria-pressed")
      ).toBe("false");
      expect(wrapper.get(region).text()).toContain("old instructions");
    }
  );

  it.each(["append-message", "remove-message", "append-part", "remove-part"])(
    "renders a one-sided %s with saved text",
    async (change) => {
      const short = change.endsWith("part")
        ? {
            messages: [
              {
                role: "user",
                content: [{ type: "text", text: "existing message" }],
              },
            ],
          }
        : { messages };
      const long = change.endsWith("part")
        ? {
            messages: [
              {
                role: "user",
                content: [
                  { type: "text", text: "existing message" },
                  { type: "text", text: delta.content },
                ],
              },
            ],
          }
        : { messages: [...messages, delta] };
      const removed = change.startsWith("remove");
      const wrapper = await render(
        removed ? long : short,
        removed ? short : long
      );
      expect(wrapper.get(region).text()).toContain(delta.content);
      if (removed && change.endsWith("message")) {
        expect(
          wrapper
            .get('button[aria-label="#2 · AI · 已移除"]')
            .attributes("aria-pressed")
        ).toBe("true");
      }
      await wrapper.get('input[value="split"]').setValue();
      expect(
        wrapper.findAll(`${region} pre`).map((node) => node.text())
      ).toEqual(removed ? [delta.content, ""] : ["", delta.content]);
    }
  );

  it("updates inline and split previews when selecting a different message", async () => {
    const wrapper = await render(
      {
        messages: [
          { role: "user", content: "old first" },
          { role: "assistant", content: "old second" },
        ],
      },
      {
        messages: [
          { role: "user", content: "new first" },
          { role: "assistant", content: "new second" },
        ],
      }
    );
    expect(wrapper.get(region).text()).toContain("old first");
    const second = wrapper.get('button[aria-label="#2 · AI · 受牵连"]');
    await second.trigger("click");
    expect(second.attributes("aria-pressed")).toBe("true");
    expect(wrapper.get(region).text()).toContain("old second");
    expect(wrapper.get(region).text()).toContain("new second");
    await wrapper.get('input[value="split"]').setValue();
    expect(wrapper.findAll(`${region} pre`).map((node) => node.text())).toEqual(
      ["old second", "new second"]
    );
  });
});

describe("limited snapshot details", () => {
  it.each(["before", "after"])(
    "keeps the graph unavailable when %s retains only a summary",
    async (side) => {
      const body = { system: "instructions", messages };
      const records = [
        await snapshot("before", body),
        await snapshot("after", body),
      ];
      const summary = records.find((record) => record.attemptId === side)!;
      summary.captureQuality = "summaryOnly";
      summary.messages = [];
      delete summary.topLevelSystem;

      const wrapper = await renderSnapshots(records);
      expect(wrapper.get(".prefix-card").findAll("button")).toHaveLength(0);
      expect(wrapper.get('.prefix-card [role="status"]').isVisible()).toBe(
        true
      );
      expect(wrapper.find(region).exists()).toBe(false);
    }
  );

  it.each(["truncated", "redacted"])(
    "preserves matching %s previews and mode switching despite different original content",
    async (state) => {
      const prefix = "x ".repeat(32769);
      const before =
        state === "truncated" ? prefix + "before" : "name: old@example.com";
      const after =
        state === "truncated" ? prefix + "after" : "name: new@example.com";
      const records = [
        await snapshot("before", {
          messages: [{ role: "user", content: before }],
        }),
        await snapshot("after", {
          messages: [{ role: "user", content: after }],
        }),
      ];
      const left = records[0].messages[0].parts[0];
      const right = records[1].messages[0].parts[0];
      if (state === "redacted") {
        // Existing snapshots retain the preview saved at request time.
        for (const part of [left, right]) {
          part.textState = "redacted";
          part.textPreview = "name: [邮箱]";
        }
      }
      expect(left.contentHash).not.toBe(right.contentHash);
      expect(left.textState).toBe(state);
      expect(left.textPreview).toBe(right.textPreview);

      const wrapper = await renderSnapshots(records);
      expect(wrapper.get('.diff-card [role="status"]').isVisible()).toBe(true);
      expect(wrapper.get(region).text()).toContain(left.textPreview!.trim());
      await wrapper.get('input[value="split"]').setValue();
      expect(
        wrapper.findAll(`${region} pre`).map((node) => node.text())
      ).toEqual([left.textPreview!.trim(), right.textPreview!.trim()]);
      await wrapper.get('input[value="inline"]').setValue();
      expect(wrapper.get(region).text()).toContain(left.textPreview!.trim());
    }
  );
});
