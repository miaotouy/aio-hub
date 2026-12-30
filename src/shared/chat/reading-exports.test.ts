// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { textMessageParts } from "./content";
import { describe, expect, it, vi } from "vitest";
import type { Asset } from "@/types/asset-management";
import type {
  ChatAttachmentTextCommand,
  ChatAttachmentTextResult,
} from "@/shared/runtime/chat-attachment-text";
const attachmentClient = vi.hoisted(() => ({
  read: vi.fn<
    (command: ChatAttachmentTextCommand) => Promise<ChatAttachmentTextResult>
  >(),
  cancel: vi.fn(async () => true),
}));
import type { ChatMessageNode } from "./types/message";
import type { ChatSessionDetail, ChatSessionIndex } from "./session";
import type { MessageRole } from "./types/common";
import { renderSessionMarkdownTree } from "@/shared/chat/session-reading";
import { formatDateTime } from "@/utils/time";
import { createBranchReader } from "@/shared/chat/branch-reading";
const branchReader = (
  resolveAssets?: import("./session-reading").SessionReadingPorts["resolveAssets"]
) =>
  createBranchReader({
    resolveAssets,
    now: () => new Date("2026-11-11T00:00:00Z"),
    formatDateTime,
    getProfileById: () => undefined,
    getUserById: () => undefined,
    getAgentById: () => undefined,
    readAttachmentText: async (assets, modelId, profileId) =>
      (
        await attachmentClient.read({
          requestId: crypto.randomUUID(),
          assetIds: [...new Set(assets.map((a) => a.id))],
          purpose: "export",
          modelId: modelId || undefined,
          profileId: profileId || undefined,
        })
      ).texts,
  });
import { filterSessionExportRoles } from "./export-roles";
import { getBranchExportPath } from "./export-content";

const timestamp = "2026-09-01T08:00:00.000Z";
const root = {
  id: "root",
  parentId: null,
  childrenIds: ["message-0"],
  role: "system",
  content: [],
  status: "complete",
  isEnabled: true,
  timestamp,
  updatedAt: timestamp,
} as ChatMessageNode;
const index = {
  id: "session",
  name: "角色筛选",
  createdAt: timestamp,
  updatedAt: timestamp,
} as ChatSessionIndex;
const detail = {
  id: "session",
  rootNodeId: "root",
  activeLeafId: "root",
  nodes: { root },
  updatedAt: timestamp,
  history: [],
  historyIndex: -1,
} as ChatSessionDetail;

const roles: MessageRole[] = [
  "user",
  "system",
  "assistant",
  "tool",
  "assistant",
];
const roleNodes = roles.map((role, i) => ({
  ...root,
  id: "message-" + i,
  role,
  parentId: i === 0 ? "root" : "message-" + (i - 1),
  childrenIds: i === roles.length - 1 ? [] : ["message-" + (i + 1)],
  content: textMessageParts("content-" + i),
}));
const roleDetail: ChatSessionDetail = {
  ...detail,
  activeLeafId: "message-4",
  history: [
    {
      actionTag: "INITIAL_STATE",
      timestamp: 0,
      context: {},
      isSnapshot: true,
      snapshot: {
        hidden: {
          ...root,
          id: "hidden",
          content: textMessageParts("history-only-content"),
        },
      },
    },
  ],
  historyIndex: 0,
  nodes: {
    root: { ...root, childrenIds: ["message-0"] },
    ...Object.fromEntries(roleNodes.map((node) => [node.id, node])),
  },
};

it("shows mention titles in dialogue exports and preserves the endpoint in a raw backup", async () => {
  const session = structuredClone(roleDetail);
  const marker = "【@营地·k7m2】";
  const mentions = { k7m2: { sessionId: "camp", leafId: "leaf", label: "营地" } };
  session.nodes["message-0"].metadata = { sessionMentions: mentions };
  session.nodes["message-0"].content = textMessageParts("请读" + marker);
  session.nodes["message-2"].content = textMessageParts("根据" + marker);
  const reader = branchReader();
  const dialogue = await reader.exportBranchAsMarkdown(
    index, session, "message-2", false, [], { bodyOnly: true, readingFormat: "text" }
  );
  expect(dialogue).toContain("请读@营地");
  expect(dialogue).toContain("根据@营地");
  const raw = JSON.parse(reader.exportBranchAsRaw(index, session, "message-2"));
  expect(raw.detail.nodes["message-0"].metadata.sessionMentions).toEqual(mentions);
  expect(raw.detail.nodes["message-2"].content[0].text).toBe("根据" + marker);
});

it("仅导出助手时仍保留空正文中的原生调用和参数，工具结果按角色筛选", async () => {
  const session = structuredClone(roleDetail);
  const node = session.nodes["message-2"];
  node.content = [];
  const request = {
    requestId: "one",
    toolName: "文件 / 搜索",
    args: { query: "<tag>```" },
  };
  node.metadata = {
    toolCallFormat: "native",
    toolCallsRequested: [{ ...request, status: "completed" }],
  };
  const options = {
    roles: ["assistant"] as MessageRole[],
    convertHtmlToMarkdown: true,
  };
  const reader = branchReader();
  const branch = await reader.exportBranchAsMarkdown(
    index,
    session,
    "message-4",
    false,
    [],
    options
  );
  const tree = await renderSessionMarkdownTree(index, session, options, {
    formatDateTime,
    getProfileById: () => undefined,
    now: () => new Date(),
  });
  for (const result of [branch, tree]) {
    expect(result).toContain(request.toolName);
    expect(result).toContain(request.args.query);
    expect(result).not.toContain("content-3");
  }
  const json = await reader.exportBranchAsJson(
    index,
    session,
    "message-4",
    false,
    [],
    options
  );
  expect(json.messages[0]).toMatchObject({ toolCallsRequested: [request] });
});

describe("对话正文导出", () => {
  const ports = {
    formatDateTime,
    getProfileById: () => undefined,
    now: () => new Date(),
  };
  const request = `<<<[TOOL_REQUEST]>>>
tool_name:「始」Search「末」
<<<[END_TOOL_REQUEST]>>>`;
  const makeSession = () => {
    const session = structuredClone(roleDetail);
    const call = session.nodes["message-2"];
    call.content = [
      { id: "reason", type: "reasoning", text: "先想一下" },
      ...textMessageParts("  "),
    ];
    call.metadata = {
      toolCallFormat: "native",
      toolCallsRequested: [
        { requestId: "r1", toolName: "Lookup", args: {}, status: "completed" },
      ],
    };
    session.nodes["message-3"].role = "user";
    session.nodes["message-3"].metadata = {
      vcpResponse: { kind: "tool", requestId: "request" },
    };
    session.nodes["message-4"].content = textMessageParts(
      `查到了。\n${request}\n结果如下。`
    );
    return session;
  };
  it.each(["markdown", "text"] as const)(
    "%s 同时保留调用前后的发言和代码示例",
    async (readingFormat) => {
      const session = makeSession();
      const options = { bodyOnly: true, readingFormat };
      const reader = branchReader();
      const tree = await renderSessionMarkdownTree(
        index,
        session,
        options,
        ports
      );
      const branch = await reader.exportBranchAsMarkdown(
        index,
        session,
        "message-4",
        true,
        [roleNodes[0]],
        options
      );
      expect(tree).toBe(branch);
      expect(tree.trim().split(/\n+/)).toEqual([
        "content-0",
        "查到了。",
        "结果如下。",
      ]);
      session.nodes["message-4"].content = textMessageParts(
        "```text\n" + request + "\n```"
      );
      const sample = await reader.exportBranchAsMarkdown(
        index,
        session,
        "message-4",
        false,
        [],
        {
          ...options,
          range: [5, 5],
          includeSpeaker: true,
        }
      );
      expect(sample).toContain("助手");
      expect(sample).toContain(request);
      expect(sample).not.toContain("content-0");
    }
  );
  it("跳过纯调用后重接可见分支，按原始范围筛选且允许空结果", async () => {
    const session = makeSession();
    session.nodes["message-2"].content = textMessageParts(request);
    session.nodes["message-2"].metadata = undefined;
    session.nodes["message-2"].childrenIds.push("other");
    session.nodes.other = {
      ...session.nodes["message-4"],
      id: "other",
      parentId: "message-2",
      content: textMessageParts("另一条回复"),
    };
    const tree = await renderSessionMarkdownTree(
      index,
      session,
      { bodyOnly: true },
      ports
    );
    expect(tree).toMatch(/content-0.*分支 1.*结果如下。.*分支 2.*另一条回复/s);
    expect(
      await branchReader().exportBranchAsMarkdown(
        index,
        session,
        "message-4",
        false,
        [],
        {
          bodyOnly: true,
          range: [2, 4],
        }
      )
    ).toBe("");
  });
  const readBoth = async (
    session: ChatSessionDetail,
    options: import("./session-reading").SessionReadingOptions
  ) =>
    Promise.all([
      renderSessionMarkdownTree(index, session, options, ports),
      branchReader().exportBranchAsMarkdown(
        index,
        session,
        "message-4",
        false,
        [],
        options
      ),
    ]);
  const loop = () => {
    const session = makeSession();
    const calls = ["a", "b"].map((requestId) => ({
      requestId,
      toolName: "文件 / 读取",
      args: { path: "参数样本" },
      status: "completed" as const,
    }));
    session.nodes["message-2"].metadata!.toolCallsRequested = calls;
    const receipt = session.nodes["message-3"];
    receipt.role = "tool";
    receipt.metadata = { toolCalls: calls };
    receipt.content = textMessageParts("结果样本");
    return session;
  };
  it("合并并行原生调用和回执，折叠保留明细，摘要与省略不写入明细", async () => {
    const session = loop();
    const snapshot = structuredClone(session);
    for (const output of await readBoth(session, {
      stepMode: "fold",
      convertHtmlToMarkdown: true,
    })) {
      expect(output.match(/<details>/g)).toHaveLength(1);
      expect(output).toMatch(
        /<summary>读取 × 2<\/summary>.*先想一下.*参数样本.*结果样本.*<\/details>.*查到了。/s
      );
    }
    for (const stepMode of ["summary", "omit"] as const) {
      for (const output of await readBoth(session, { stepMode })) {
        expect(output.includes("〔读取 × 2〕")).toBe(stepMode === "summary");
        expect(output).not.toMatch(/参数样本|结果样本|先想一下|<details>/);
        expect(output).toMatch(/查到了。.*Search.*结果如下。/s);
      }
    }
    for (const output of await readBoth(session, {
      stepMode: "fold",
      readingFormat: "text",
    })) {
      expect(output).toContain("〔读取 × 2〕");
      expect(output).not.toMatch(/<details>|结果样本|参数样本/);
    }
    expect(session).toEqual(snapshot);
  });
  it("按原始范围截取，角色筛选与关闭思考都作用于折叠明细", async () => {
    const session = loop();
    for (const output of await readBoth(session, {
      stepMode: "fold",
      roles: ["assistant"],
      includeReasoning: false,
    })) {
      expect(output).toMatch(/<summary>读取 × 2<\/summary>.*参数样本/s);
      expect(output).not.toMatch(/先想一下|结果样本/);
    }
    const result = await branchReader().exportBranchAsMarkdown(
      index,
      session,
      "message-4",
      false,
      [],
      { stepMode: "fold", range: [4, 4] }
    );
    expect(result).toMatch(/<summary>读取 × 2<\/summary>.*结果样本/s);
    expect(result).not.toMatch(/参数样本|查到了。/);
  });
  it("旧版 VCP 回执与纯文本请求合并，失败和附件保留在外", async () => {
    const session = makeSession();
    const call = session.nodes["message-2"];
    call.content = textMessageParts(request);
    call.metadata = undefined;
    for (const output of await readBoth(session, { stepMode: "summary" })) {
      expect(output).toContain("〔Search〕");
      expect(output).not.toContain("content-3");
    }
    call.attachments = [{ id: "art", name: "作品.png" }] as Asset[];
    session.nodes["message-3"].metadata!.vcpResponse!.toolStatus = "error";
    attachmentClient.read.mockResolvedValueOnce({
      texts: [],
      characterCount: 0,
    });
    for (const output of await readBoth(session, { stepMode: "omit" })) {
      expect(output).toMatch(/作品.png.*content-3/s);
    }
  });
  it("分叉处收束摘要，省略后两个后继按原顺序重接", async () => {
    const session = loop();
    const first = session.nodes["message-3"];
    session.nodes["message-2"].childrenIds.push("second");
    session.nodes.second = {
      ...first,
      id: "second",
      childrenIds: ["end"],
      content: textMessageParts("另一回执"),
    };
    session.nodes.end = {
      ...session.nodes["message-4"],
      id: "end",
      parentId: "second",
      content: textMessageParts("另一回复"),
    };
    const tree = await renderSessionMarkdownTree(
      index,
      session,
      { stepMode: "fold" },
      ports
    );
    expect(tree.match(/<details>/g)).toHaveLength(3);
    expect(tree).toMatch(
      /<\/details>.*路径 1:.*结果样本.*<\/details>.*查到了。.*路径 2:.*另一回执.*<\/details>.*另一回复/s
    );
    const omitted = await renderSessionMarkdownTree(
      index,
      session,
      { stepMode: "omit" },
      ports
    );
    expect(omitted).toMatch(/路径 1:.*查到了。.*路径 2:.*另一回复/s);
    expect(omitted).not.toMatch(/参数样本|结果样本|另一回执/);
  });
  it("隐藏插话仍切断步骤，单独的思考遵循思考开关", async () => {
    const session = loop();
    const question = session.nodes["message-0"];
    const earlier = session.nodes["message-1"];
    question.role = "assistant";
    question.content = [{ id: "thought", type: "reasoning", text: "独立思考" }];
    earlier.role = "user";
    const options = {
      roles: ["assistant", "tool"] as MessageRole[],
      stepMode: "fold" as const,
    };
    for (const output of await readBoth(session, options)) {
      expect(output).toMatch(
        /<summary>思考过程<\/summary>.*独立思考.*<\/details>.*<summary>读取 × 2<\/summary>/s
      );
      expect(output).not.toContain("content-1");
    }
    for (const output of await readBoth(session, {
      ...options,
      includeReasoning: false,
    })) {
      expect(output).not.toMatch(/独立思考|思考过程/);
      expect(output.match(/<details>/g)).toHaveLength(1);
    }
  });
  it("合并后的长会话只在分叉时缩进，折叠标题转义工具名", async () => {
    const session = loop();
    const name = "读取<文件>&";
    for (const call of session.nodes["message-2"].metadata!.toolCallsRequested!)
      call.toolName = name;
    for (const call of session.nodes["message-3"].metadata!.toolCalls!)
      call.toolName = name;
    const output = await renderSessionMarkdownTree(
      index,
      session,
      { stepMode: "fold" },
      ports
    );
    expect(output).toContain("导出条目**: 4 条（含 1 组步骤）");
    expect(output).toContain(
      "\n- <details><summary>读取&lt;文件&gt;&amp; × 2</summary>"
    );
    expect(output).toMatch(/<\/details>\n\n- \*\*助手/);
  });
  it("省略无正文步骤时保留普通消息格式和有正文的调用", async () => {
    const session = makeSession();
    const options = {
      stepMode: "omit" as const,
      roles: ["assistant"] as MessageRole[],
    };
    const tree = await renderSessionMarkdownTree(
      index,
      session,
      options,
      ports
    );
    const branch = await branchReader().exportBranchAsMarkdown(
      index,
      session,
      "message-4",
      false,
      [],
      options
    );
    for (const output of [tree, branch]) {
      expect(output).toContain("1 条");
      expect(output).toContain("Search");
      expect(output).toContain("查到了。");
      expect(output).not.toContain("Lookup");
    }
  });
});

describe("导出消息角色筛选", () => {
  it.each(["markdown", "json", "raw"] as const)(
    "%s 在原消息范围内筛选角色",
    async (format) => {
      const manager = branchReader();
      const options = {
        roles: ["system", "tool"] as MessageRole[],
        range: [2, 4] as [number, number],
        includeAttachments: false,
      };
      let content: string;
      if (format === "markdown") {
        content = await manager.exportBranchAsMarkdown(
          index,
          roleDetail,
          "message-4",
          false,
          [],
          options
        );
        expect(content).toContain("工具");
      } else if (format === "json") {
        const result = await manager.exportBranchAsJson(
          index,
          roleDetail,
          "message-4",
          false,
          [],
          options
        );
        expect(
          result.messages.map((message: { role: string }) => message.role)
        ).toEqual(["system", "tool"]);
        expect(result.messageCount).toBe(2);
        content = JSON.stringify(result);
      } else {
        content = manager.exportBranchAsRaw(
          index,
          roleDetail,
          "message-4",
          options
        );
      }
      expect(content).toContain("content-1");
      expect(content).toContain("content-3");
      for (const i of [0, 2, 4]) expect(content).not.toContain("content-" + i);
    }
  );

  it.each([true, false])(
    "预设消息沿用相同角色筛选（合并：%s）",
    async (mergePresetIntoMessages) => {
      const manager = branchReader();
      const presets = roleNodes.slice(0, 2).map((node) => ({
        ...node,
        content: textMessageParts("preset-" + node.role),
      }));
      const options = {
        roles: ["system"] as MessageRole[],
        mergePresetIntoMessages,
        includeAttachments: false,
      };
      const json = await manager.exportBranchAsJson(
        index,
        roleDetail,
        "message-4",
        true,
        presets,
        options
      );
      const markdown = await manager.exportBranchAsMarkdown(
        index,
        roleDetail,
        "message-4",
        true,
        presets,
        options
      );
      expect(JSON.stringify(json)).toContain("preset-system");
      expect(JSON.stringify(json)).not.toContain("preset-user");
      expect(markdown).toContain("preset-system");
      expect(markdown).not.toContain("preset-user");
    }
  );

  it("管道结果筛选到空集后，保留空结果并避免回退到会话消息", async () => {
    const manager = branchReader();
    const options = {
      roles: ["tool"] as MessageRole[],
      useContextPipeline: true,
      processedMessages: [{ role: "system", content: "pipeline-system" }],
    };
    const json = await manager.exportBranchAsJson(
      index,
      roleDetail,
      "message-4",
      false,
      [],
      options
    );
    const markdown = await manager.exportBranchAsMarkdown(
      index,
      roleDetail,
      "message-4",
      false,
      [],
      options
    );
    expect(json.messages).toEqual([]);
    expect(json.messageCount).toBe(0);
    expect(markdown).toContain("共 0 条处理后消息");
    expect(markdown).not.toContain("content-");
    expect(markdown).not.toContain("pipeline-system");
  });

  it("管道消息按角色保留原内容", async () => {
    const manager = branchReader();
    const options = {
      roles: ["tool"] as MessageRole[],
      useContextPipeline: true,
      processedMessages: [
        { role: "system", content: "pipeline-system" },
        { role: "tool", content: "pipeline-tool" },
      ],
    };
    const json = await manager.exportBranchAsJson(
      index,
      roleDetail,
      "message-4",
      false,
      [],
      options
    );
    const markdown = await manager.exportBranchAsMarkdown(
      index,
      roleDetail,
      "message-4",
      false,
      [],
      options
    );
    expect(json.messages).toEqual([{ role: "tool", content: "pipeline-tool" }]);
    expect(markdown).toContain("pipeline-tool");
    expect(markdown).not.toContain("pipeline-system");
  });

  it("树状导出保留被筛父节点下的匹配消息，并正确标记工具角色", async () => {
    const markdown = await renderSessionMarkdownTree(
      index,
      roleDetail,
      { roles: ["tool"], includeAttachments: false },
      { formatDateTime, getProfileById: () => undefined, now: () => new Date() }
    );
    expect(markdown).toContain("**总消息数**: 1 条");
    expect(markdown).toContain("content-3");
    expect(markdown).toContain("工具");
    for (const i of [0, 1, 2, 4])
      expect(markdown).not.toContain("content-" + i);
  });

  it("结构化会话筛选重接分支与活动节点，且保持源会话数据不变", () => {
    const source = structuredClone(roleDetail);
    const filtered = filterSessionExportRoles(roleDetail, ["assistant"]);
    expect(Object.keys(filtered.nodes)).toEqual([
      "root",
      "message-2",
      "message-4",
    ]);
    expect(filtered.nodes.root.childrenIds).toEqual(["message-2"]);
    expect(filtered.nodes["message-2"].childrenIds).toEqual(["message-4"]);
    expect(filtered.nodes["message-4"].parentId).toBe("message-2");
    expect(filterSessionExportRoles(roleDetail, ["tool"]).activeLeafId).toBe(
      "message-3"
    );
    expect(Object.keys(filterSessionExportRoles(roleDetail, []).nodes)).toEqual(
      ["root"]
    );
    expect(filtered.history).toEqual([]);
    expect(filtered.historyIndex).toBe(-1);
    expect(JSON.stringify(filtered)).not.toContain("history-only-content");
    expect(roleDetail).toEqual(source);
  });
});

describe("后台附件文本导出", () => {
  const attached = {
    ...roleNodes[0],
    id: "attached",
    parentId: "root",
    childrenIds: [],
    content: textMessageParts("Body【file::material】"),
    attachments: [
      { id: "material", name: "m.txt", path: "private/path" },
      { id: "extra", name: "e.txt", path: "another/private/path" },
    ] as Asset[],
  };
  const saved = {
    ...detail,
    activeLeafId: attached.id,
    nodes: { root: { ...root, childrenIds: [attached.id] }, attached },
  };
  it("keeps names, plain attachments and virtual attachments literal in TXT exports", async () => {
    const attachmentText = "*literal* <token>KEEP</token>\n\n\nlast";
    const virtualText = "<style>literal CSS</style>\n**plain stars**";
    const conversation = structuredClone(saved);
    conversation.nodes.attached.content = textMessageParts(
      "<p>Body</p>【file::material】"
    );
    conversation.nodes.attached.attachments![0].name = "config<env>.txt";
    conversation.nodes.attached.virtualAttachments = [
      { id: "v", kind: "text", title: "<tag>title</tag>", text: virtualText },
    ];
    const namedIndex = { ...index, name: "*literal* <tag>session</tag>" };
    attachmentClient.read.mockReset();
    attachmentClient.read.mockResolvedValue({
      characterCount: attachmentText.length,
      texts: [{ assetId: "material", content: attachmentText }],
    });
    const options = {
      readingFormat: "text" as const,
      includeAttachments: true,
    };
    const branch = await branchReader().exportBranchAsMarkdown(
      namedIndex,
      conversation,
      attached.id,
      false,
      [],
      options
    );
    expect(branch).toContain(attachmentText);
    const tree = await renderSessionMarkdownTree(
      namedIndex,
      conversation,
      options,
      {
        now: () => new Date(timestamp),
        formatDateTime,
        getProfileById: () => undefined,
      }
    );
    for (const result of [branch, tree]) {
      expect(result).toContain(namedIndex.name);
      expect(result).toContain("config<env>.txt");
      expect(result).toContain("[文本附件: <tag>title</tag>]");
      expect(result).toContain("<style>literal CSS</style>");
      expect(result).toContain("**plain stars**");
      expect(result).toContain("Body");
      expect(result).not.toContain("<p>Body</p>");
    }
    const preset = {
      ...attached,
      name: "preset<tag>name</tag>",
      content: textMessageParts("<p>Preset body</p>"),
      virtualAttachments: conversation.nodes.attached.virtualAttachments,
    };
    const separated = await branchReader().exportBranchAsMarkdown(
      namedIndex,
      conversation,
      attached.id,
      true,
      [preset],
      { ...options, mergePresetIntoMessages: false }
    );
    expect(separated).toContain("preset<tag>name</tag>");
    expect(separated).toContain(virtualText);
    expect(separated).toContain("Preset body");
  });
  it("uses identity-only text reads, replaces each placeholder once, and appends unclaimed text", async () => {
    attachmentClient.read.mockReset();
    attachmentClient.read.mockResolvedValue({
      characterCount: 12,
      texts: [
        { assetId: "material", content: "Saved material 😀" },
        { assetId: "extra", content: "Unclaimed material" },
      ],
    });
    const manager = branchReader();
    const content = await manager.exportBranchAsMarkdown(
      index,
      saved,
      attached.id,
      false,
      [],
      { includeAttachments: true }
    );
    expect(attachmentClient.read).toHaveBeenCalledWith({
      requestId: expect.any(String),
      assetIds: ["material", "extra"],
      purpose: "export",
      modelId: undefined,
      profileId: undefined,
    });
    expect(content.match(/Saved material 😀/g)).toHaveLength(1);
    expect(content.match(/Unclaimed material/g)).toHaveLength(1);
    expect(content).not.toContain("【file::material】");
    {
      attachmentClient.read.mockClear();
      const without = await manager.exportBranchAsMarkdown(
        index,
        saved,
        attached.id,
        false,
        [],
        { includeAttachments: false }
      );
      expect(attachmentClient.read).not.toHaveBeenCalled();
      expect(without).toContain("Body【file::material】");
    }
  });
  it("reports unavailable material instead of producing a partial export", async () => {
    const failure = new Error("附件已删除，请在资产库检查文件");
    attachmentClient.read.mockRejectedValue(failure);
    const manager = branchReader();
    const pending = manager.exportBranchAsMarkdown(
      index,
      saved,
      attached.id,
      false,
      [],
      { includeAttachments: true }
    );
    await expect(pending).rejects.toBe(failure);
  });
  it("rejects late attachment results after the preview signal is canceled", async () => {
    attachmentClient.read.mockReset();
    attachmentClient.cancel.mockClear();
    let release!: (value: ChatAttachmentTextResult) => void;
    attachmentClient.read.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        })
    );
    const abort = new AbortController();
    const manager = branchReader();
    const result = manager.exportBranchAsMarkdown(
      index,
      saved,
      attached.id,
      false,
      [],
      { includeAttachments: true, signal: abort.signal }
    );
    const rejected = expect(result).rejects.toMatchObject({
      name: "AbortError",
    });
    await vi.waitFor(() =>
      expect(attachmentClient.read).toHaveBeenCalledOnce()
    );
    abort.abort();
    release({
      characterCount: 11,
      texts: [{ assetId: "material", content: "Late result" }],
    });
    await rejected;
  });
});

it("keeps thinking between body blocks in Markdown and reading JSON", async () => {
  const content = [
    { id: "first", type: "text" as const, text: "Body before" },
    { id: "thought", type: "reasoning" as const, text: "Consider this" },
    { id: "last", type: "text" as const, text: "Body after" },
  ];
  const conversation = structuredClone(roleDetail);
  conversation.nodes["message-2"].content = content;
  const branch = branchReader();
  const options = { roles: ["assistant" as const], includeAttachments: false };
  const markdown = await branch.exportBranchAsMarkdown(
    index,
    conversation,
    "message-4",
    false,
    [],
    options
  );
  const tree = await renderSessionMarkdownTree(index, conversation, options, {
    now: () => new Date(timestamp),
    formatDateTime,
    getProfileById: () => undefined,
  });
  for (const readable of [markdown, tree])
    expect(readable).toMatch(
      /Body before[\s\S]*?\*\*思考\*\*[\s\S]*?Consider this[\s\S]*?Body after/
    );
  const json = await branch.exportBranchAsJson(
    index,
    conversation,
    "message-4",
    false,
    [],
    options
  );
  expect(json.messages[0].content).toEqual(content);
});

it("omits thinking from branch, preset, tree and raw exports while preserving body order and saved data", async () => {
  const conversation = structuredClone(roleDetail);
  const node = conversation.nodes["message-2"];
  node.content = [
    { id: "before", type: "text", text: "Before" },
    { id: "thinking", type: "reasoning", text: "Private thought" },
    { id: "after", type: "text", text: "After" },
  ];
  node.metadata = {
    hostedVcpBatches: [{ afterParts: 2, calls: [], receiptChars: 0 }],
    reasoningArtifacts: [
      {
        provider: "test",
        kind: "test",
        replayPolicy: "always",
        payload: "Private thought",
      },
    ],
  };
  const original = structuredClone(conversation);
  const options = {
    includeReasoning: false,
    includeAttachments: false,
    mergePresetIntoMessages: false,
  };
  const reader = branchReader();
  const markdown = await reader.exportBranchAsMarkdown(
    index,
    conversation,
    "message-4",
    true,
    [node],
    options
  );
  const json = await reader.exportBranchAsJson(
    index,
    conversation,
    "message-4",
    true,
    [node],
    options
  );
  const raw = reader.exportBranchAsRaw(
    index,
    conversation,
    "message-4",
    options
  );
  const tree = await renderSessionMarkdownTree(index, conversation, options, {
    now: () => new Date(timestamp),
    formatDateTime,
    getProfileById: () => undefined,
  });
  for (const output of [markdown, JSON.stringify(json), raw, tree]) {
    expect(output).toContain("Before");
    expect(output).toContain("After");
    expect(output).not.toContain("Private thought");
  }
  expect(
    json.messages[2].content.map((part: { text: string }) => part.text)
  ).toEqual(["Before", "After"]);
  expect(json.presetMessages[0].content).toEqual(json.messages[2].content);
  expect(
    JSON.parse(raw).detail.nodes["message-2"].metadata.hostedVcpBatches[0]
      .afterParts
  ).toBe(1);
  expect(conversation).toEqual(original);
});

it("applies the reasoning preference to pipeline text and structured content", async () => {
  const reader = branchReader();
  for (const includeReasoning of [true, false]) {
    const options = {
      includeReasoning,
      useContextPipeline: true,
      processedMessages: [
        {
          role: "assistant",
          content: [
            { type: "text", text: "Answer" },
            { type: "reasoning", text: "Block thought" },
          ],
          reasoningContent: "Block thought",
        },
        {
          role: "assistant",
          content: "Answer in a string",
          reasoningContent: "Field thought",
        },
      ],
    };
    const json = await reader.exportBranchAsJson(
      index,
      roleDetail,
      "message-4",
      false,
      [],
      options
    );
    const markdown = await reader.exportBranchAsMarkdown(
      index,
      roleDetail,
      "message-4",
      false,
      [],
      options
    );
    for (const output of [JSON.stringify(json), markdown]) {
      expect(output).toContain("Answer");
      expect(output.includes("Block thought")).toBe(includeReasoning);
      expect(output.includes("Field thought")).toBe(includeReasoning);
    }
  }
});

it("converts pipeline reading content while preserving interleaved reasoning", async () => {
  const markdown = await branchReader().exportBranchAsMarkdown(
    index,
    roleDetail,
    "message-4",
    false,
    [],
    {
      convertHtmlToMarkdown: true,
      useContextPipeline: true,
      processedMessages: [
        {
          role: "assistant",
          content: [
            { type: "text", text: "<div>Before" },
            { type: "reasoning", text: "<p>Thought</p>" },
            { type: "text", text: "After</div>" },
          ],
        },
        {
          role: "assistant",
          content: "<p>Answer</p>",
          reasoningContent: "<p>Field thought</p>",
        },
      ],
    }
  );
  expect(markdown.indexOf("Before")).toBeLessThan(markdown.indexOf("Thought"));
  expect(markdown.indexOf("Thought")).toBeLessThan(markdown.indexOf("After"));
  expect(markdown).toContain("**思考**\n\nField thought");
  expect(markdown).toContain("Answer");
});

it("uses visible message numbering after compression for the selector and reading exports", async () => {
  const conversation = structuredClone(roleDetail);
  conversation.nodes["message-3"].metadata = {
    isCompressionNode: true,
    compressedNodeIds: ["message-0", "message-1", "message-2"],
  };
  const path = getBranchExportPath(conversation, "message-4");
  expect(path.map((node) => node.id)).toEqual(["message-3", "message-4"]);
  expect(getBranchExportPath(conversation, "message-4", true)).toHaveLength(5);
  const options = {
    range: [2, 2] as [number, number],
    includeAttachments: false,
  };
  const reader = branchReader();
  const json = await reader.exportBranchAsJson(
    index,
    conversation,
    "message-4",
    false,
    [],
    options
  );
  const markdown = await reader.exportBranchAsMarkdown(
    index,
    conversation,
    "message-4",
    false,
    [],
    options
  );
  expect(json.messages.map((node: ChatMessageNode) => node.content)).toEqual([
    path[1].content,
  ]);
  expect(markdown).toContain("content-4");
  expect(markdown).not.toContain("content-3");
});

it("按原作者解析管道合并后重复的 self 地址", async () => {
  const ref = "agent-asset://self/setting/标准立绘";
  const reader = branchReader((text, metadata) =>
    text.replace(ref, metadata?.agentId ?? "missing")
  );
  const sources = ["甲", "乙"].map((agentId, i) => ({
    role: "assistant",
    sourceType: "session_history",
    sourceId: `reply-${i}`,
    content: `![立绘](${ref})`,
    metadata: { agentId },
  }));
  const nodes = Object.fromEntries(
    sources.map((s) => [
      s.sourceId,
      { ...root, id: s.sourceId, metadata: s.metadata },
    ])
  );
  const output = await reader.exportBranchAsMarkdown(
    index,
    { ...detail, nodes },
    "reply-1",
    false,
    [],
    {
      useContextPipeline: true,
      processedMessages: [
        {
          role: "assistant",
          sourceType: "merged",
          _mergedSources: sources,
          content: sources.map((s) => s.content).join("\n"),
        },
      ],
    }
  );
  expect(output).toContain("![立绘](甲)\n![立绘](乙)");
});
