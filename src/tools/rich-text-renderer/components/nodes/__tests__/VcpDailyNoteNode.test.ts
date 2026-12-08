// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { mount } from "@vue/test-utils";
import { ref } from "vue";
import { describe, expect, it } from "vitest";
import { RICH_TEXT_CONTEXT_KEY } from "@/shared/rich-text/types";
import { CustomParser } from "../../../core/CustomParser";
import AstNodeRenderer from "../../AstNodeRenderer";
import VcpToolNode from "../VcpToolNode.vue";

describe("DailyNote display", () => {
  it("renders a parsed text request as a diary with Markdown and metadata", () => {
    const raw = `<<<[TOOL_REQUEST]>>>
tool_name:「始」DailyNote「末」,
command:「始」create「末」,
maid:「始」Nova「末」,
Date:「始」2026-12-05「末」,
fileName:「始」<b>观察记录</b>「末」,
folder:「始」工作日志「末」,
Content:「始」第一段 **重点**\n\n第二段「末」,
Tag:「始」观察, 日常「末」
<<<[END_TOOL_REQUEST]>>>`;
    const nodes = new CustomParser().parse(raw);
    nodes[0].id = "diary";
    const wrapper = mount(AstNodeRenderer, { props: { nodes } });
    expect(wrapper.find(".diary-title").text()).toBe("<b>观察记录</b>");
    expect(wrapper.find(".diary-title b").exists()).toBe(false);
    expect(wrapper.find("time").text()).toBe("2026-12-05");
    expect(wrapper.find(".diary-author").text()).toBe("Nova");
    expect(wrapper.find(".diary-folder").text()).toBe("工作日志");
    expect(wrapper.find(".diary-body strong").text()).toBe("重点");
    expect(wrapper.findAll(".diary-body p")).toHaveLength(2);
    expect(wrapper.find(".diary-tags").text()).toBe("观察, 日常");
    wrapper.unmount();
  });

  it("shows hosted fields, handles updates to deletion, and retains collapse while streaming", async () => {
    const isStreaming = ref(true);
    const wrapper = mount(VcpToolNode, {
      props: {
        nodeId: "hosted-diary",
        tool_name: "DailyNote",
        command: "update",
        raw: "{}",
        closed: false,
        args: {
          valet: "Kerr",
          folder: "日常记录",
          target: "旧 **内容**",
          replace: "新内容",
        },
      },
      global: { provide: { [RICH_TEXT_CONTEXT_KEY]: { isStreaming } } },
    });
    expect(wrapper.find(".diary-author").text()).toBe("Kerr");
    expect(wrapper.find(".diary-before strong").text()).toBe("内容");
    expect(wrapper.find(".diary-after").text()).toContain("新内容");
    const button = wrapper.find("button[aria-expanded]");
    await button.trigger("click");
    expect(button.text()).toContain("更新日记 · 日常记录");
    await wrapper.setProps({
      closed: true,
      args: {
        valet: "Kerr",
        folder: "日常记录",
        fileName: "冬日观察",
        target: "旧内容",
        replace: "",
      },
    });
    expect(button.attributes("aria-expanded")).toBe("false");
    expect(button.text()).toContain("更新日记 · 冬日观察");
    await button.trigger("click");
    expect(wrapper.find(".diary-after").text()).toContain("删除这段内容");
    await wrapper.setProps({ args: { valet: "Kerr", target: "旧内容" } });
    expect(button.text()).toContain("更新日记 · Kerr");
    expect(wrapper.find(".diary-after").text()).toContain("替换内容缺失");
    await wrapper.setProps({ collapsedByDefault: true });
    expect(button.attributes("aria-expanded")).toBe("false");
    wrapper.unmount();
  });

  it("extracts legacy headers and leaves body field names intact", () => {
    const nodes = new CustomParser().parse(`<<<DailyNoteStart>>>
Maid: Nova
Date: 2026-12-05
Content: **正文**

Date: 这是正文的一部分
<<<DailyNoteEnd>>>`);
    nodes[0].id = "legacy";
    const wrapper = mount(AstNodeRenderer, { props: { nodes } });
    expect(wrapper.find(".diary-author").text()).toBe("Nova");
    expect(wrapper.find("time").text()).toBe("2026-12-05");
    expect(wrapper.find(".diary-body strong").text()).toBe("正文");
    expect(wrapper.find(".diary-body").text()).toContain(
      "Date: 这是正文的一部分"
    );
    wrapper.unmount();
  });
});
