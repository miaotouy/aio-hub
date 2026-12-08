// @vitest-environment jsdom

import { mount } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";
vi.mock("@/i18n", () => {
  const useScopedT = (prefix: string) => (key: string) => `${prefix}.${key}`;
  return {
    useScopedT,
    useI18n: () => ({ t: (key: string) => key, useScopedT }),
  };
});

import AgentParametersEditor from "../AgentParametersEditor.vue";
import type { LlmParameters } from "../../types/agent";

function emittedParameters(
  wrapper: ReturnType<typeof mount>
): LlmParameters | undefined {
  const events = wrapper.emitted("update:modelValue");
  return events?.[events.length - 1]?.[0] as LlmParameters | undefined;
}

describe("AgentParametersEditor", () => {
  it("caps entered output budgets at 128K and follows a smaller model limit", async () => {
    const wrapper = mount(AgentParametersEditor, {
      props: { modelValue: {}, modelOutputLimit: 524288 },
    });
    const input = wrapper.get('[data-testid="agent-parameter-maxTokens"]');
    await input.setValue("262144");
    expect(emittedParameters(wrapper)?.maxTokens).toBe(131072);
    await wrapper.setProps({ modelOutputLimit: 8192 });
    await input.setValue("65536");
    expect(emittedParameters(wrapper)?.maxTokens).toBe(8192);
  });

  it("updates and clears supported request parameters without discarding others", async () => {
    const wrapper = mount(AgentParametersEditor, {
      props: {
        modelValue: { temperature: 0.4, custom: { enabled: true } },
      },
    });

    await wrapper
      .get('[data-testid="agent-parameter-maxTokens"]')
      .setValue("2048");
    expect(emittedParameters(wrapper)).toEqual({
      temperature: 0.4,
      maxTokens: 2048,
      custom: { enabled: true },
    });

    await wrapper
      .get('[data-testid="agent-parameter-temperature"]')
      .setValue("");
    expect(emittedParameters(wrapper)).toEqual({
      custom: { enabled: true },
    });
  });

  it("retains a negative penalty until the number input is committed", async () => {
    const wrapper = mount(AgentParametersEditor, {
      props: { modelValue: { presencePenalty: 0 } },
    });

    await wrapper
      .get('[data-testid="agent-parameter-presencePenalty"]')
      .setValue("-0.2");

    expect(emittedParameters(wrapper)).toEqual({ presencePenalty: -0.2 });
  });

  it("normalizes stop sequences and context truncation settings", async () => {
    const wrapper = mount(AgentParametersEditor, { props: { modelValue: {} } });

    await wrapper
      .get('[data-testid="agent-parameter-stop"]')
      .setValue("END\n\n DONE ");
    const stopParameters = emittedParameters(wrapper);
    expect(stopParameters).toEqual({ stop: ["END", "DONE"] });
    await wrapper.setProps({ modelValue: stopParameters });

    await wrapper
      .get('[data-testid="agent-context-management-enabled"]')
      .setValue(false);
    const disabledParameters = emittedParameters(wrapper);
    expect(disabledParameters).toEqual({
      stop: ["END", "DONE"],
      contextManagement: { enabled: false },
    });
    await wrapper.setProps({ modelValue: disabledParameters });

    await wrapper
      .get('[data-testid="agent-context-management-max-tokens"]')
      .setValue("4096");
    expect(emittedParameters(wrapper)).toEqual({
      stop: ["END", "DONE"],
      contextManagement: { enabled: false, maxContextTokens: 4096 },
    });
  });
});
