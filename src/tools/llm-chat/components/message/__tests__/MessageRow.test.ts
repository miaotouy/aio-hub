import { textMessageParts } from "../../../../../shared/chat/content";
import { mount } from "@vue/test-utils";
import { defineComponent, h, nextTick, ref } from "vue";
import { expect, it, vi } from "vitest";
import MessageRow from "../MessageRow.vue";
import MessageHeader from "../MessageHeader.vue";
import MessageExternalAvatar from "../MessageExternalAvatar.vue";
import ChatMessage from "../ChatMessage.vue";
import { useChatSettings } from "../../../composables/settings/useChatSettings";
import type { BubbleLayoutConfig } from "../../../../../shared/chat/types/settings";
const layout: BubbleLayoutConfig = {
  mode: "card",
  continuous: false,
  userAlign: "right",
  assistantAlign: "left",
  systemAlign: "center",
  maxWidthPercent: 75,
  maxWidthPx: 720,
  systemMaxWidthPercent: 60,
  toolAttachment: "follow-prev",
  avatarPlacement: "inside",
  avatarSize: 36,
  avatarGap: 8,
  headerPlacement: "inside",
  headerGap: 4,
  borderRadius: 12,
};

vi.mock("../ChatMessage.vue", () => ({
  default: defineComponent({
    props: [
      "hideHeader",
      "hideDiagnostics",
      "hideStreamingIndicator",
      "onEdit",
      "onSaveToBranch",
    ],
    setup(props) {
      const draft = ref("");
      return () =>
        h("input", {
          value: draft.value,
          onInput: (e: Event) => {
            draft.value = (e.target as HTMLInputElement).value;
            props.onEdit?.(draft.value);
          },
        });
    },
  }),
}));
vi.mock("../CompressionMessage.vue", () => ({
  default: { template: "<div />" },
}));
vi.mock("../ToolCallMessage.vue", () => ({
  default: {
    props: ["toolbarTarget", "compactActions"],
    emits: ["abort"],
    template: `<div>
      <Teleport :to="toolbarTarget ?? 'body'" :disabled="!toolbarTarget">
        <button :data-compact="compactActions" @click="$emit('abort')" />
      </Teleport>
    </div>`,
  },
}));
vi.mock("../MessageExternalAvatar.vue", () => ({
  default: { props: ["message", "eagerAvatar"], template: "<div />" },
}));
vi.mock("../MessageHeader.vue", () => ({
  default: {
    props: ["message", "statusMessage", "eagerAvatar"],
    template: "<div />",
  },
}));
vi.mock("../MessageGroupFooter.vue", () => ({
  default: { template: "<div />" },
}));

vi.mock("../../../composables/settings/useChatSettings", () => {
  const settings = ref({ uiPreferences: { showMessageStatus: true } });
  return { useChatSettings: () => ({ settings }) };
});

function rowProps() {
  const message = {
    id: "a",
    parentId: null,
    childrenIds: [],
    role: "assistant" as const,
    status: "complete" as const,
    content: textMessageParts("body"),
  };
  const row = {
    index: 0,
    groupId: "a",
    first: true,
    last: true,
    grouped: false,
    layoutKey: "single",
  };
  return {
    message,
    messageDepth: 0,
    sessionIndex: null,
    sessionDetail: null,
    bubbleLayout: { ...layout },
    layout: { role: "assistant", align: "left" } as const,
    siblingInfo: { siblings: [message], currentIndex: 0 },
    compressed: false,
    showAvatar: true,
    hideHeaderAvatar: false,
    outsideHeader: false,
    presentation: row,
    group: { id: "a", actor: message, members: [message] },
    characterCounts: new Map(),
  };
}

it("切换内外头栏与连续布局时保留正文实例和编辑状态，动作始终转发给源消息", async () => {
  const props = rowProps();
  const edit = vi.fn();
  const branchReply = Promise.resolve();
  const saveToBranch = vi.fn(() => branchReply);
  const wrapper = mount(MessageRow, {
    props: { ...props, actions: { edit, "save-to-branch": saveToBranch } },
  });
  try {
    const input = wrapper.get("input");
    await input.setValue("保留草稿");
    await wrapper.setProps({ outsideHeader: true });
    expect(wrapper.get("input").element).toBe(input.element);
    await wrapper.setProps({
      outsideHeader: false,
      bubbleLayout: { ...layout, mode: "bubble", continuous: true },
      presentation: { ...props.presentation, first: false, grouped: true },
    });
    expect(wrapper.get("input").element).toBe(input.element);
    expect((input.element as HTMLInputElement).value).toBe("保留草稿");
    expect(edit).toHaveBeenLastCalledWith("保留草稿");
    const child = wrapper.getComponent(ChatMessage);
    expect(
      child.props("onSaveToBranch")?.(textMessageParts("保留草稿"))
    ).toBe(branchReply);
  } finally {
    wrapper.unmount();
  }
});

it("切回工具运行中的消息组，卡片和外置气泡都立即加载组首助手头像", async () => {
  const props = rowProps();
  const actor = {
    ...props.message,
    metadata: { agentId: "a", agentIcon: "avatar.png" },
  };
  const tool = {
    ...props.message,
    id: "t",
    parentId: "a",
    role: "tool" as const,
    status: "generating" as const,
  };
  const group = {
    ...props.group,
    actor,
    members: [actor, tool],
    activityNode: tool,
    loopActive: true,
  };
  const wrapper = mount(MessageRow, {
    props: {
      ...props,
      message: actor,
      group,
      bubbleLayout: { ...layout, continuous: true },
      presentation: { ...props.presentation, grouped: true, last: false },
    },
  });
  try {
    expect(wrapper.getComponent(MessageHeader).props()).toMatchObject({
      message: actor,
      statusMessage: tool,
      eagerAvatar: true,
    });
    await wrapper.setProps({
      bubbleLayout: {
        ...layout,
        continuous: true,
        mode: "bubble",
        avatarPlacement: "outside",
      },
      outsideHeader: true,
      hideHeaderAvatar: true,
    });
    expect(wrapper.getComponent(MessageExternalAvatar).props()).toMatchObject({
      message: actor,
      eagerAvatar: true,
    });
    await wrapper.setProps({
      group: { ...group, activityNode: undefined, loopActive: false },
    });
    expect(
      wrapper.getComponent(MessageExternalAvatar).props("eagerAvatar")
    ).toBe(false);
  } finally {
    wrapper.unmount();
  }
});

it("紧凑组仅在最外层末行保留一组三点，过程开合不重复绘制", async () => {
  const props = rowProps();
  const wrapper = mount(MessageRow, {
    props: {
      ...props,
      bubbleLayout: { ...layout, continuous: true },
      group: { ...props.group, loopActive: true },
      presentation: { ...props.presentation, grouped: true },
    },
  });
  try {
    expect(
      wrapper.getComponent(ChatMessage).props("hideStreamingIndicator")
    ).toBe(true);
    expect(wrapper.findAll(".streaming-indicator .dot")).toHaveLength(3);
    await wrapper.setProps({ embedded: true });
    expect(wrapper.find(".streaming-indicator").exists()).toBe(false);
    await wrapper.setProps({ embedded: false, screenshotMode: true });
    expect(wrapper.find(".streaming-indicator").exists()).toBe(false);
    await wrapper.setProps({
      screenshotMode: false,
      presentation: { ...props.presentation, grouped: true, last: false },
    });
    expect(wrapper.find(".streaming-indicator").exists()).toBe(false);
  } finally {
    wrapper.unmount();
  }
});

it("工具后还有独立记录卡时，组底栏保留完整操作并可停止折叠中的工具", async () => {
  const props = rowProps();
  const tool = {
    ...props.message,
    id: "t",
    role: "tool" as const,
    parentId: props.message.id,
    status: "generating" as const,
  };
  const abort = vi.fn();
  const shared = {
    ...props,
    group: { ...props.group, members: [props.message, tool] },
    bubbleLayout: { ...layout, continuous: true },
  };
  const row = { ...props.presentation, first: false, grouped: true };
  const wrapper = mount({
    render: () =>
      h("div", [
        h(MessageRow, {
          ...shared,
          message: tool,
          embedded: true,
          presentation: { ...row, last: false },
          actions: { abort },
        }),
        h(
          MessageRow,
          { ...shared, presentation: row },
          { default: () => h("article") }
        ),
      ]),
  });
  try {
    await nextTick();
    const button = wrapper.get(".group-toolbar button");
    expect(button.attributes("data-compact")).toBe("false");
    expect(wrapper.findAll("button")).toHaveLength(1);
    await button.trigger("click");
    expect(abort).toHaveBeenCalledOnce();
  } finally {
    wrapper.unmount();
  }
});

it("组尾正文跳过分段选中，折叠区内的最后一步仍可选中", async () => {
  const props = rowProps();
  const wrapper = mount(MessageRow, {
    props: {
      ...props,
      bubbleLayout: { ...layout, continuous: true },
      presentation: { ...props.presentation, first: false, grouped: true },
    },
  });
  try {
    const body = wrapper.get(".segment-content");
    await body.trigger("click");
    await body.trigger("keydown", { key: "Enter" });
    expect(wrapper.emitted("select-segment")).toBeUndefined();

    await wrapper.setProps({ embedded: true });
    await body.trigger("click");
    expect(wrapper.emitted("select-segment")).toEqual([[props.message.id]]);
  } finally {
    wrapper.unmount();
  }
});

it("组内活动状态归组头，分段的错误标记随显示偏好切换", async () => {
  const props = rowProps();
  const tail = {
    ...props.message,
    id: "tail",
    parentId: props.message.id,
    status: "generating" as const,
  };
  const { settings } = useChatSettings();
  const wrapper = mount(MessageRow, {
    props: {
      ...props,
      message: tail,
      bubbleLayout: { ...layout, continuous: true },
      presentation: { ...props.presentation, grouped: true, first: false },
      group: {
        ...props.group,
        members: [props.message, tail],
        activityNode: tail,
      },
    },
  });
  try {
    expect(wrapper.find('[role="status"]').exists()).toBe(false);
    await wrapper.setProps({ message: { ...tail, status: "error" } });
    expect(wrapper.get('[role="status"]').text()).toBe("错误");
    settings.value.uiPreferences.showMessageStatus = false;
    await wrapper.vm.$nextTick();
    expect(wrapper.find('[role="status"]').exists()).toBe(false);
  } finally {
    wrapper.unmount();
    settings.value.uiPreferences.showMessageStatus = true;
  }
});

it("保留组中未选中失败节点的诊断，供过程收起后查看和重试", () => {
  const props = rowProps();
  const failed = {
    ...props.message,
    status: "error" as const,
    metadata: { error: "request failed" },
  };
  const wrapper = mount(MessageRow, {
    props: {
      ...props,
      message: failed,
      bubbleLayout: { ...layout, continuous: true },
      presentation: {
        ...props.presentation,
        grouped: true,
        first: false,
        last: false,
      },
    },
  });
  try {
    expect(wrapper.findComponent(ChatMessage).props("hideDiagnostics")).toBe(
      false
    );
  } finally {
    wrapper.unmount();
  }
});
