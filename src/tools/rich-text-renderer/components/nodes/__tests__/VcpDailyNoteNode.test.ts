// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { mount } from "@vue/test-utils";
import { nextTick, ref } from "vue";
import { describe, expect, it, vi } from "vitest";
import { toolCatalog } from "@/services/tool-catalog";
import { RICH_TEXT_CONTEXT_KEY } from "@/shared/rich-text/types";
import { CustomParser } from "../../../core/CustomParser";
import AstNodeRenderer from "../../AstNodeRenderer";
import VcpToolNode from "../VcpToolNode.vue";
import { rendererToolDisclosureKey } from "../../../composables/useRendererViewState";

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
    expect(button.attributes("aria-expanded")).toBe("true");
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

const diary = {
  nodeId: "call",
  tool_name: "vcp:DailyNote",
  command: "create",
  args: { Content: "正文" },
  raw: "正文",
  closed: false,
};

it("uses the record method while writing and restores a scrolled reading card after remount", async () => {
  const choices = new Map<string, boolean>();
  const positions = new Map<string, number>();
  const global = {
    provide: {
      [rendererToolDisclosureKey as symbol]: {
        getChoice: (key: string) => choices.get(key),
        isOpen: (key: string) => choices.get(key) === true,
        setOpen: (key: string, value: boolean) => choices.set(key, value),
        positions,
      },
    },
  };
  const props = {
    ...diary,
    toolDisplay: {
      global: { record: "collapsed" as const },
      agent: {
        tools: { "vcp:DailyNote": { methods: { create: "writing" as const } } },
      },
    },
  };
  const first = mount(VcpToolNode, { props, global });
  const header = () => first.get("[aria-expanded]").attributes("aria-expanded");
  expect(header()).toBe("true");
  await first.setProps({ closed: true });
  expect(header()).toBe("false");
  expect(choices.size).toBe(0);
  await first.setProps({ closed: false });
  const body = first.get(".vcp-daily-note-content");
  Object.defineProperties(body.element, {
    clientHeight: { value: 100 },
    scrollHeight: { value: 1000 },
  });
  body.element.scrollTop = 204;
  await body.trigger("scroll");
  expect([...choices]).toEqual([["record:call", true]]);
  first.unmount();
  const restored = mount(VcpToolNode, {
    props: { ...props, closed: true },
    global,
  });
  expect(restored.get("[aria-expanded]").attributes("aria-expanded")).toBe(
    "true"
  );
  expect(restored.get(".vcp-daily-note-content").element.scrollTop).toBe(204);
  await restored.get("[aria-expanded]").trigger("click");
  restored.unmount();
  const writingAgain = mount(VcpToolNode, { props, global });
  expect(writingAgain.get("[aria-expanded]").attributes("aria-expanded")).toBe(
    "false"
  );
  writingAgain.unmount();
});

it("applies screenshot overrides and configuration independently of a manual choice", async () => {
  const strategy = ref("preserve");
  const wrapper = mount(VcpToolNode, {
    props: {
      ...diary,
      closed: true,
      toolDisplay: { global: { record: "expanded" } },
    },
    global: {
      provide: {
        screenshotMode: ref(true),
        screenshotCollapseStrategy: strategy,
        [rendererToolDisclosureKey as symbol]: {
          isOpen: () => false,
          getChoice: () => false,
          setOpen() {
            throw new Error("Screenshot changed live reading state");
          },
        },
      },
    },
  });
  const button = wrapper.get("[aria-expanded]");
  expect(button.attributes("aria-expanded")).toBe("false");
  for (const [mode, expanded] of [
    ["override-expand", "true"],
    ["override-collapse", "false"],
    ["config", "true"],
    ["preserve", "false"],
  ]) {
    strategy.value = mode;
    await nextTick();
    expect(button.attributes("aria-expanded")).toBe(expanded);
  }
  wrapper.unmount();
});

it("matches a completed method field and keeps script arguments, result labels and indexed calls at tool scope", async () => {
  const toolDisplay = {
    global: { tool: "collapsed" as const },
    agent: {
      tools: {
        "vcp:FileOperator": { methods: { read: "expanded" as const } },
        "vcp:ServerPowerShellExecutor": {
          methods: { pwd: "expanded" as const },
        },
      },
    },
  };
  const parser = new CustomParser();
  const start =
    "<<<[TOOL_REQUEST]>>>\ntool_name:「始」FileOperator「末」,\ncommand:「始」read";
  const nodes = (text: string) => parser.parse(text);
  const wrapper = mount(AstNodeRenderer, {
    props: { nodes: nodes(start) },
    global: {
      provide: { [RICH_TEXT_CONTEXT_KEY]: { toolDisplay: ref(toolDisplay) } },
    },
  });
  const expanded = () =>
    wrapper.get("[aria-expanded]").attributes("aria-expanded");
  expect(expanded()).toBe("false");
  await wrapper.setProps({ nodes: nodes(start + "「末」") });
  expect(expanded()).toBe("true");
  await wrapper.setProps({
    nodes: nodes(
      start + "「末」,\ncommand2:「始」write「末」\n<<<[END_TOOL_REQUEST]>>>"
    ),
  });
  expect(expanded()).toBe("false");
  await wrapper.setProps({
    nodes: nodes(
      start
        .replace("FileOperator", "vcp:ServerPowerShellExecutor")
        .replace("read", "pwd") + "「末」\n<<<[END_TOOL_REQUEST]>>>"
    ),
  });
  expect(expanded()).toBe("false");
  await wrapper.setProps({
    nodes: nodes(
      "[[VCP调用结果信息汇总:\n- 工具名称: FileOperator_read\n- 执行状态: SUCCESS\n- 返回内容: ok\nVCP调用结果结束]]"
    ),
  });
  expect(expanded()).toBe("false");
  wrapper.unmount();
});

it("uses unique registered command aliases and falls back for ambiguous aliases", async () => {
  const method = (name: string, vcpCommand: string) => ({
    name,
    parameters: [],
    returnType: "string",
    protocolConfig: { vcpCommand },
  });
  const catalog = vi.spyOn(toolCatalog, "list").mockReturnValue([
    {
      id: "vcp:Search",
      name: "搜索",
      enabled: true,
      dependencies: [],
      hasContext: false,
      settingsFields: [],
      methods: [
        method("lookup", "search"),
        method("ranked", "find"),
        method("exact", "find"),
      ],
    },
  ]);
  try {
    const wrapper = mount(VcpToolNode, {
      props: {
        ...diary,
        tool_name: "Search",
        command: "search",
        toolDisplay: {
          agent: {
            tools: {
              "vcp:Search": {
                mode: "collapsed",
                methods: {
                  lookup: "expanded",
                  ranked: "expanded",
                  exact: "expanded",
                },
              },
            },
          },
        },
      },
    });
    expect(wrapper.get("[aria-expanded]").attributes("aria-expanded")).toBe(
      "true"
    );
    await wrapper.setProps({ command: "find" });
    expect(wrapper.get("[aria-expanded]").attributes("aria-expanded")).toBe(
      "false"
    );
    wrapper.unmount();
  } finally {
    catalog.mockRestore();
  }
});

it("keeps the failure reason readable in summary mode and the full receipt in details", async () => {
  const wrapper = mount(VcpToolNode, {
    props: {
      ...diary,
      command: "",
      isResult: true,
      closed: true,
      status: "执行失败",
      resultContent: '{"error":{"message":"额度不足"},"trace":"完整回执"}',
      toolDisplay: { global: { failure: "summary" } },
    },
  });
  const button = wrapper.get("[aria-expanded]");
  expect(button.attributes("aria-expanded")).toBe("false");
  expect(button.text()).toContain("额度不足");
  expect(button.text()).not.toContain("完整回执");
  await wrapper.setProps({ toolDisplay: { global: { failure: "collapsed" } } });
  expect(button.text()).not.toContain("额度不足");
  await wrapper.setProps({ toolDisplay: { global: { failure: "expanded" } } });
  expect(button.attributes("aria-expanded")).toBe("true");
  expect(wrapper.get(".vcp-content").text()).toContain("完整回执");
  wrapper.unmount();
});

it("uses a uniquely paired failure summary when the batch transport succeeded", () => {
  const content = [
    "<<<[VCP_TOOL_BATCH_START:2026-12-01T21:08:42.001+08:00]>>>",
    "[[VCP调用结果信息汇总:\n- 工具名称: Search\n- 执行状态: SUCCESS\n- 返回内容: 检索超时\nVCP调用结果结束]]",
    "[本轮工具调用摘要:]Search 调用失败。[本轮工具调用摘要结束]",
    "<<<[VCP_TOOL_BATCH_END:2026-12-01T21:08:42.001+08:00]>>>",
  ].join("\n");
  const wrapper = mount(AstNodeRenderer, {
    props: { nodes: new CustomParser().parse(content) },
    global: { provide: { [RICH_TEXT_CONTEXT_KEY]: { toolDisplay: ref({}) } } },
  });
  expect(wrapper.get("[aria-expanded]").text()).toContain("检索超时");
  expect(wrapper.get("[aria-expanded]").attributes("aria-expanded")).toBe(
    "false"
  );
  wrapper.unmount();
});
