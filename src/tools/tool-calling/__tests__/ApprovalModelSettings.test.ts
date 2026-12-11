import { flushPromises, mount } from "@vue/test-utils";
import {
  ElButton,
  ElForm,
  ElFormItem,
  ElInput,
  ElInputNumber,
  ElMessageBox,
  ElRadioButton,
  ElRadioGroup,
} from "element-plus";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_DECISION_CHANNEL_SETTINGS,
  type DecisionChannelSettings,
} from "@/services/decision-arbiter/types";
import { LLM_APPROVAL_MODEL_CAPABILITIES } from "@/services/decision-arbiter/llmApproval";
import ApprovalModelSettings from "../components/ApprovalModelSettings.vue";
import { customMessage } from "@/utils/customMessage";
import { getDecisionChannelSettings } from "@/services/decision-arbiter/channelConfig";

const config = vi.hoisted(() => ({
  load: vi.fn(),
  save: vi.fn(),
  events: new Set<() => void>(),
}));

vi.mock("@/services/backend-approval-settings-client", () => ({
  approvalSettingsClient: { read: config.load, save: config.save },
}));
vi.mock("@/platform/native/events", () => ({
  listen: vi.fn(async (_event, callback) => {
    config.events.add(callback);
    return () => config.events.delete(callback);
  }),
}));
vi.mock("@/utils/customMessage", () => ({
  customMessage: { success: vi.fn(), error: vi.fn() },
}));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ error: vi.fn(), handle: vi.fn() }),
}));

const modelSelector = {
  name: "LlmModelSelector",
  props: ["modelValue", "capabilities", "disabled"],
  emits: ["update:modelValue"],
  template: "<div />",
};

function mountSettings() {
  return mount(ApprovalModelSettings, {
    global: {
      components: {
        ElButton,
        ElForm,
        ElFormItem,
        ElInput,
        ElInputNumber,
        ElRadioButton,
        ElRadioGroup,
      },
      stubs: { LlmModelSelector: modelSelector },
    },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  config.events.clear();
  config.load.mockResolvedValue({
    config: { ...DEFAULT_DECISION_CHANNEL_SETTINGS },
    revision: "a".repeat(64),
  });
  config.save.mockResolvedValue({ revision: "b".repeat(64) });
});

describe("ApprovalModelSettings", () => {
  it("loads the shared model settings and preserves every field when saving", async () => {
    const saved: DecisionChannelSettings = {
      engine: "llm",
      profileId: "review-channel",
      model: "review-model",
      timeoutMs: 45_000,
      maxRetries: 2,
      maxConcurrency: 7,
      llmInstructions: "Ask before overwriting files.",
    };
    config.load.mockResolvedValue({ config: saved, revision: "a".repeat(64) });
    const wrapper = mountSettings();
    await flushPromises();

    expect(wrapper.findComponent(modelSelector).props("modelValue")).toBe(
      "review-channel:review-model"
    );
    expect(wrapper.findComponent(ElInputNumber).props("modelValue")).toBe(45);
    const concurrency = wrapper.findAllComponents(ElInputNumber)[1];
    expect(concurrency.props("modelValue")).toBe(7);
    expect(concurrency.get("input").attributes("disabled")).toBeUndefined();
    expect(concurrency.get("input").attributes("aria-disabled")).toBe("false");
    await concurrency.get("input").setValue("12");
    await concurrency.get("input").trigger("change");
    expect(wrapper.find("textarea").element.value).toBe(saved.llmInstructions);
    await wrapper.find("textarea").setValue("Updated review instructions.");
    await wrapper.get('[data-testid="decision-channel-save"]').trigger("click");
    await flushPromises();
    expect(config.save).toHaveBeenCalledExactlyOnceWith({
      operationId: expect.any(String),
      expectedRevision: "a".repeat(64),
      config: {
        ...saved,
        maxConcurrency: 12,
        llmInstructions: "Updated review instructions.",
      },
    });
    wrapper.unmount();
  });

  it("switches model capabilities and saves the selected model, timeout and review rules", async () => {
    config.load.mockResolvedValue({
      config: {
        ...DEFAULT_DECISION_CHANNEL_SETTINGS,
        profileId: "jev-channel",
        model: "jev-model",
        maxConcurrency: 6,
      },
      revision: "a".repeat(64),
    });
    const wrapper = mountSettings();
    await flushPromises();
    const selector = wrapper.findComponent(modelSelector);
    expect(selector.props("capabilities")).toEqual({ decision: true });

    await wrapper
      .get('[data-testid="approval-engine-llm"] input[type="radio"]')
      .setValue(true);
    expect(selector.props("capabilities")).toEqual(
      LLM_APPROVAL_MODEL_CAPABILITIES
    );
    expect(selector.props("modelValue")).toBe("");
    expect(wrapper.findComponent(ElInputNumber).props("modelValue")).toBe(30);
    expect(getDecisionChannelSettings().engine).toBe("jev");
    const engineChanges = wrapper.emitted("engine-change") ?? [];
    expect(engineChanges[engineChanges.length - 1]).toEqual(["llm"]);

    selector.vm.$emit("update:modelValue", "text-channel:review-model:latest");
    wrapper.findComponent(ElInputNumber).vm.$emit("update:modelValue", 47);
    await wrapper
      .get("textarea")
      .setValue("Only read files inside the workspace.");
    expect(await wrapper.vm.flushSettings()).toBe(true);
    await flushPromises();
    expect(getDecisionChannelSettings()).toMatchObject({
      engine: "llm",
      model: "review-model:latest",
    });
    expect(config.save).toHaveBeenCalledExactlyOnceWith({
      operationId: expect.any(String),
      expectedRevision: "a".repeat(64),
      config: {
        ...DEFAULT_DECISION_CHANNEL_SETTINGS,
        engine: "llm",
        profileId: "text-channel",
        model: "review-model:latest",
        timeoutMs: 47_000,
        maxConcurrency: 6,
        llmInstructions: "Only read files inside the workspace.",
      },
    });
    wrapper.unmount();
  });
});

it("refreshes a clean editor while preserving another editor's draft and stale save base", async () => {
  const clean = mountSettings(),
    dirty = mountSettings();
  await flushPromises();
  dirty
    .findComponent(modelSelector)
    .vm.$emit("update:modelValue", "local:review");
  await flushPromises();
  config.load.mockResolvedValue({
    config: {
      ...DEFAULT_DECISION_CHANNEL_SETTINGS,
      profileId: "remote",
      model: "accepted",
    },
    revision: "b".repeat(64),
  });
  for (const callback of config.events) callback();
  await flushPromises();
  expect(clean.findComponent(modelSelector).props("modelValue")).toBe(
    "remote:accepted"
  );
  expect(dirty.findComponent(modelSelector).props("modelValue")).toBe(
    "local:review"
  );
  config.save.mockRejectedValueOnce(
    Object.assign(Error("审批模型设置已更新，请重新加载"), {
      code: "APPROVAL_SETTINGS_CONFLICT",
    })
  );
  await dirty.get('[data-testid="decision-channel-save"]').trigger("click");
  await flushPromises();
  const original = config.save.mock.calls[0][0];
  expect(original.expectedRevision).toBe("a".repeat(64));
  expect(dirty.findComponent(modelSelector).props("modelValue")).toBe(
    "local:review"
  );
  const confirm = vi
    .spyOn(ElMessageBox, "confirm")
    .mockResolvedValue(
      "confirm" as Awaited<ReturnType<typeof ElMessageBox.confirm>>
    );
  await dirty
    .findAllComponents(ElButton)
    .find((button) => button.text() === "重新加载")!
    .trigger("click");
  await flushPromises();
  expect(dirty.findComponent(modelSelector).props("modelValue")).toBe(
    "remote:accepted"
  );
  dirty
    .findComponent(modelSelector)
    .vm.$emit("update:modelValue", "local:rebased");
  await flushPromises();
  await dirty.get('[data-testid="decision-channel-save"]').trigger("click");
  await flushPromises();
  expect(config.save.mock.calls[1][0].expectedRevision).toBe("b".repeat(64));
  expect(config.save.mock.calls[1][0].operationId).not.toBe(
    original.operationId
  );
  confirm.mockRestore();
  clean.unmount();
  dirty.unmount();
  expect(config.events.size).toBe(0);
});
it("retries an uncertain save with the original identity and keeps the selected model until confirmed", async () => {
  const wrapper = mountSettings();
  await flushPromises();
  wrapper
    .findComponent(modelSelector)
    .vm.$emit("update:modelValue", "review:chosen");
  await flushPromises();
  config.save.mockRejectedValueOnce(Error("reply lost"));
  expect(await wrapper.vm.flushSettings()).toBe(false);
  expect(customMessage.error).toHaveBeenCalledWith("reply lost");
  await flushPromises();
  const original = structuredClone(config.save.mock.calls[0][0]);
  expect(wrapper.findComponent(modelSelector).props("modelValue")).toBe(
    "review:chosen"
  );
  await wrapper
    .findAllComponents(ElButton)
    .find((button) => button.text() === "重试保存")!
    .trigger("click");
  await flushPromises();
  expect(config.save.mock.calls[1][0]).toEqual(original);
  expect(
    wrapper.get('[data-testid="decision-channel-save"]').attributes("disabled")
  ).toBeUndefined();
  wrapper.unmount();
  expect(config.events.size).toBe(0);
});
it("keeps saving disabled after a failed initial read and recovers through explicit reload", async () => {
  config.load.mockRejectedValueOnce(Error("unavailable"));
  const wrapper = mountSettings();
  await flushPromises();
  expect(
    wrapper.get('[data-testid="decision-channel-save"]').attributes("disabled")
  ).toBeDefined();
  await wrapper.get('[data-testid="decision-channel-save"]').trigger("click");
  expect(config.save).not.toHaveBeenCalled();
  await wrapper
    .findAllComponents(ElButton)
    .find((button) => button.text() === "重新加载")!
    .trigger("click");
  await flushPromises();
  expect(wrapper.findComponent(modelSelector).props("disabled")).toBe(false);
  expect(
    wrapper.get('input[aria-label="审核并发上限"]').attributes("aria-disabled")
  ).toBe("false");
  wrapper.unmount();
});

it("confirms discarding a dirty global draft and blocks closure while saving", async () => {
  const wrapper = mountSettings();
  await flushPromises();
  wrapper.findComponent(ElInputNumber).vm.$emit("update:modelValue", 49);
  await flushPromises();
  const confirm = vi.spyOn(ElMessageBox, "confirm");
  confirm.mockRejectedValueOnce("cancel");
  expect(await wrapper.vm.canClose()).toBe(false);
  confirm.mockResolvedValueOnce(
    "confirm" as Awaited<ReturnType<typeof ElMessageBox.confirm>>
  );
  expect(await wrapper.vm.canClose()).toBe(true);
  expect(config.save).not.toHaveBeenCalled();
  let finish!: (value: { revision: string }) => void;
  config.save.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  const saving = wrapper.vm.flushSettings();
  await flushPromises();
  expect(await wrapper.vm.canClose()).toBe(false);
  finish({ revision: "b".repeat(64) });
  expect(await saving).toBe(true);
  expect(await wrapper.vm.canClose()).toBe(true);
  wrapper.unmount();
  confirm.mockRestore();
});
