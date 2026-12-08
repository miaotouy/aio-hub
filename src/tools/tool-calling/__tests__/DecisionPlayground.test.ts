// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { flushPromises, mount } from "@vue/test-utils";
import { computed } from "vue";
import {
  ElButton,
  ElCheckbox,
  ElForm,
  ElFormItem,
  ElInput,
  ElInputNumber,
  ElOption,
  ElSelect,
} from "element-plus";
import { beforeEach, describe, expect, it, vi } from "vitest";
import DecisionPlayground from "../components/DecisionPlayground.vue";
import {
  DEFAULT_DECISION_ARBITRATION_CONFIG,
  DEFAULT_DECISION_CHANNEL_SETTINGS,
} from "@/services/decision-arbiter/types";
const transport = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("@/llm-apis/system-one-core", () => ({
  callDecisionApi: transport.call,
}));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ handle: vi.fn() }),
}));
vi.mock("@/composables/useSelectableLlmModels", () => ({
  useSelectableLlmModels: (options: { modelValue: { value: string } }) => ({
    selectedModelIsSelectable: computed(() => !!options.modelValue.value),
    selectedModelInfo: computed(() => ({
      value: options.modelValue.value,
      profile: { id: "test", name: "Test" },
      model: {
        id: options.modelValue.value.split(":").slice(1).join(":"),
        name: options.modelValue.value,
      },
    })),
  }),
}));
function setup() {
  return mount(DecisionPlayground, {
    props: {
      config: {
        ...DEFAULT_DECISION_ARBITRATION_CONFIG,
        enabled: true,
        autoRiskThreshold: 0.15,
      },
      channel: {
        ...DEFAULT_DECISION_CHANNEL_SETTINGS,
        profileId: "test",
        model: "first",
      },
    },
    global: {
      components: {
        ElButton,
        ElCheckbox,
        ElForm,
        ElFormItem,
        ElInput,
        ElInputNumber,
        ElOption,
        ElSelect,
      },
    },
  });
}
beforeEach(() => {
  vi.clearAllMocks();
  transport.call.mockResolvedValue({
    model: "test-model",
    answers: {
      ...Object.fromEntries(
        Object.entries({
          evidence: "sufficient",
          taskRelation: "direct",
          scope: "within_scope",
        }).map(([key, choice]) => [
          key,
          { type: "choice", choice, confidence: 0.95, probabilities: {} },
        ])
      ),
      risk: { type: "noul", noul: 0.2 },
      intent: { type: "noul", noul: 0.9 },
      verdict: {
        type: "choice",
        choice: "approve",
        confidence: 0.9,
        probabilities: { approve: 0.9, deny: 0.02, escalate: 0.08 },
      },
    },
    usage: { inputTokens: 10, outputTokens: 0 },
  });
});
describe("DecisionPlayground", () => {
  it("samples edited text, retains model comparisons and previews threshold changes without new calls", async () => {
    const wrapper = setup();
    await wrapper
      .get('textarea[aria-label="测试命令文本"]')
      .setValue("git diff --stat");
    wrapper.findComponent(ElInputNumber).vm.$emit("update:modelValue", 2);
    await wrapper.get('[data-testid="decision-test-run"]').trigger("click");
    await flushPromises();
    expect(transport.call).toHaveBeenCalledTimes(2);
    expect(transport.call.mock.calls[0][1].state.args.script).toBe(
      "git diff --stat"
    );
    expect(wrapper.findAll("tbody tr")).toHaveLength(2);
    expect(wrapper.findAll(".escalate")).toHaveLength(2);
    await wrapper.setProps({
      config: {
        ...DEFAULT_DECISION_ARBITRATION_CONFIG,
        enabled: true,
        autoRiskThreshold: 0.3,
      },
    });
    expect(wrapper.findAll(".approve")).toHaveLength(2);
    expect(transport.call).toHaveBeenCalledTimes(2);
    await wrapper.setProps({
      channel: {
        ...DEFAULT_DECISION_CHANNEL_SETTINGS,
        profileId: "test",
        model: "second",
      },
    });
    await wrapper.get('[data-testid="decision-test-run"]').trigger("click");
    await flushPromises();
    expect(transport.call.mock.calls[2][1].model).toBe("second");
    expect(wrapper.findAll("tbody tr")).toHaveLength(4);
    expect(wrapper.findAll(".summary")).toHaveLength(2);
    wrapper.unmount();
  });
  it("cancels an active batch and discards a late response", async () => {
    let resolve!: (value: unknown) => void;
    transport.call.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        })
    );
    const wrapper = setup();
    wrapper.findComponent(ElInputNumber).vm.$emit("update:modelValue", 3);
    await wrapper.get('[data-testid="decision-test-run"]').trigger("click");
    const signal = transport.call.mock.calls[0][1].signal;
    await wrapper
      .findAllComponents(ElButton)
      .find((button) => button.text() === "停止")!
      .trigger("click");
    expect(signal.aborted).toBe(true);
    resolve({});
    await flushPromises();
    expect(transport.call).toHaveBeenCalledTimes(1);
    expect(wrapper.findAll("tbody tr details")).toHaveLength(0);
    wrapper.unmount();
  });
});
