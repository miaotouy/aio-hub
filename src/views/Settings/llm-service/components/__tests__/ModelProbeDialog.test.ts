import {
  DOMWrapper,
  enableAutoUnmount,
  flushPromises,
  mount,
} from "@vue/test-utils";
import ElementPlus from "element-plus";
import { afterEach, describe, expect, it } from "vitest";
import type { LlmProfile } from "@/types/llm-profiles";
import ModelProbeDialog from "../ModelProbeDialog.vue";

enableAutoUnmount(afterEach);

function profile(): LlmProfile {
  return {
    id: "profile-1",
    name: "Test",
    type: "openai",
    baseUrl: "https://example.com",
    apiKeys: ["secret"],
    enabled: true,
    models: [
      { id: "chat-model", name: "Chat Model" },
      {
        id: "embedding-model",
        name: "Vector Model",
        capabilities: { embedding: true },
      },
      {
        id: "image-model",
        name: "Image Model",
        capabilities: { imageGeneration: true },
      },
    ],
  };
}

async function mountDialog(initialModelId?: string) {
  const wrapper = mount(ModelProbeDialog, {
    attachTo: document.body,
    props: {
      modelValue: true,
      profile: profile(),
      initialModelId,
      results: {},
      loading: {},
      batchRunning: false,
      batchProgress: {
        completed: 0,
        total: 0,
        succeeded: 0,
        failed: 0,
        cancelled: 0,
      },
    },
    global: {
      plugins: [ElementPlus],
      stubs: {
        BaseDialog: {
          template: '<div><slot name="content" /><slot name="footer" /></div>',
        },
      },
    },
  });
  await flushPromises();
  return wrapper;
}

function button(
  wrapper: Awaited<ReturnType<typeof mountDialog>>,
  label: string
) {
  const match = wrapper.findAll("button").find((item) => item.text() === label);
  expect(match, label).toBeDefined();
  return match!;
}

function modelCheckbox(
  wrapper: Awaited<ReturnType<typeof mountDialog>>,
  name: string
) {
  return wrapper.get<HTMLInputElement>(
    `[aria-label="选择模型 ${name}"] input[type="checkbox"]`
  );
}

describe("ModelProbeDialog", () => {
  it("selects only the row-entry model and leaves the batch entry empty", async () => {
    const rowEntry = await mountDialog("embedding-model");
    expect(
      rowEntry
        .findAll("tbody label:has(input:checked)")
        .map((label) => label.attributes("aria-label"))
    ).toEqual(["选择模型 Vector Model"]);

    const batchEntry = await mountDialog();
    expect(batchEntry.findAll("tbody input:checked")).toHaveLength(0);
  });

  it("keeps row selection independent and checks only filtered models", async () => {
    const wrapper = await mountDialog();
    await modelCheckbox(wrapper, "Chat Model").setValue(true);
    await wrapper.get(".model-search input").setValue("vector");
    await button(wrapper, "检查筛选结果 (1)").trigger("click");
    await button(wrapper, "检查选中 (1)").trigger("click");

    const options = {
      endpointType: "auto",
      stream: false,
      allowCostlyMedia: false,
      concurrency: 3,
    };
    expect(wrapper.emitted("batch")).toEqual([
      [["embedding-model"], options],
      [["chat-model"], options],
    ]);
  });

  it("forces non-streaming endpoint events and toggles inline details", async () => {
    const wrapper = await mountDialog();
    const stream = wrapper.get('input[role="switch"]');
    await stream.trigger("keydown", { key: "Enter" });
    expect(stream.attributes("aria-checked")).toBe("true");
    const select = wrapper.get("#probe-endpoint");
    await select.trigger("click");
    const list = document.getElementById(select.attributes("aria-controls")!);
    const embeddings = [
      ...list!.querySelectorAll<HTMLElement>('[role="option"]'),
    ].find((option) => option.textContent?.trim().startsWith("Embeddings"));
    expect(embeddings).toBeDefined();
    await new DOMWrapper(embeddings!).trigger("click");

    const row = modelCheckbox(wrapper, "Vector Model").element.closest("tr")!;
    const vectorRow = new DOMWrapper(row);
    await vectorRow.get('button[aria-label="检查此模型"]').trigger("click");
    expect(wrapper.emitted("test")).toEqual([
      [
        profile().models[1],
        {
          endpointType: "embeddings",
          stream: false,
          allowCostlyMedia: false,
        },
      ],
    ]);

    await wrapper.setProps({
      results: {
        "embedding-model": {
          success: true,
          kind: "inference",
          modelId: "embedding-model",
          capability: "embedding",
          endpointType: "embeddings",
          phase: "semantic-validation",
          totalMs: 100,
          testedAt: 1786000000000,
          responsePreview: "Vector length: 1536",
        },
      },
    });
    await vectorRow.get('button[aria-label="展开检查详情"]').trigger("click");
    expect(vectorRow.get("pre").text()).toBe("Vector length: 1536");
    await vectorRow.get('button[aria-label="收起检查详情"]').trigger("click");
    expect(vectorRow.find("pre").exists()).toBe(false);
  });

  it("blocks closing while a single probe is running and emits cancellation", async () => {
    const wrapper = await mountDialog();
    await wrapper.setProps({ loading: { "chat-model": true } });

    const close = button(wrapper, "关闭");
    expect(close.attributes("disabled")).toBeDefined();
    await close.trigger("click");
    expect(wrapper.emitted("update:modelValue")).toBeUndefined();

    await wrapper.setProps({ batchRunning: true, loading: {} });
    await button(wrapper, "停止检查").trigger("click");
    expect(wrapper.emitted("cancel")).toHaveLength(1);
  });

  it("applies successful probe results to selected models as probe bindings", async () => {
    const wrapper = await mountDialog();
    await wrapper.setProps({
      results: {
        "chat-model": {
          success: true,
          kind: "inference",
          modelId: "chat-model",
          capability: "chat",
          endpointType: "openai-chat",
          phase: "semantic-validation",
          totalMs: 100,
          testedAt: 1786000000000,
        },
      },
    });

    await modelCheckbox(wrapper, "Chat Model").setValue(true);
    await button(wrapper, "应用成功结果到选中 (1)").trigger("click");
    await wrapper.get('button[aria-label="应用成功结果"]').trigger("click");

    const applied = [
      [
        {
          modelId: "chat-model",
          operation: "chat",
          binding: {
            adapterId: "openai-chat-completions",
            endpointType: "openai-chat",
            source: "probe",
          },
        },
      ],
    ];
    expect(wrapper.emitted("apply-results")).toEqual([applied, applied]);
  });

  it("never offers apply for failed or unresolved results", async () => {
    const wrapper = await mountDialog();
    await wrapper.setProps({
      results: {
        "chat-model": {
          success: false,
          kind: "inference",
          modelId: "chat-model",
          capability: "chat",
          endpointType: "openai-chat",
          phase: "transport",
          category: "network",
          totalMs: 500,
          errorMessage: "网络错误",
          errorDetail: "网络错误",
          testedAt: 1786000000000,
        },
        "embedding-model": {
          success: true,
          kind: "inference",
          modelId: "embedding-model",
          capability: "chat",
          endpointType: "auto",
          phase: "semantic-validation",
          totalMs: 100,
          testedAt: 1786000000000,
        },
      },
    });

    await modelCheckbox(wrapper, "Chat Model").setValue(true);
    await modelCheckbox(wrapper, "Vector Model").setValue(true);
    expect(wrapper.find('button[aria-label="应用成功结果"]').exists()).toBe(
      false
    );
    expect(
      wrapper
        .findAll("button")
        .some((item) => item.text().startsWith("应用成功结果到选中"))
    ).toBe(false);
  });
});
