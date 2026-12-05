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

import {
  getMessageText,
  textMessageParts,
} from "../../../../../shared/chat/content";
import { describe, expect, it, vi } from "vitest";
import { sessionLoader } from "../session-loader";
import { createSessionLoader } from "@/backend/chat/pipeline/processors/session-loader";
import { createMessageFormatters } from "@/backend/chat/pipeline/processors/message-format-processors";
import { VcpStreamSegmenter } from "../../../../../shared/chat/tool-calling/vcp-stream-segmenter";
import { wrapToolResultBatch } from "@/utils/vcpToolBatch";
import type { LlmResponseChunk } from "@aiohub/llm-core";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import type { ChatSessionDetail } from "@/shared/chat/session";
import type { PipelineContext } from "@/shared/chat/pipeline/types";

vi.mock("../../context-utils/token-calculator", () => ({
  getContextTokenCalculator: () => ({
    calculateTokens: async (text: string) => ({ count: text.length }),
  }),
}));

vi.mock("@/utils/logger", () => ({
  createModuleLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));

const node = (
  id: string,
  parentId: string | null,
  role: ChatMessageNode["role"],
  content: string,
  childrenIds: string[] = []
): ChatMessageNode => ({
  id,
  parentId,
  childrenIds,
  role,
  content: textMessageParts(content, "legacy-text"),
  status: "complete",
});

const createContext = (
  session: ChatSessionDetail,
  sharedData = new Map<string, any>()
): PipelineContext =>
  ({
    messages: [],
    index: {
      id: session.id,
      name: "Test session",
      messageCount: 0,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
    detail: session,
    agentConfig: {},
    settings: { transcription: { enabled: false } },
    timestamp: Date.now(),
    sharedData,
    logs: [],
  }) as unknown as PipelineContext;

describe("sessionLoader", () => {
  it("preserves nested configured thinking verbatim when compressing HTML history", async () => {
    const thought = '<analysis mode="raw">secret <b>raw</b>\nline</analysis>';
    const original = `<div style="padding:12px">${thought}<p>body</p></div>`;
    const context = createContext({
      id: "nested-think",
      rootNodeId: "root",
      activeLeafId: "old",
      nodes: {
        root: node("root", null, "system", ""),
        old: node("old", "root", "assistant", original),
      },
    } as unknown as ChatSessionDetail);
    context.agentConfig.llmThinkRules = [
      { kind: "xml_tag", tagName: "analysis" },
    ] as never;
    context.settings.contextOptimization = {
      convertHtmlToMd: true,
      htmlToMdLastMessages: 0,
    };
    await sessionLoader.execute(context);
    expect(context.messages[0].content).toContain(thought);
    expect(context.messages[0].content).toContain("body");
    expect(context.messages[0].content).not.toBe(original);
  });
  it("rechecks target model token cost before adopting a cached conversion", async () => {
    const original = '<div style="padding:12px">正文</div>';
    const session = {
      id: "cost",
      rootNodeId: "root",
      activeLeafId: "old",
      nodes: {
        root: node("root", null, "system", ""),
        old: node("old", "root", "assistant", original),
      },
    } as unknown as ChatSessionDetail;
    const loader = createSessionLoader({
      logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      getContextTokenCalculator: () =>
        ({
          calculateTokens: async (text: string, modelId: string) => ({
            count:
              modelId === "cheaper"
                ? text === original
                  ? 20
                  : 2
                : text === original
                  ? 2
                  : 20,
          }),
        }) as never,
    });
    const context = createContext(session);
    context.settings.contextOptimization = {
      convertHtmlToMd: true,
      htmlToMdLastMessages: 0,
    };
    context.agentConfig.modelId = "cheaper";
    await loader.execute(context);
    expect(context.messages[0].content).toBe("正文");
    context.agentConfig.modelId = "costlier";
    await loader.execute(context);
    expect(context.messages[0].content).toBe(original);
  });
  it.each(["legacy", "batch"])(
    "preserves %s tool data and original role through HTML compatibility and cached history loading",
    async (format) => {
      const payload =
        "<script>diagnostic</script>\n<<<[TOOL_REQUEST]>>>\nquoted\n<<<[END_TOOL_REQUEST]>>>";
      const legacy = `[[AIO工具调用结果信息汇总:\n${payload}\nAIO工具调用结果结束]]`;
      const result = format === "batch" ? wrapToolResultBatch(legacy) : legacy;
      const root = node("root", null, "system", "root");
      const tool = node(
        "tool",
        "root",
        "tool",
        `<p>before</p>\n${result}\n<p>after</p>`
      );
      const latest = node("latest", "tool", "user", "continue");
      const session = {
        id: "tool-history",
        activeLeafId: "latest",
        nodes: { root, tool, latest },
      } as unknown as ChatSessionDetail;
      const build = async () => {
        const ctx = createContext(session);
        ctx.settings.contextOptimization = {
          convertHtmlToMd: true,
          htmlToMdLastMessages: 1,
        };
        await sessionLoader.execute(ctx);
        return ctx.messages[0];
      };
      const first = await build();
      expect(first).toMatchObject({
        role: "user",
        _historyRole: "tool",
        sourceId: "tool",
      });
      expect(first.content).toContain(`before${result}after`);
      expect(await build()).toEqual(first);
    }
  );

  it.each([
    ["receipt", "asset"],
    ["image", "asset"],
    ["audio", "asset"],
    ["video", "asset"],
    ["image", "local"],
    ["audio", "local"],
    ["video", "local"],
  ] as const)(
    "replays the active branch's %s %s media after its native tool result",
    async (kind, source) => {
      const target = {
        adapterId: "openai-chat-completions" as const,
        profileId: "profile",
        modelId: "model",
      };
      const root = node("root", null, "system", "");
      const call = node("call", "root", "assistant", "");
      const receipt = (id: string) => ({
        ...node(id, "call", "tool", id),
        localMedia: [
          {
            id,
            type: kind === "receipt" ? ("image" as const) : kind,
            mimeType:
              kind === "audio"
                ? "audio/wav"
                : kind === "video"
                  ? "video/mp4"
                  : "image/png",
            name: id,
            size: 1,
            path: id,
            ...(source === "asset"
              ? { assetPath: id }
              : { approvalGranted: true }),
            ...(kind === "receipt"
              ? { agentImageResult: "receipt" as const }
              : kind === "image"
                ? { agentImageResult: "inspect" as const }
                : {}),
          },
        ],
        metadata: {
          nativeToolExchange: {
            target,
            display: { assistant: "", result: id },
            messages: [
              { role: "assistant" as const, content: "" },
              { role: "tool" as const, content: id },
            ],
          },
        },
      });
      const chosen = receipt("chosen"),
        other = receipt("other");
      const ctx = createContext({
        id: "s",
        activeLeafId: "chosen",
        nodes: { root, call, chosen, other },
      } as unknown as ChatSessionDetail);
      Object.assign(ctx, {
        nativeToolTurn: { target },
      });
      await sessionLoader.execute(ctx);
      expect(
        ctx.messages.flatMap(
          (m) => m._mediaReferences?.map((ref) => ref.id) ?? []
        )
      ).toEqual(source === "asset" ? ["chosen"] : []);
      expect(
        ctx.messages[0]._attachments?.map((asset) => asset.id) ?? []
      ).toEqual(kind === "receipt" ? [] : ["chosen"]);
      expect(ctx.messages[0].nativeToolExchange?.messages).toEqual(
        chosen.metadata.nativeToolExchange.messages
      );
      expect(
        ctx.messages[0].nativeToolExchange?.appendAttachments ?? false
      ).toBe(kind !== "receipt");
      if (source === "local")
        expect(ctx.messages[0]._attachments?.[0].source).toEqual({
          kind: "local-file",
          path: "chosen",
          approvalGranted: true,
        });
    }
  );
  it.each([
    "<think>**raw <x>value</x> &amp;**</think>",
    "<guguthink>open <x>value</x>",
  ])("repeated HTML conversion preserves think blocks: %s", async (block) => {
    const source = "<p>body</p>" + block;
    const nodes = {
      root: node("root", null, "system", "root"),
      old: node("old", "root", "assistant", source),
      latest: node("latest", "old", "user", "<b>recent</b>"),
    };
    const session = {
      id: "html",
      nodes,
      rootNodeId: "root",
      activeLeafId: "latest",
      updatedAt: "2026-10-28",
      history: [],
      historyIndex: -1,
    } satisfies ChatSessionDetail;
    const build = async () => {
      const ctx = createContext(session);
      ctx.settings.contextOptimization = {
        convertHtmlToMd: true,
        htmlToMdLastMessages: 1,
      };
      await sessionLoader.execute(ctx);
      return ctx;
    };
    const first = await build();
    const repeated = await build();
    expect(first.messages[0].content).toContain(block);
    expect(repeated.messages[0].content).toBe(first.messages[0].content);
    expect(repeated.messages[1].content).toBe("<b>recent</b>");
    nodes.old.content = textMessageParts("<p>changed</p>");
    const changed = await build();
    expect(changed.messages[0].content).toBe("changed");
  });

  it("HTML reuse respects think configuration, conversion eligibility and current metadata", async () => {
    const source = "<analysis>keep <b>raw</b></analysis><p>body</p>";
    const nodes = {
      root: node("root", null, "system", "root"),
      old: node("old", "root", "assistant", source),
      latest: node("latest", "old", "user", "latest"),
    };
    const session = {
      id: "html-config",
      nodes,
      rootNodeId: "root",
      activeLeafId: "latest",
      updatedAt: "2026-10-28",
      history: [],
      historyIndex: -1,
    } satisfies ChatSessionDetail;
    const build = async (custom: boolean, enabled = true, recent = 1) => {
      const ctx = createContext(session);
      ctx.settings.contextOptimization = {
        convertHtmlToMd: enabled,
        htmlToMdLastMessages: recent,
      };
      ctx.agentConfig.llmThinkRules = custom
        ? [
            {
              id: "custom",
              kind: "xml_tag",
              tagName: "analysis",
              displayName: "Analysis",
            },
          ]
        : [];
      await sessionLoader.execute(ctx);
      return ctx;
    };
    const plain = await build(false);
    expect(plain.messages[0].content).toContain("**raw**");
    const protectedResult = await build(true);
    expect(protectedResult.messages[0].content).toContain(
      "<analysis>keep <b>raw</b></analysis>"
    );
    nodes.old.metadata = { modelId: "updated" };
    const repeated = await build(true);
    expect(repeated.messages[0].metadata).toEqual({ modelId: "updated" });
    expect(repeated.messages[0].content).toBe(
      protectedResult.messages[0].content
    );
    expect((await build(true, false)).messages[0].content).toBe(source);
    expect((await build(true, true, 2)).messages[0].content).toBe(source);
  });

  it("keeps branch order and applies compression only after its summary is reached", async () => {
    const nodes = {
      root: node("root", null, "system", "root"),
      u: node("u", "root", "user", "question"),
      a: node("a", "u", "assistant", "answer"),
      summary: node("summary", "a", "assistant", "compressed"),
      next: node("next", "summary", "user", "next"),
      sibling: node("sibling", "a", "user", "other branch"),
    };
    nodes.summary.metadata = {
      isCompressionNode: true,
      compressedNodeIds: ["u", "a"],
    };
    const session = {
      id: "compressed",
      nodes,
      rootNodeId: "root",
      activeLeafId: "next",
      updatedAt: "2026-10-28",
      history: [],
      historyIndex: -1,
    } satisfies ChatSessionDetail;
    const current = createContext(session);
    await sessionLoader.execute(current);
    expect(current.messages.map((m) => m.sourceId)).toEqual([
      "summary",
      "next",
    ]);
    const before = createContext(
      session,
      new Map([["contextPreviewTargetNodeId", "a"]])
    );
    await sessionLoader.execute(before);
    expect(before.messages.map((m) => m.sourceId)).toEqual(["u", "a"]);
  });

  it.each(["system", "user", "assistant"] as const)(
    "keeps %s summary boundaries through role conversion and merging",
    async (role) => {
      const content = [
        "Earlier context",
        "```ts",
        "const value = 1;",
        "```",
        "````",
      ].join("\n");
      const nodes = {
        root: node("root", null, "system", "root"),
        old: node("old", "root", "user", "old question"),
        summary: node("summary", "old", role, content),
        next: node(
          "next",
          "summary",
          role === "assistant" ? "assistant" : "user",
          "latest message"
        ),
      };
      nodes.summary.metadata = {
        isCompressionNode: true,
        compressedNodeIds: ["old"],
      };
      const context = createContext({
        id: "summary-boundaries",
        nodes,
        rootNodeId: "root",
        activeLeafId: "next",
        updatedAt: "2026-11-15",
        history: [],
        historyIndex: -1,
      });
      const { handleConvertSystemToUser, handleMergeConsecutiveRoles } =
        createMessageFormatters({
          logger: {
            debug: vi.fn(),
            info: vi.fn(),
            warn: vi.fn(),
            error: vi.fn(),
          },
          getContextTokenCalculator: vi.fn(),
        });

      await sessionLoader.execute(context);

      const framed = "\n[上下文摘要]\n`````\n" + content + "\n`````\n";
      expect(context.messages.map((message) => message.content)).toEqual([
        framed,
        "latest message",
      ]);
      const separator = "\n\n---\n\n";
      const merged = handleMergeConsecutiveRoles(
        handleConvertSystemToUser(context.messages),
        separator
      );
      expect(merged).toMatchObject([
        {
          role: role === "assistant" ? "assistant" : "user",
          content: framed + separator + "latest message",
        },
      ]);
      expect(getMessageText(nodes.summary)).toBe(content);
      await sessionLoader.execute(context);
      expect(context.messages[0].content).toBe(framed);
    }
  );

  it("frames summaries after HTML conversion on fresh and cached builds", async () => {
    const nodes = {
      root: node("root", null, "system", "root"),
      summary: node("summary", "root", "user", "<p>Earlier <b>context</b></p>"),
      next: node("next", "summary", "user", "latest message"),
    };
    nodes.summary.metadata = { isCompressionNode: true, compressedNodeIds: [] };
    const context = createContext({
      id: "html-summary-boundaries",
      nodes,
      rootNodeId: "root",
      activeLeafId: "next",
      updatedAt: "2026-11-15",
      history: [],
      historyIndex: -1,
    });
    context.settings.contextOptimization = {
      convertHtmlToMd: true,
      htmlToMdLastMessages: 1,
    };
    const expected = "\n[上下文摘要]\n```\nEarlier **context**\n```\n";

    await sessionLoader.execute(context);
    expect(context.messages[0].content).toBe(expected);
    await sessionLoader.execute(context);
    expect(context.messages[0].content).toBe(expected);
    expect(getMessageText(nodes.summary)).toBe("<p>Earlier <b>context</b></p>");
  });

  it("loads preview history only up to the requested target node", async () => {
    const nodes = {
      root: node("root", null, "system", "root", ["u1"]),
      u1: node("u1", "root", "user", "first user", ["a1"]),
      a1: node("a1", "u1", "assistant", "first assistant", ["u2"]),
      u2: node("u2", "a1", "user", "second user", ["a2"]),
      a2: node("a2", "u2", "assistant", "second assistant"),
    };
    const session: ChatSessionDetail = {
      id: "session-1",
      updatedAt: "2026-01-01T00:00:00.000Z",
      nodes,
      rootNodeId: "root",
      activeLeafId: "a2",
      history: [],
      historyIndex: -1,
    };
    const context = createContext(
      session,
      new Map([["contextPreviewTargetNodeId", "u1"]])
    );

    await sessionLoader.execute(context);

    expect(context.messages.map((message) => message.sourceId)).toEqual(["u1"]);
    expect(context.messages[0]).toMatchObject({
      role: "user",
      content: "first user",
    });
  });
  it.each([false, true])(
    "keeps older VCP segments separate for VCP target=%s",
    async (isVcpTextChannel) => {
      const nodes = {
        root: node("root", null, "system", "root", ["u"]),
        u: node("u", "root", "user", "question", ["a1"]),
        a1: node("a1", "u", "assistant", "tool request", ["t"]),
        t: node("t", "a1", "tool", "tool result", ["a2"]),
        a2: node("a2", "t", "assistant", "answer"),
      };
      nodes.t.metadata = { vcpResponse: { requestId: "a1", kind: "tool" } };
      nodes.a1.metadata = {
        vcpResponse: { requestId: "a1", kind: "assistant" },
      };
      nodes.a1.content.unshift({
        id: "legacy-reasoning",
        type: "reasoning",
        text: "intermediate thought",
      });
      nodes.a2.content.unshift({
        id: "legacy-reasoning",
        type: "reasoning",
        text: "final thought",
      });
      nodes.a2.metadata = {
        vcpResponse: { requestId: "a1", kind: "assistant" },
      };
      const context = createContext({
        id: "vcp",
        nodes,
        rootNodeId: "root",
        activeLeafId: "a2",
        history: [],
        historyIndex: -1,
      } as unknown as ChatSessionDetail);
      Object.assign(context, { isVcpTextChannel });
      context.agentConfig!.toolCallConfig = {
        convertToolRoleToUser: false,
      } as any;
      await sessionLoader.execute(context);
      expect(
        context.messages.map((message) => [message.role, message.content])
      ).toEqual([
        ["user", "question"],
        [
          "assistant",
          [
            {
              id: "legacy-reasoning",
              type: "reasoning",
              text: "intermediate thought",
            },
            { id: "legacy-text", type: "text", text: "tool request" },
          ],
        ],
        ["user", "tool result"],
        ["assistant", "answer"],
      ]);
      expect(context.messages[1].reasoningContent).toBe("intermediate thought");
      expect(context.messages[3].reasoningContent).toBeUndefined();
    }
  );
  it("retains ordered thinking for tool-dependent history and skips HTML conversion when native replay is present", async () => {
    const nodes = {
      root: node("root", null, "system", "", ["a"]),
      a: node("a", "root", "assistant", "", ["next"]),
      next: node("next", "a", "assistant", ""),
    };
    const content = [
      { id: "a", type: "text" as const, text: "<p>look" },
      { id: "thought", type: "reasoning" as const, text: "decide" },
      { id: "b", type: "text" as const, text: "up</p>" },
    ];
    nodes.a.content = content;
    nodes.a.metadata = {
      toolCallsRequested: [{ requestId: "call" }],
    } as typeof nodes.a.metadata;
    const artifact = {
      provider: "gemini",
      kind: "model.parts",
      replayPolicy: "always" as const,
      payload: { parts: [{ thoughtSignature: "sig" }] },
    };
    nodes.next.metadata = { reasoningArtifacts: [artifact] };
    const ctx = createContext({
      id: "history",
      nodes,
      rootNodeId: "root",
      activeLeafId: "next",
      history: [],
      historyIndex: -1,
    } as unknown as ChatSessionDetail);
    ctx.settings.contextOptimization = {
      ...ctx.settings.contextOptimization,
      convertHtmlToMd: true,
      htmlToMdLastMessages: 0,
    };
    await sessionLoader.execute(ctx);
    expect(ctx.messages.map(({ content }) => content)).toEqual([content, []]);
    expect(ctx.messages[1].reasoningArtifacts).toEqual([artifact]);
  });
  it("replays tool local media references as user media even when text tools keep their role", async () => {
    const nodes = {
      u: node("u", null, "user", "read photo", ["t"]),
      t: node("t", "u", "tool", "read succeeded", ["a"]),
      a: node("a", "t", "assistant", "answer"),
    };
    nodes.t.localMedia = [
      {
        id: "photo",
        type: "image",
        name: "photo.png",
        mimeType: "image/png",
        path: "C:/media/photo.png",
        size: 3,
      },
    ];
    const context = createContext({
      id: "media",
      updatedAt: "2026-10-19T00:00:00Z",
      nodes,
      rootNodeId: "u",
      activeLeafId: "a",
      history: [],
      historyIndex: -1,
    } as ChatSessionDetail);
    context.agentConfig!.toolCallConfig = {
      convertToolRoleToUser: false,
    } as any;
    await sessionLoader.execute(context);
    expect(
      context.messages.find((message) => message.sourceId === "t")
    ).toMatchObject({
      role: "user",
      content: "read succeeded",
      _attachments: [
        {
          type: "image",
          source: { kind: "local-file", path: "C:/media/photo.png" },
        },
      ],
    });
  });
});

it("loads attachment-only user messages and pending text materials without changing their text", async () => {
  const user = node("user", "root", "user", "");
  user.virtualAttachments = [
    { id: "text", kind: "text", title: "材料", text: "  {{literal}}\r\n😀 " },
  ];
  const session = {
    id: "text-only",
    nodes: { root: node("root", null, "system", ""), user },
    rootNodeId: "root",
    activeLeafId: "user",
    updatedAt: "2026-10-30",
    history: [],
    historyIndex: -1,
  } satisfies ChatSessionDetail;
  const context = createContext(
    session,
    new Map([
      [
        "pendingInput",
        { text: "", virtualAttachments: user.virtualAttachments },
      ],
    ])
  );
  await sessionLoader.execute(context);
  expect(context.messages).toHaveLength(2);
  for (const message of context.messages) {
    expect(message._attachments?.[0].source).toEqual({
      kind: "message-text",
      text: user.virtualAttachments[0].text,
    });
  }
});

// Protects send/preview projection: newly captured server framing survives a
// split-store-load round trip, while the UI tree and non-VCP histories stay intact.
describe("VCP history send projection", () => {
  const mark = (
    message: ChatMessageNode,
    requestId: string,
    prefix = "",
    suffix = ""
  ) => {
    message.metadata = {
      vcpResponse: {
        requestId,
        kind: message.role === "tool" ? "tool" : "assistant",
        contextReplay: { prefix, suffix },
      },
    };
    return message;
  };
  const session = (nodes: Record<string, ChatMessageNode>, leaf: string) =>
    ({
      id: "vcp-replay",
      nodes,
      rootNodeId: "root",
      activeLeafId: leaf,
      history: [],
      historyIndex: -1,
      updatedAt: "2026-11-03",
    }) satisfies ChatSessionDetail;

  it.each(["batch", "legacy"])(
    "restores exact %s stream text only for the VCP target",
    async (format) => {
      const body = "result quotes <<<[END_ROLE_DIVIDE_USER]>>> and 😀\r\n";
      const stamp = "2026-11-03T12:00:00.000+08:00";
      const tool =
        format === "batch"
          ? `\n<<<[ROLE_DIVIDE_USER]>>>\n<<<[VCP_TOOL_BATCH_START:${stamp}]>>>\n${body}<<<[VCP_TOOL_BATCH_END:${stamp}]>>>\n<<<[END_ROLE_DIVIDE_USER]>>>\n`
          : body;
      const chunks: LlmResponseChunk[] = [
        { responseId: "model-1", reasoningContent: "private reasoning" },
        { responseId: "model-1", content: "  first response\n" },
        { responseId: "model-1", finishReason: "stop" },
        ...(format === "legacy"
          ? [
              {
                responseId: "chatcmpl-vcp-start-1",
                content: "\n<<<[ROLE_DIVIDE_USER]>>>\n",
              },
            ]
          : []),
        ...Array.from(tool, (content) => ({
          responseId:
            format === "batch" ? "chatcmpl-vcp-batch-1" : "chatcmpl-vcp-1",
          content,
        })),
        ...(format === "legacy"
          ? [
              {
                responseId: "chatcmpl-vcp-end-1",
                content: "\n<<<[END_ROLE_DIVIDE_USER]>>>\n",
              },
            ]
          : []),
        { responseId: "chatcmpl-VCP-separator-1", content: "\r\n" },
        { responseId: "model-2", content: "second response  " },
        { responseId: "model-2", finishReason: "stop" },
      ];
      const segmenter = new VcpStreamSegmenter();
      chunks.forEach((chunk) => segmenter.push(chunk));
      const nodes: Record<string, ChatMessageNode> = {
        root: node("root", null, "system", "preset", ["u"]),
        u: node("u", "root", "user", "question", ["s0"]),
      };
      for (const segment of segmenter.segments) {
        const id = `s${segment.index}`;
        const previous = segment.index ? `s${segment.index - 1}` : "u";
        const current = mark(
          node(id, previous, segment.kind, segment.content),
          "request-1",
          segment.contextReplay.prefix,
          segment.contextReplay.suffix
        );
        current.content = segment.parts;
        nodes[id] = current;
        nodes[previous].childrenIds = [id];
      }
      const detail = session(nodes, "s2");
      const before = structuredClone(detail);
      const context = createContext(detail);
      Object.assign(context, { isVcpTextChannel: true });
      await sessionLoader.execute(context);
      expect(
        context.messages.map((message) => [message.role, message.content])
      ).toEqual([
        ["user", "question"],
        ["assistant", chunks.map((chunk) => chunk.content ?? "").join("")],
      ]);
      expect(context.messages[1].reasoningContent).toBeUndefined();
      expect(
        context.messages[1]._mergedSources?.map((message) => message.sourceId)
      ).toEqual(["s0", "s1", "s2"]);
      expect(detail).toEqual(before);

      const ordinaryTarget = createContext(detail);
      await sessionLoader.execute(ordinaryTarget);
      expect(ordinaryTarget.messages.map((message) => message.role)).toEqual([
        "user",
        "assistant",
        "user",
        "assistant",
      ]);
      expect(ordinaryTarget.messages[1].reasoningContent).toBe(
        "private reasoning"
      );
      const preview = createContext(
        detail,
        new Map([["contextPreviewTargetNodeId", "s1"]])
      );
      Object.assign(preview, { isVcpTextChannel: true });
      await sessionLoader.execute(preview);
      expect(preview.messages[1].content).toBe(
        (context.messages[1].content as string).slice(
          0,
          -getMessageText(nodes.s2).length
        )
      );
    }
  );

  it("can keep split VCP history separate when replay merge is disabled", async () => {
    const nodes = {
      root: node("root", null, "system", "preset", ["u"]),
      u: node("u", "root", "user", "question", ["a"]),
      a: mark(node("a", "u", "assistant", "request", ["t"]), "request-1"),
      t: mark(node("t", "a", "tool", "result", ["b"]), "request-1"),
      b: mark(node("b", "t", "assistant", "answer"), "request-1"),
    };
    const context = createContext(session(nodes, "b"));
    Object.assign(context, {
      isVcpTextChannel: true,
      settings: {
        ...context.settings,
        uiPreferences: { mergeVcpHistory: false },
      },
    });

    await sessionLoader.execute(context);

    expect(
      context.messages.map((message) => [message.role, message.content])
    ).toEqual([
      ["user", "question"],
      ["assistant", "request"],
      ["user", "result"],
      ["assistant", "answer"],
    ]);
  });

  it.each(["interrupt", ""])(
    "respects user ancestry and request boundaries with user text=%j",
    async (userText) => {
      const nodes = {
        root: node("root", null, "system", "preset"),
        u: node("u", "root", "user", "question"),
        a: mark(node("a", "u", "assistant", "A"), "first"),
        t: mark(node("t", "a", "tool", "T"), "first", "<user>", "</user>"),
        interruption: node("interruption", "t", "user", userText),
        b: mark(node("b", "interruption", "assistant", "B"), "first"),
        c: mark(node("c", "b", "assistant", "C"), "second"),
        sibling: mark(
          node("sibling", "t", "assistant", "other branch"),
          "first"
        ),
      };
      const context = createContext(session(nodes, "c"));
      Object.assign(context, { isVcpTextChannel: true });
      await sessionLoader.execute(context);
      expect(context.messages.map((message) => message.content)).toEqual([
        "question",
        "A<user>T</user>",
        ...(userText ? [userText] : []),
        "B",
        "C",
      ]);
    }
  );

  it("retains media from every segment and keeps pending input outside the envelope", async () => {
    const nodes = {
      root: node("root", null, "system", "preset"),
      u: node("u", "root", "user", "question"),
      a: mark(node("a", "u", "assistant", "request"), "first"),
      t: mark(node("t", "a", "tool", "result"), "first"),
      b: mark(node("b", "t", "assistant", "answer"), "first"),
    };
    nodes.t.localMedia = [
      {
        id: "image",
        name: "photo.png",
        type: "image",
        mimeType: "image/png",
        path: "C:/media/photo.png",
        size: 3,
      },
    ];
    nodes.b.virtualAttachments = [
      { id: "text", kind: "text", title: "material", text: "attachment" },
    ];
    const context = createContext(
      session(nodes, "b"),
      new Map([["pendingInput", { text: "next question" }]])
    );
    Object.assign(context, { isVcpTextChannel: true });
    await sessionLoader.execute(context);
    expect(
      context.messages.map((message) => [message.role, message.content])
    ).toEqual([
      ["user", "question"],
      ["assistant", "requestresultanswer"],
      ["user", "next question"],
    ]);
    expect(
      context.messages[1]._attachments?.map((attachment) => attachment.id)
    ).toEqual(["image", "text"]);
  });
});
