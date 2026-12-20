// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { flushPromises, mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LlmOperation } from "@aiohub/llm-core";
import type { LlmProfile } from "@/types/llm-profiles";
import VirtualChannelEditor from "../VirtualChannelEditor.vue";

const desktop = vi.hoisted(() => ({
  sendProbeRequest: vi.fn(),
  sendProbeEmbedding: vi.fn(),
}));
vi.mock("@/services/desktop-channel-client", () => ({
  createDesktopChannelClient: () => desktop,
}));
vi.mock("@/platform/core/capabilities", () => ({
  getHostCapability: () => ({ available: true }),
}));

function fixture(operation: LlmOperation = "chat") {
  const profiles: LlmProfile[] = ["first", "second"].map((id) => ({
    id,
    name: id,
    enabled: true,
    type: operation === "decision" ? "typesafe" : "openai",
    apiKeys: [],
    baseUrl: `https://${id}.example.com`,
    models: [
      {
        id: "shared-id",
        name: "Alias",
        capabilities: {
          asr: true,
          decision: true,
          embedding: true,
          rerank: true,
        },
      },
    ],
  }));
  const members = profiles.map((p) => p.id);
  const targets = members.map((profileId) => ({
    profileId,
    modelId: "shared-id",
  }));
  const profile: LlmProfile = {
    id: "combo",
    name: "work",
    type: "virtual",
    enabled: true,
    apiKeys: [],
    baseUrl: "",
    virtualChannel: {
      mode: "failover",
      members,
      maxAttempts: 1,
      totalTimeoutMs: 30000,
    },
    models: [
      {
        id: "logical",
        name: "Work",
        virtualBindings: {
          [operation]:
            operation === "embedding" ? targets.slice(0, 1) : targets,
        },
      },
    ],
  };
  return { profile, profiles };
}
function editor(props = fixture()) {
  const wrapper = mount(VirtualChannelEditor, {
    props,
    global: {
      stubs: {
        ElInputNumber: true,
        ElInput: true,
        ElFormItem: true,
        ElSelect: true,
        ElOption: true,
        ElOptionGroup: true,
        ElPopconfirm: true,
        ElButton: { template: "<button><slot /></button>" },
      },
    },
  });
  const rows = () => wrapper.findAll(".candidate-row");
  const button = (index: number, action: string) =>
    rows()
      [index].findAll("button")
      .find((item) => item.text() === action);
  async function click(index: number, action = "探测成员") {
    await button(index, action)!.trigger("click");
    await vi.dynamicImportSettled();
    await flushPromises();
  }
  return { wrapper, rows, button, click };
}

beforeEach(() => {
  desktop.sendProbeRequest
    .mockReset()
    .mockResolvedValue({ content: "SAMPLE-42" });
  desktop.sendProbeEmbedding.mockReset().mockResolvedValue({
    data: [{ embedding: [1] }],
    usage: { promptTokens: 1, totalTokens: 1 },
  });
});

describe("组合渠道手动探测", () => {
  it("按物理渠道区分同名型号，重排跟随目标，工具自检只请求该成员", async () => {
    const { wrapper, click, rows } = editor();
    expect(desktop.sendProbeRequest).not.toHaveBeenCalled();
    await click(1);
    expect(desktop.sendProbeRequest).toHaveBeenCalledWith(
      expect.objectContaining({ id: "second" }),
      expect.objectContaining({
        modelId: "shared-id",
        messages: expect.any(Array),
      })
    );
    expect(rows()[1].text()).toContain("SAMPLE-42");
    await click(1, "上移");
    await wrapper.setProps({
      profile: wrapper.emitted<[LlmProfile]>("update:profile")![0][0],
    });
    expect(rows()[0].text()).toContain("SAMPLE-42");
    expect(rows()[1].text()).not.toContain("SAMPLE-42");
    await click(0, "工具自检");
    expect(desktop.sendProbeRequest).toHaveBeenCalledTimes(2);
    expect(desktop.sendProbeRequest).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: "second" }),
      expect.objectContaining({
        modelId: "shared-id",
        tools: expect.any(Array),
      })
    );
    expect(rows()[0].text()).toContain("SAMPLE-42");
  });

  it.each(["embedding", "rerank", "decision", "transcription"] as const)(
    "多能力成员严格按 %s 构造请求",
    async (operation) => {
      const { click, button } = editor(fixture(operation));
      expect(button(0, "工具自检")).toBeUndefined();
      await click(0);
      if (operation === "embedding") {
        expect(desktop.sendProbeEmbedding).toHaveBeenCalledWith(
          expect.objectContaining({ id: "first" }),
          expect.objectContaining({
            modelId: "shared-id",
            input: expect.any(String),
          })
        );
        return;
      }
      const intent = {
        rerank: { rerankDocuments: expect.any(Array) },
        decision: { decisionInput: expect.any(Object) },
        transcription: {
          transcriptionInput: {
            audio: expect.objectContaining({
              kind: "base64",
              data: expect.stringMatching(/^data:audio\/mpeg;base64,.+/),
            }),
          },
        },
      }[operation];
      expect(desktop.sendProbeRequest).toHaveBeenCalledWith(
        expect.objectContaining({ id: "first" }),
        expect.objectContaining({ modelId: "shared-id", ...intent })
      );
    }
  );

  it("停用主用时仍可单独查备用；请求失败后停在所选目标", async () => {
    const props = fixture();
    props.profiles[0].enabled = false;
    const { button, click, wrapper } = editor(props);
    expect(button(0, "探测成员")).toBeUndefined();
    desktop.sendProbeRequest.mockRejectedValueOnce(
      Object.assign(new Error("unavailable"), { status: 503 })
    );
    await click(1);
    expect(desktop.sendProbeRequest).toHaveBeenCalledTimes(1);
    expect(desktop.sendProbeRequest.mock.calls[0][0].id).toBe("second");
    expect(wrapper.emitted("update:profile")).toBeUndefined();
  });

  it("取消后重测与切换组合均隔离迟到的结果", async () => {
    let finish!: (value: { content: string }) => void;
    desktop.sendProbeRequest.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    const { wrapper, click, rows } = editor();
    await click(0);
    await click(0, "取消");
    expect(desktop.sendProbeRequest.mock.calls[0][1].signal.aborted).toBe(true);
    await click(0);
    finish({ content: "late" });
    await flushPromises();
    expect(rows()[0].text()).toContain("SAMPLE-42");
    await wrapper.setProps({ profile: { ...fixture().profile, id: "other" } });
    expect(rows()[0].text()).not.toContain("SAMPLE-42");
  });
});
