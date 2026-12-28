// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { mount } from "@vue/test-utils";
import ElementPlus from "element-plus";
import { reactive, ref } from "vue";
import { expect, it, vi } from "vitest";
import {
  DEFAULT_SUB_AGENT_CONFIG,
  DEFAULT_TOOL_CALL_CONFIG,
} from "@/shared/agents/types";
import { agentEditorNavigationKey } from "../navigation";
import SubAgentSection from "./SubAgentSection.vue";

it("keeps outgoing navigation, accepting tasks and main chat visibility independent", async () => {
  const form = reactive({
    subAgentConfig: { ...DEFAULT_SUB_AGENT_CONFIG },
    toolCallConfig: structuredClone(DEFAULT_TOOL_CALL_CONFIG),
  });
  const navigateTo = vi.fn();
  const wrapper = mount(SubAgentSection, {
    global: {
      plugins: [ElementPlus],
      provide: {
        "agent-edit-form": form,
        [agentEditorNavigationKey]: {
          activeSection: ref("abilities.delegation"),
          navigateTo,
        },
      },
    },
  });
  try {
    const getSwitch = (label: string) =>
      wrapper.get(`[role="switch"][aria-label="${label}"]`);
    const acceptTasks = getSwitch("允许被调用");
    const hideFromChat = getSwitch("在主聊天列表隐藏");

    await hideFromChat.trigger("click");
    expect(form.subAgentConfig).toMatchObject({
      enabled: false,
      onlySubVisible: true,
    });

    wrapper.vm.revealSetting("subAgent.receive");
    expect(
      wrapper.get('[data-setting-id="subAgent.receive"]').attributes("open")
    ).toBeDefined();
    await wrapper
      .get('input[type="radio"][value="prefer_self"]')
      .setValue(true);
    await wrapper.get('[role="spinbutton"]').setValue("2");
    expect(form.subAgentConfig).toMatchObject({
      enabled: false,
      maxDelegationDepth: 2,
      modelBindingMode: "prefer_self",
    });

    await acceptTasks.trigger("click");
    expect(form.subAgentConfig).toMatchObject({
      enabled: true,
      onlySubVisible: true,
    });
    await acceptTasks.trigger("click");
    await hideFromChat.trigger("click");
    expect(form.subAgentConfig).toMatchObject({
      enabled: false,
      onlySubVisible: false,
      maxDelegationDepth: 2,
      modelBindingMode: "prefer_self",
    });

    await wrapper
      .findAll("button")
      .find((button) => button.text() === "调用其他角色")!
      .trigger("click");
    expect(navigateTo).toHaveBeenCalledWith({
      sectionId: "abilities.tools",
      settingId: "tool.sub-agent",
    });
    expect(form.toolCallConfig).toEqual(DEFAULT_TOOL_CALL_CONFIG);
    expect(form.subAgentConfig.enabled).toBe(false);
  } finally {
    wrapper.unmount();
  }
});
