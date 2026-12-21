// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import NativeDailyNoteCard from "@/tools/llm-chat/components/message/NativeDailyNoteCard.vue";
import {
  resolveDailyNoteDisplay,
  resolveNativeDailyNoteDisplay,
} from "../vcpDailyNote";

describe("DailyNote field projection", () => {
  it("infers legacy commands and preserves body whitespace and an empty replacement", () => {
    expect(
      resolveDailyNoteDisplay({
        tool_name: "dailynote",
        command: "",
        args: { Content: "  第一行\r\n第二行  " },
      })
    ).toMatchObject({ command: "create", content: "  第一行\r\n第二行  " });
    expect(
      resolveDailyNoteDisplay({
        tool_name: " DailyNote ",
        command: "",
        args: { target: "原文", replace: "" },
      })
    ).toMatchObject({ command: "update", target: "原文", replace: "" });
  });

  it("keeps other tools, DailyNote commands and results in their existing display", () => {
    for (const request of [
      { tool_name: "Other", command: "create" },
      { tool_name: "DailyNote", command: "remove" },
      { tool_name: "DailyNote", command: "create", isResult: true },
    ])
      expect(
        resolveDailyNoteDisplay({ ...request, args: { Content: "正文" } })
      ).toBeNull();
  });

  it("projects native DailyNote items independently from lookalikes and partial JSON", () => {
    const create = {
      toolId: "vcp:DailyNote",
      methodName: "create",
      nativeArguments: JSON.stringify({ Content: "**正文**\n", Tag: "标签" }),
    };
    expect(resolveNativeDailyNoteDisplay(create)).toMatchObject({
      command: "create",
      content: "**正文**\n",
      tag: "标签",
    });
    expect(
      resolveNativeDailyNoteDisplay({
        ...create,
        methodName: "update",
        nativeArguments: '{"Target":"旧内容","Replace":""}',
      })
    ).toMatchObject({ command: "update", target: "旧内容", replace: "" });
    for (const invalid of [
      { ...create, toolId: undefined },
      { ...create, toolId: "vcp:DailyNoteLike" },
      { ...create, methodName: "remove" },
      {
        ...create,
        methodName: "update",
        nativeArguments: '{"Target":"旧内容"}',
      },
      { ...create, nativeArguments: '{"Content": [' },
      { ...create, nativeArguments: '{"Content":42}' },
    ])
      expect(resolveNativeDailyNoteDisplay(invalid)).toBeNull();
  });
});

describe("native reading card", () => {
  it("keeps the reader's choice across receipt updates and displays only inert Markdown with message resources", async () => {
    const resources = {
      open: vi.fn(),
      mediaUrl: vi.fn(async () => "/preview.png"),
    };
    const wrapper = mount(NativeDailyNoteCard, {
      props: {
        nodeId: "first",
        toolId: "vcp:DailyNote",
        methodName: "create",
        streaming: true,
        status: "落笔中",
        raw: '{"Content":"开头',
        resources,
        defaultCollapsed: true,
      },
    });
    const button = wrapper.get("button");
    await button.trigger("click");
    expect(wrapper.get(".record-field").text()).toBe("开头");
    await wrapper.setProps({ raw: '{"Content":"开头第二段' });
    expect(wrapper.get(".record-field").text()).toBe("开头第二段");
    await button.trigger("click");
    const body =
      "**重点**\n\n<script>window.example = true</script>\n\n[附件](workspace:sample.txt) ![图](workspace:sample.png) 【file::report】";
    await wrapper.setProps({
      streaming: false,
      status: "已拒绝",
      raw: JSON.stringify({ Content: body }),
    });
    expect(button.attributes("aria-expanded")).toBe("false");
    await button.trigger("click");
    expect(wrapper.get("strong:not(.record-title)").text()).toBe("重点");
    expect(wrapper.find("script").exists()).toBe(false);
    expect(wrapper.get(".record-field").text()).toContain("<script>");
    await wrapper.get(".record-field a").trigger("click");
    expect(resources.open).toHaveBeenCalledWith("workspace:sample.txt");
    await wrapper
      .get('[data-message-resource="【file::report】"]')
      .trigger("click");
    expect(resources.open).toHaveBeenCalledWith("【file::report】");
    expect(resources.mediaUrl).toHaveBeenCalledWith("workspace:sample.png");
    wrapper.unmount();
  });

  it("keeps interrupted text visible and only marks deletion after the empty string closes", async () => {
    const wrapper = mount(NativeDailyNoteCard, {
      props: {
        nodeId: "second",
        toolId: "recall-basic",
        methodName: "updateEntryContent",
        streaming: true,
        status: "落笔中",
        raw: '{"targetContent":"旧段","replaceWith":"',
      },
    });
    expect(wrapper.findAll(".record-field")[1].find(".nib").exists()).toBe(
      true
    );
    await wrapper.setProps({ streaming: false, status: "已中断" });
    expect(wrapper.text()).toContain("旧段");
    expect(wrapper.text()).not.toContain("删除这段内容");
    expect(wrapper.find(".nib").exists()).toBe(false);
    await wrapper.setProps({
      raw: '{"targetContent":"旧段","replaceWith":""}',
    });
    expect(wrapper.text()).toContain("删除这段内容");
    wrapper.unmount();
  });
});
