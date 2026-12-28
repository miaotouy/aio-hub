// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { mount, flushPromises } from "@vue/test-utils";
import ElementPlus from "element-plus";
import { reactive, ref } from "vue";
import { beforeEach, expect, it, vi } from "vitest";
import { invokeSkill } from "@/services/backend-skills-client";
import { DEFAULT_TOOL_CALL_CONFIG } from "@/shared/agents/types";
import { SKILL_AGENT_TOOL_ID } from "@/shared/runtime/skills";
import { agentEditorNavigationKey } from "../navigation";
import SkillSection from "./SkillSection.vue";

vi.mock("@/services/backend-skills-client", () => ({ invokeSkill: vi.fn() }));
const catalog = [{ name: "demo", description: "示例技能", source: "test" }];

function fixture() {
  const config = reactive({
    ...structuredClone(DEFAULT_TOOL_CALL_CONFIG),
    enabled: false,
    toolToggles: { [SKILL_AGENT_TOOL_ID]: false },
    skillAccess: {
      bindings: { existing: { enabled: true, autoApprove: true } },
    },
  });
  const navigateTo = vi.fn();
  const wrapper = mount(SkillSection, {
    global: {
      plugins: [ElementPlus],
      provide: {
        "agent-edit-form": { toolCallConfig: config },
        [agentEditorNavigationKey]: {
          activeSection: ref("abilities.skills"),
          navigateTo,
        },
      },
    },
  });
  return { config, navigateTo, wrapper };
}

beforeEach(() => {
  vi.mocked(invokeSkill).mockReset().mockResolvedValue(catalog);
});

it("lets users bind skills and set their reading approval while tool calling is off", async () => {
  const { config, navigateTo, wrapper } = fixture();
  try {
    await flushPromises();
    const bind = wrapper.get('[role="switch"][aria-label="绑定 demo"]');
    const approve = wrapper.get(
      'label[aria-label="demo 读取说明免审批"] input[type="checkbox"]'
    );
    expect(approve.attributes("disabled")).toBeDefined();
    await bind.trigger("click");
    await approve.setValue(true);
    expect(config.skillAccess.bindings).toMatchObject({
      existing: { enabled: true, autoApprove: true },
      demo: { enabled: true, autoApprove: true },
    });

    const prerequisites = wrapper.get('[role="status"]');
    await prerequisites.findAll("button")[0].trigger("click");
    await prerequisites.findAll("button")[1].trigger("click");
    expect(navigateTo.mock.calls).toEqual([
      [{ sectionId: "abilities.tools", settingId: "toolCalling.enabled" }],
      [
        {
          sectionId: "abilities.tools",
          settingId: `tool.${SKILL_AGENT_TOOL_ID}`,
        },
      ],
    ]);
    expect(config.enabled).toBe(false);
    expect(config.toolToggles[SKILL_AGENT_TOOL_ID]).toBe(false);
  } finally {
    wrapper.unmount();
  }
});

it("keeps saved bindings until a retry can confirm which skills are unavailable", async () => {
  vi.mocked(invokeSkill).mockRejectedValueOnce(new Error("目录读取失败"));
  const { config, wrapper } = fixture();
  try {
    await flushPromises();
    expect(wrapper.find('[role="alert"]').exists()).toBe(true);
    expect(
      wrapper.findAll("button").some((button) => button.text() === "移除")
    ).toBe(false);
    expect(config.skillAccess.bindings.existing.enabled).toBe(true);

    await wrapper
      .findAll("button")
      .find((button) => button.text() === "重试")!
      .trigger("click");
    await flushPromises();
    expect(wrapper.find('[role="alert"]').exists()).toBe(false);
    expect(
      wrapper.get('[aria-label="绑定 demo"]').attributes("disabled")
    ).toBeUndefined();
    await wrapper
      .findAll("button")
      .find((button) => button.text() === "移除")!
      .trigger("click");
    expect(config.skillAccess.bindings).toEqual({});
  } finally {
    wrapper.unmount();
  }
});
