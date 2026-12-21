import { DOMWrapper, enableAutoUnmount, mount } from "@vue/test-utils";
import ElementPlus from "element-plus";
import { afterEach, describe, expect, it } from "vitest";
import type { LlmModelRouting } from "@aiohub/llm-core";
import ModelRoutingEditor from "../ModelRoutingEditor.vue";

enableAutoUnmount(afterEach);

type EditorProps = InstanceType<typeof ModelRoutingEditor>["$props"];

function mountEditor(props: EditorProps = {}) {
  return mount(ModelRoutingEditor, {
    attachTo: document.body,
    props: { providerType: "openai", ...props },
    global: { plugins: [ElementPlus] },
  });
}

async function chooseProtocol(
  wrapper: ReturnType<typeof mountEditor>,
  control: string,
  label: string
) {
  const select = wrapper.get(`[role="combobox"][aria-label="${control}"]`);
  if (select.attributes("aria-expanded") !== "true") {
    await select.trigger("click");
  }
  const list = document.getElementById(select.attributes("aria-controls")!);
  const option = [
    ...list!.querySelectorAll<HTMLElement>('[role="option"]'),
  ].find((item) => item.textContent?.trim() === label);
  expect(option, label).toBeDefined();
  await new DOMWrapper(option!).trigger("click");
}

async function acceptUpdate(
  wrapper: ReturnType<typeof mountEditor>,
  expected: LlmModelRouting,
  index = 0
) {
  const update =
    wrapper.emitted<[LlmModelRouting]>("update:modelValue")?.[index];
  expect(update).toEqual([expected]);
  await wrapper.setProps({ modelValue: update![0] });
}

describe("ModelRoutingEditor", () => {
  it("uses the edited channel fallback when preferences cannot select a declared endpoint", () => {
    const wrapper = mountEditor({
      providerType: "new-api",
      profileOptions: { routingDefaults: { chat: "openai-responses" } },
    });

    expect(wrapper.get(".route-hint").text()).toContain(
      "OpenAI Responses（渠道默认）"
    );
  });

  it("changes ordered preferences without replacing explicit bindings or discovered endpoints", async () => {
    const routing: LlmModelRouting = {
      bindings: {
        chat: { adapterId: "openai-chat-completions", source: "manual" },
      },
      supportedEndpointTypes: ["openai", "anthropic"],
    };
    const wrapper = mountEditor({
      providerType: "new-api",
      modelValue: routing,
    });

    await chooseProtocol(wrapper, "对话协议偏好", "Anthropic Messages");
    await acceptUpdate(wrapper, {
      ...routing,
      preferences: { chat: ["anthropic-messages"] },
    });

    await chooseProtocol(wrapper, "对话协议偏好", "OpenAI Chat Completions");
    const preferences = {
      chat: ["anthropic-messages", "openai-chat-completions"],
    } satisfies LlmModelRouting["preferences"];
    await acceptUpdate(wrapper, { ...routing, preferences }, 1);
    expect(wrapper.get(".preference-order").text()).toBe(
      "Anthropic Messages → OpenAI Chat Completions"
    );
    expect(wrapper.get(".route-hint").text()).toContain(
      "OpenAI Chat Completions（手动设置）"
    );

    await wrapper.get('button[title="恢复自动选择"]').trigger("click");
    await acceptUpdate(wrapper, { ...routing, preferences, bindings: {} }, 2);
    expect(wrapper.get(".route-hint").text()).toContain(
      "Anthropic Messages（模型协议偏好）"
    );
  });

  it("shows the channel default as the effective route when no routing exists", () => {
    const wrapper = mountEditor();
    expect(wrapper.get(".route-hint").text()).toContain(
      "OpenAI Chat Completions（渠道默认）"
    );
  });

  it("writes a manual chat binding and reports it as effective", async () => {
    const wrapper = mountEditor({ providerType: "openai-compatible" });

    await chooseProtocol(wrapper, "对话请求协议", "Anthropic Messages");
    await acceptUpdate(wrapper, {
      bindings: { chat: { adapterId: "anthropic-messages", source: "manual" } },
    });
    expect(wrapper.get(".route-hint").text()).toContain(
      "Anthropic Messages（手动设置）"
    );
  });

  it("keeps the edited endpoint when the adapter changes", async () => {
    const wrapper = mountEditor({
      modelValue: {
        bindings: {
          chat: { adapterId: "anthropic-messages", source: "manual" },
        },
      },
    });
    const endpoint = wrapper.get<HTMLInputElement>(
      'input[aria-label="对话接口路径"]'
    );

    await endpoint.setValue(" /v1/messages ");
    await acceptUpdate(wrapper, {
      bindings: {
        chat: {
          adapterId: "anthropic-messages",
          endpoint: "/v1/messages",
          source: "manual",
        },
      },
    });

    await chooseProtocol(wrapper, "对话请求协议", "OpenAI Responses");
    await acceptUpdate(
      wrapper,
      {
        bindings: {
          chat: {
            adapterId: "openai-responses",
            endpoint: "/v1/messages",
            source: "manual",
          },
        },
      },
      1
    );
    expect(endpoint.element.value).toBe("/v1/messages");
    expect(wrapper.get(".route-hint").text()).toContain("OpenAI Responses");
  });

  it("clears a binding back to the channel default", async () => {
    const wrapper = mountEditor({
      modelValue: {
        bindings: {
          chat: { adapterId: "anthropic-messages", source: "manual" },
        },
      },
    });

    await wrapper.get('button[title="恢复自动选择"]').trigger("click");
    await acceptUpdate(wrapper, { bindings: {} });
    expect(wrapper.get(".route-hint").text()).toContain(
      "OpenAI Chat Completions（渠道默认）"
    );
  });

  it("renders the server-declared endpoint set", () => {
    const wrapper = mountEditor({
      modelValue: {
        supportedEndpointTypes: ["openai", "future-protocol"],
        bindings: {
          chat: { adapterId: "openai-chat-completions", source: "probe" },
        },
      },
    });
    const tags = wrapper.findAll(".supported-endpoints .el-tag");
    expect(tags.map((tag) => tag.text())).toEqual([
      "openai",
      "future-protocol",
    ]);
  });
});
