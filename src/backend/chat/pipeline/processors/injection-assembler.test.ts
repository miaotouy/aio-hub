import { textMessageParts } from "../../../../shared/chat/content";
import { beforeEach, describe, expect, it } from "vitest";
import {
  buildOpenAiCompatibleRequest,
  buildAnthropicMessagesRequest,
  buildGoogleGenerateContentRequest,
} from "@aiohub/llm-core";
import { projectSnapshot } from "../../execution/request-snapshot-projection";
import { createInjectionAssembler } from "./injection-assembler";
import { createWorldbookProcessors } from "./worldbook-processor";
import { STWorldbookPosition } from "../../../../shared/worldbook/types";
import {
  CONTEXT_ANCHORS,
  hasToolSourceSlot,
  presetSourceTemplateError,
  PRESET_SOURCE_ANCHORS,
} from "../../../../shared/chat/anchors";
import { createSessionLoader } from "./session-loader";
import type { PipelineContext } from "../../../../shared/chat/pipeline/types";
import type {
  ChatMessageNode,
  InjectionStrategy,
} from "../../../../shared/chat/types/message";
import { createMessageFormatters } from "./message-format-processors";
import { createPresetAttachmentResolver } from "../../../../shared/chat/pipeline/preset-attachments";
import { createMacroRegistryRuntime } from "../../macro-engine/runtime/registry";
import { createMacroProcessorClass } from "../../macro-engine/runtime/processor";
import { createMacroProcessingFunctions } from "../../macro-engine/runtime/processing";
import { registerCoreMacros } from "../../macro-engine/macros/core";
import { registerToolMacros } from "../../macro-engine/macros/tools";
import { freezeDatetimeDisplay } from "../../macro-engine/macros/datetime";
import { suggestPresetComposition } from "@aiohub/agent-preset-core";
import { logger, tokenPorts } from "../__tests__/ports";

const { getMacroRegistry } = createMacroRegistryRuntime({
  logger,
  wrapRegistryMap: (map) => map,
});
const diagnostics = {
  logger,
  errorHandler: {
    handle(error: unknown) {
      throw error;
    },
  },
};
const Processor = createMacroProcessorClass({
  ...diagnostics,
  getRegistry: getMacroRegistry,
});
let toolContext = "environment";
registerCoreMacros(getMacroRegistry());
registerToolMacros(getMacroRegistry(), {
  generatePrompt: () => "definitions",
  getInstructions: () => "usage",
  getAgentContexts: async () => toolContext,
});
const injectionAssembler = createInjectionAssembler({
  ...createMacroProcessingFunctions(diagnostics),
  logger,
  createMacroProcessor: () => new Processor(),
  freezeDatetimeDisplay,
  resolvePresetAttachments: createPresetAttachmentResolver({ logger }),
});
const { worldbookProcessor } = createWorldbookProcessors({ logger });
const sessionLoader = createSessionLoader(tokenPorts);
const {
  handleMergeSystemToHead,
  handleMergeConsecutiveRoles,
  DEFAULT_SEPARATOR,
} = createMessageFormatters(tokenPorts);

function preset(id: string, strategy?: InjectionStrategy): ChatMessageNode {
  return {
    id,
    parentId: null,
    childrenIds: [],
    status: "complete",
    role: "system",
    content: textMessageParts(id),
    injectionStrategy: strategy,
  };
}
function context(
  messages: PipelineContext["messages"],
  presets: ChatMessageNode[],
  detail: unknown = {}
) {
  return {
    messages,
    agentConfig: { id: "agent", presetMessages: presets },
    sharedData: new Map([["anchorDefinitions", CONTEXT_ANCHORS]]),
    logs: [],
    timestamp: 0,
    index: {},
    detail,
    settings: { transcription: { enabled: false } },
  } as unknown as PipelineContext;
}
const dynamic = (
  target: string,
  position: "before" | "after" = "before"
): InjectionStrategy => ({
  type: "anchor",
  anchorTarget: target,
  anchorPosition: position,
});

describe("conditional preset messages and source anchors", () => {
  it("requires an executable tool macro in a tool source template", () => {
    const type = PRESET_SOURCE_ANCHORS.TOOL;
    for (const text of [
      "{{TOOL_PROMPT}}",
      "{{tools::",
      "{{tool_context::sample}",
      "{{tool_prompt::sample}}",
      "\\{{tool_prompt}}",
      "{{tool_usage}}",
    ]) {
      expect(presetSourceTemplateError(type, text)).toBeDefined();
      expect(hasToolSourceSlot(text, true)).toBe(text === "{{tool_usage}}");
    }
    for (const text of [
      "{{ tool_prompt }}",
      "{{tools}}",
      "{{ tools :: one :: two }}",
      "{{tool_context::one}}",
    ]) {
      expect(presetSourceTemplateError(type, text)).toBeUndefined();
      expect(hasToolSourceSlot(text, true)).toBe(true);
    }
  });

  it("sends character description once in list order with its relative injections", async () => {
    const type = PRESET_SOURCE_ANCHORS.CHARACTER_DESCRIPTION;
    const ctx = context(
      [],
      [
        preset("general instruction"),
        { ...preset("User Profile"), type },
        preset("relative note", dynamic(type, "before")),
        preset("next instruction"),
      ]
    );

    await injectionAssembler.execute(ctx);
    expect(ctx.messages.map((message) => message.content)).toEqual([
      "general instruction",
      "relative note",
      "User Profile",
      "next instruction",
    ]);
  });

  it.each([
    { type: "anchor", anchorTarget: "chat_history", anchorPosition: "after" },
    { type: "anchor", anchorTarget: "last_user", anchorPosition: "after" },
    { type: "depth", depth: 0 },
    { type: "advanced_depth", depthConfig: "0, 1" },
  ] satisfies InjectionStrategy[])(
    "keeps relative presets around a source placed with $type / $anchorTarget",
    async (strategy) => {
      const type = PRESET_SOURCE_ANCHORS.CHARACTER_DESCRIPTION;
      const ctx = context(
        [
          { role: "user", content: "query", sourceType: "session_history" },
          {
            role: "assistant",
            content: "answer",
            sourceType: "session_history",
          },
        ],
        [
          { ...preset("description", strategy), type },
          preset("before", dynamic(type, "before")),
          preset("after", dynamic(type, "after")),
        ]
      );
      await injectionAssembler.execute(ctx);
      expect(ctx.messages.map((message) => message.content)).toEqual(
        strategy.type === "advanced_depth"
          ? [
              "query",
              "before",
              "description",
              "after",
              "answer",
              "before",
              "description",
              "after",
            ]
          : strategy.anchorTarget === "last_user"
            ? ["query", "before", "description", "after", "answer"]
            : ["query", "answer", "before", "description", "after"]
      );
    }
  );

  it("filters whole messages across all placement strategies without changing saved switches", async () => {
    const reminders: ChatMessageNode[] = [
      {
        ...preset("skeleton"),
        content: textMessageParts("handwritten reminder"),
      },
      {
        ...preset("anchor", dynamic("last_user")),
        content: textMessageParts("{{tool_prompt}} reminder"),
      },
      preset("depth", { type: "depth", depth: 0 }),
    ].map((message) => ({
      ...message,
      toolCondition: "text_only",
      isEnabled: true,
    }));
    const history = [
      {
        role: "user" as const,
        content: "input",
        sourceType: "session_history" as const,
      },
    ];
    const mixed = {
      ...context(history, reminders),
      toolDelivery: { transport: "vcp_mixed" as const, reason: "" },
    };
    await injectionAssembler.execute(mixed);
    expect(mixed.messages.map((message) => message.content)).toEqual(["input"]);
    expect(
      mixed.sharedData
        .get("presetConditionSkips")
        .map((skip: { id: string }) => skip.id)
    ).toEqual(["skeleton", "anchor", "depth"]);
    expect(reminders.every((message) => message.isEnabled)).toBe(true);

    const text = {
      ...context(history, reminders),
      toolDelivery: { transport: "local_text" as const, reason: "" },
    };
    await injectionAssembler.execute(text);
    expect(text.messages.map((message) => message.content)).toEqual([
      "handwritten reminder",
      "definitions\nusage reminder",
      "input",
      "depth",
    ]);
  });

  it("keeps tool environment near history and respects an explicitly removed or disabled source", async () => {
    toolContext = "environment";
    const anchor = {
      ...preset("tools"),
      type: PRESET_SOURCE_ANCHORS.TOOL,
      content: textMessageParts(
        "Tool heading\n{{tool_prompt}}\n{{tool_context}}"
      ),
    };
    const run = async (
      message?: ChatMessageNode,
      textToolCount = 1,
      history: PipelineContext["messages"] = [
        { role: "user", content: "input", sourceType: "session_history" },
      ]
    ) => {
      const ctx = {
        ...context(history, [preset("base"), ...(message ? [message] : [])]),
        toolDelivery: {
          transport: "local_text" as const,
          reason: "",
          textToolCount,
        },
      };
      ctx.agentConfig.presetSources = [PRESET_SOURCE_ANCHORS.TOOL];
      ctx.agentConfig.parameters = {
        contextCacheOptimization: { enabled: true },
      };
      ctx.agentConfig.toolCallConfig = {
        enabled: true,
      } as NonNullable<PipelineContext["agentConfig"]["toolCallConfig"]>;
      await injectionAssembler.execute(ctx);
      return ctx.messages;
    };
    const active = await run(anchor);
    expect(
      active.find((message) => message.sourceId === "tools")?.content
    ).toBe("Tool heading\ndefinitions\nusage");
    expect(active.slice(-2).map((message) => message.content)).toEqual([
      "<runtime-context>\nenvironment\n</runtime-context>",
      "input",
    ]);

    const inline = await run(anchor, 1, []);
    expect(inline.map((message) => message.content)).toEqual([
      "base",
      "Tool heading\ndefinitions\nusage\nenvironment",
    ]);

    const dynamicOnly = await run({
      ...anchor,
      content: textMessageParts("Read the environment.\n{{tool_context}}"),
    });
    expect(
      dynamicOnly.find((message) => message.sourceId === anchor.id)?.content
    ).toBe("Read the environment.");
    expect(dynamicOnly.slice(-2).map((message) => message.content)).toEqual([
      "<runtime-context>\nenvironment\n</runtime-context>",
      "input",
    ]);

    const missing = await run({
      ...anchor,
      injectionStrategy: dynamic("last_assistant"),
    });
    expect(missing.slice(1).map((message) => message.content)).toEqual([
      "base",
      "input",
    ]);
    const environmentOnly = await run({
      ...anchor,
      content: textMessageParts("{{tool_context}}"),
    });
    expect(environmentOnly.slice(1).map((message) => message.content)).toEqual([
      "base",
      "<runtime-context>\nenvironment\n</runtime-context>",
      "input",
    ]);

    for (const skipped of [
      undefined,
      { ...anchor, isEnabled: false },
      { ...anchor, toolCondition: "available" as const },
    ]) {
      expect(
        (await run(skipped, 0)).map((message) => message.content).slice(1)
      ).toEqual(["base", "input"]);
    }
  });

  it.each([undefined, { type: "depth", depth: 0 }] satisfies (
    InjectionStrategy | undefined
  )[])(
    "keeps worldbook wrapping and relative presets with placement %j",
    async (strategy) => {
      const makeContext = (anchor?: ChatMessageNode) => {
        const ctx = context(
          [
            { role: "user", content: "query", sourceType: "session_history" },
            {
              role: "assistant",
              content: "tool call",
              sourceType: "session_history",
              metadata: { toolCallsRequested: [{ requestId: "one" }] } as any,
            },
            {
              role: "tool",
              content: "tool result",
              sourceType: "session_history",
            },
          ],
          [
            preset("base"),
            { ...preset("history"), type: "chat_history" },
            ...(anchor
              ? [
                  anchor,
                  preset(
                    "before book",
                    dynamic(PRESET_SOURCE_ANCHORS.WORLDBOOK, "before")
                  ),
                  preset(
                    "after book",
                    dynamic(PRESET_SOURCE_ANCHORS.WORLDBOOK, "after")
                  ),
                ]
              : []),
          ]
        );
        ctx.agentConfig.presetSources = [PRESET_SOURCE_ANCHORS.WORLDBOOK];
        ctx.sharedData.set("loadedWorldbooks", [
          {
            metadata: { name: "fixture" },
            entries: Object.fromEntries(
              [
                {
                  uid: 1,
                  position: STWorldbookPosition.BeforeChar,
                  content: "matched",
                  role: 1,
                },
                {
                  uid: 2,
                  position: STWorldbookPosition.Depth,
                  content: "depth entry",
                  depth: 1,
                },
                {
                  uid: 3,
                  position: STWorldbookPosition.Outlet,
                  content: "outlet",
                },
              ].map((entry) => [
                entry.uid,
                { constant: true, order: entry.uid, ...entry },
              ])
            ),
          },
        ]);
        return ctx;
      };
      const anchor = {
        ...preset("book", strategy),
        type: PRESET_SOURCE_ANCHORS.WORLDBOOK,
        content: textMessageParts(
          "Before {{user::Alice}}\n{{worldbook_entries}}\nAfter"
        ),
      };
      const active = makeContext(anchor);
      await worldbookProcessor.execute(active);
      expect(active.messages.map((message) => message.content)).toEqual([
        "query",
        "tool call",
        "tool result",
      ]);
      await injectionAssembler.execute(active);
      expect(active.messages.map((message) => message.content)).toEqual([
        "base",
        "query",
        "tool call",
        "tool result",
        "depth entry",
        "before book",
        "Before Alice",
        "matched",
        "After",
        "after book",
      ]);
      expect(
        active.messages.find((message) => message.content === "matched")?.role
      ).toBe("user");

      const removed = makeContext();
      await worldbookProcessor.execute(removed);
      await injectionAssembler.execute(removed);
      expect(removed.messages.map((message) => message.content)).toEqual([
        "base",
        "query",
        "tool call",
        "tool result",
        "depth entry",
      ]);

      const disabled = makeContext(anchor);
      disabled.agentConfig.presetMessages![1].isEnabled = false;
      disabled.messages = [
        {
          role: "user",
          content: "previous turn",
          sourceType: "session_history",
        },
        ...disabled.messages.map((message, index) => ({
          ...message,
          sourceId: `current-${index}`,
        })),
      ];
      disabled.sharedData.set("requestBudget", {
        requiredHistoryIds: new Set(["current-0", "current-1", "current-2"]),
      });
      await worldbookProcessor.execute(disabled);
      await injectionAssembler.execute(disabled);
      expect(disabled.messages.map((message) => message.content)).toEqual([
        "base",
        "query",
        "tool call",
        "tool result",
        "before book",
        "Before Alice",
        "matched",
        "After",
        "after book",
      ]);
    }
  );
});

describe("desktop dynamic message injections", () => {
  it("retains expanded macros, attachment references and original preset source positions", async () => {
    const message = {
      ...preset("reminder", dynamic("last_user")),
      content: textMessageParts("Hi {{user::Alice}}"),
      presetAttachments: [{ assetId: "asset" }],
    } as ChatMessageNode;
    const ctx = context(
      [
        {
          role: "user",
          content: "input",
          sourceType: "session_history",
          sourceId: "u",
        },
      ],
      [preset("base"), message]
    );
    ctx.agentConfig.assets = [
      {
        id: "asset",
        entryId: "local-entry",
        type: "image",
        filename: "test.png",
        path: "assets/test.png",
      },
    ];
    await injectionAssembler.execute(ctx);
    expect(ctx.messages.map((m) => m.sourceId)).toEqual([
      "base",
      "reminder",
      "u",
    ]);
    expect(ctx.messages[1]).toMatchObject({
      content: "Hi Alice",
      _originalContent: "Hi {{user::Alice}}",
      sourceType: "anchor_injection",
      sourceIndex: 1,
    });
    expect(ctx.messages[1]._attachments).toEqual([
      expect.objectContaining({
        source: {
          kind: "agent-private",
          agentId: "agent",
          entryId: "local-entry",
          relativePath: "assets/test.png",
        },
      }),
    ]);
  });

  it("skips missing assistant targets and makes the cause available to context analysis", async () => {
    const ctx = context(
      [{ role: "user", content: "first", sourceType: "session_history" }],
      [preset("missing", dynamic("last_assistant"))]
    );
    await injectionAssembler.execute(ctx);
    expect(ctx.messages.map((m) => m.content)).toEqual(["first"]);
    expect(ctx.sharedData.get("historyInjectionDiagnostics")).toEqual([
      {
        sourceId: "missing",
        target: "last_assistant",
        reason: "target_missing",
      },
    ]);
    expect(
      ctx.logs.some(
        (log) =>
          log.message.includes("missing") && log.message.includes("已跳过")
      )
    ).toBe(true);
  });

  it("matches pending preview input exactly where the persisted send input would match", async () => {
    const root = { ...preset("root"), parentId: null, childrenIds: ["a"] };
    const assistant = {
      ...preset("a"),
      parentId: "root",
      role: "assistant",
      childrenIds: [],
    };
    const presets = [preset("reminder", dynamic("last_user"))];
    const preview = context([], presets, {
      rootId: "root",
      activeLeafId: "a",
      nodes: { root, a: assistant },
    });
    preview.sharedData.set("pendingInput", { text: "new input" });
    await sessionLoader.execute(preview);
    await injectionAssembler.execute(preview);
    const send = context([], presets, {
      rootId: "root",
      activeLeafId: "u",
      nodes: {
        root,
        a: assistant,
        u: {
          ...preset("u"),
          parentId: "a",
          role: "user",
          content: "new input",
        },
      },
    });
    await sessionLoader.execute(send);
    await injectionAssembler.execute(send);
    expect(
      preview.messages.map(({ role, content }) => ({ role, content }))
    ).toEqual(send.messages.map(({ role, content }) => ({ role, content })));
    expect(send.messages.map((m) => m.sourceId)).toEqual([
      "a",
      "reminder",
      "u",
    ]);
  });
});

// Protect request output and tool-chain boundaries, independent of preset internals.
describe("automatic cache-friendly context", () => {
  beforeEach(() => {
    toolContext = "environment";
  });
  function automatic(messages: PipelineContext["messages"], enabled = true) {
    const ctx = context(messages, [preset("base")]);
    ctx.agentConfig.parameters = { contextCacheOptimization: { enabled } };
    ctx.agentConfig.toolCallConfig = {
      enabled: true,
    } as any;
    return ctx;
  }
  const user = () => ({
    role: "user" as const,
    content: "query",
    sourceType: "session_history" as const,
    sourceId: "u",
  });
  it("uses only active instructions when a preset group takes over tool delivery", async () => {
    const run = async (enabled: boolean) => {
      const ctx = automatic([user()], false);
      ctx.agentConfig.presetGroups = [
        { id: "g", name: "Tools", selectionMode: "checkbox", enabled },
      ];
      ctx.agentConfig.presetMessages = [
        {
          ...preset("manual"),
          groupId: "g",
          content: textMessageParts(
            "<<<[TOOL_DEFINITION]>>>custom<<<[END_TOOL_DEFINITION]>>>"
          ),
        },
      ];
      await injectionAssembler.execute(ctx);
      return ctx.messages.map((message) => message.content);
    };
    expect(await run(true)).toEqual([
      "<<<[TOOL_DEFINITION]>>>custom<<<[END_TOOL_DEFINITION]>>>",
      "query",
    ]);
    expect(await run(false)).toEqual([
      "definitions\nusage\nenvironment",
      "query",
    ]);
  });
  it("keeps legacy automatic macro output when disabled", async () => {
    const ctx = automatic([user()], false);
    await injectionAssembler.execute(ctx);
    expect(
      ctx.messages.map(({ role, content }) => ({ role, content }))
    ).toEqual([
      { role: "system", content: "base" },
      { role: "system", content: "definitions\nusage\nenvironment" },
      { role: "user", content: "query" },
    ]);
  });
  it("separates static System tools from dynamic User data before the current input", async () => {
    const original = user();
    const ctx = automatic([original]);
    await injectionAssembler.execute(ctx);
    expect(
      ctx.messages.find((m) => m.sourceId === "auto-tool-static")
    ).toMatchObject({ role: "system", content: "definitions\nusage" });
    const runtimeIndex = ctx.messages.findIndex(
      (m) => m.sourceId === "auto-tool-context"
    );
    expect(ctx.messages[runtimeIndex]).toMatchObject({
      role: "user",
      content: "<runtime-context>\nenvironment\n</runtime-context>",
    });
    expect(ctx.messages[runtimeIndex + 1]).toMatchObject({
      role: "user",
      content: "query",
    });
    expect(original.content).toBe("query");
  });
  it("places data after the entire result group, including results presented as User", async () => {
    const ctx = automatic([
      user(),
      {
        role: "assistant",
        content: "call",
        sourceType: "session_history",
        metadata: {
          toolCallsRequested: [{ requestId: "one" }, { requestId: "two" }],
        } as any,
      },
      {
        role: "user",
        _historyRole: "tool",
        content: "result 1",
        sourceType: "session_history",
        metadata: { toolCall: { requestId: "one" } } as any,
      },
      {
        role: "user",
        _historyRole: "tool",
        content: "result 2",
        sourceType: "session_history",
        metadata: { toolCall: { requestId: "two" } } as any,
      },
    ]);
    await injectionAssembler.execute(ctx);
    expect(ctx.messages.slice(-4).map((m) => m.content)).toEqual([
      "call",
      "result 1",
      "result 2",
      "<runtime-context>\nenvironment\n</runtime-context>",
    ]);
  });
  it("falls back to legacy output while tool results are incomplete", async () => {
    const ctx = automatic([
      user(),
      {
        role: "assistant",
        content: "call",
        sourceType: "session_history",
        metadata: {
          toolCallsRequested: [{ requestId: "one" }, { requestId: "two" }],
        } as any,
      },
      {
        role: "tool",
        content: "result",
        sourceType: "session_history",
        metadata: { toolCall: { requestId: "one" } } as any,
      },
    ]);
    await injectionAssembler.execute(ctx);
    expect(ctx.messages[1]).toMatchObject({
      sourceId: "auto-tool-macro",
      content: "definitions\nusage\nenvironment",
    });
    expect(ctx.messages[ctx.messages.length - 1]?.content).toBe("result");
    expect(
      ctx.logs.some((log) => log.details?.reason === "tool_results_pending")
    ).toBe(true);
  });
  it("falls back while the trailing assistant still awaits tool results", async () => {
    const ctx = automatic([
      user(),
      {
        role: "assistant",
        content: "call",
        sourceType: "session_history",
        metadata: { toolCallsRequested: [{ requestId: "one" }] } as any,
      },
    ]);
    await injectionAssembler.execute(ctx);
    expect(
      ctx.messages.find((m) => m.sourceId === "auto-tool-macro")?.content
    ).toBe("definitions\nusage\nenvironment");
    expect(
      ctx.logs.some((log) => log.details?.reason === "tool_results_pending")
    ).toBe(true);
  });
  it("preserves a trailing assistant continuation prefix", async () => {
    const ctx = automatic([
      user(),
      { role: "assistant", content: "prefix", sourceType: "session_history" },
    ]);
    await injectionAssembler.execute(ctx);
    expect(ctx.messages[ctx.messages.length - 1]?.content).toBe("prefix");
    expect(ctx.messages[ctx.messages.length - 2]?.sourceId).toBe(
      "auto-tool-context"
    );
  });
  it("keeps dynamic changes in message bodies after role merges and all three provider projections", async () => {
    const make = async (value: string) => {
      toolContext = value;
      const ctx = automatic([
        user(),
        { role: "assistant", content: "answer", sourceType: "session_history" },
        { ...user(), sourceId: "u2", content: "next" },
      ]);
      await injectionAssembler.execute(ctx);
      return handleMergeConsecutiveRoles(
        handleMergeSystemToHead(ctx.messages, DEFAULT_SEPARATOR),
        DEFAULT_SEPARATOR
      );
    };
    const before = await make("environment old");
    const after = await make("environment new");
    for (const build of [
      buildOpenAiCompatibleRequest,
      buildAnthropicMessagesRequest,
      buildGoogleGenerateContentRequest,
    ]) {
      const profile = { provider: "test", baseUrl: "https://example.test" };
      const project = (messages: typeof before) =>
        projectSnapshot(
          build(profile, {
            model: "test",
            messages: messages.map(({ role, content }) => {
              if (typeof content !== "string")
                throw new Error("Expected text-only fixture");
              return { role, content };
            }),
          })
        );
      const left = await project(before);
      const right = await project(after);
      expect(right.topLevelSystem).toEqual(left.topLevelSystem);
      expect(right.messages.slice(0, -1)).toEqual(left.messages.slice(0, -1));
      expect(right.messages[right.messages.length - 1].role).toBe("user");
      expect(right.messages[right.messages.length - 1].wireHash).not.toBe(
        left.messages[left.messages.length - 1].wireHash
      );
    }
  });
  it("omits empty runtime data and respects explicit preset tool macros", async () => {
    toolContext = " ";
    const ctx = automatic([user()]);
    await injectionAssembler.execute(ctx);
    expect(
      ctx.messages.filter((m) => m.role === "user").map((m) => m.content)
    ).toEqual(["query"]);
    toolContext = "environment";
    const explicit = automatic([user()]);
    explicit.agentConfig.presetMessages = [
      {
        ...preset("explicit", dynamic("last_user")),
        content: textMessageParts("{{tools}}\n{{tool_context}}"),
      },
    ];
    await injectionAssembler.execute(explicit);
    expect(
      explicit.messages.find((m) => m.sourceId === "explicit")
    ).toMatchObject({ role: "system", content: "definitions\nenvironment" });
    expect(explicit.messages[explicit.messages.length - 2]?.sourceId).toBe(
      "explicit"
    );
    expect(explicit.messages[explicit.messages.length - 1]?.content).toBe(
      "query"
    );
  });
});

it("compiles the selected template before macro detection and retains host source positions", async () => {
  const composition = suggestPresetComposition([
    "before {{user::expanded}} after",
    "before {{tools}} after",
  ]);
  const context = {
    messages: [{ role: "user", content: "history" }],
    agentConfig: {
      id: "agent",
      modelId: "model",
      presetMessages: [
        { id: "disabled", isEnabled: false, content: "off", role: "system" },
        {
          id: "host",
          content: "",
          role: "system",
          presetComposition: composition,
        },
        { id: "anchor", type: "chat_history", content: "", role: "system" },
      ],
      toolCallConfig: { enabled: true },
    },
    sharedData: new Map([["anchorDefinitions", []]]),
    logs: [],
    timestamp: Date.now(),
  } as unknown as PipelineContext;
  await injectionAssembler.execute(context);
  const host = context.messages.find((message) => message.sourceId === "host");
  expect(host).toMatchObject({
    content: "before expanded after",
    sourceIndex: 1,
    sourceType: "agent_preset",
  });
  expect(host?.presetContributingParts?.length).toBe(3);
  expect(
    context.messages.filter((message) => message.sourceId === "auto-tool-macro")
  ).toHaveLength(1);
  expect(context.agentConfig.presetMessages?.[1].content).toBe("");
});

it("assembles multiple choices inside one host while retaining adjacent same-role messages", async () => {
  const presets = [
    { id: "before", role: "system", content: "before" },
    {
      id: "host",
      role: "system",
      content: "",
      presetComposition: {
        version: 1,
        separator: "|",
        parts: [
          {
            id: "a",
            kind: "choice",
            selectedOptionId: "a1",
            options: [
              { id: "a1", content: "identity" },
              { id: "a2", content: "unused" },
            ],
          },
          {
            id: "brief",
            kind: "choice",
            selectedOptionId: "brief-version",
            options: [{ id: "brief-version", content: "brief" }],
          },
          {
            id: "examples",
            kind: "choice",
            selectedOptionId: "examples-version",
            options: [{ id: "examples-version", content: "examples" }],
          },
          {
            id: "off",
            enabled: false,
            kind: "choice",
            selectedOptionId: "off-version",
            options: [{ id: "off-version", content: "unused" }],
          },
          {
            id: "c",
            kind: "choice",
            selectedOptionId: "c1",
            options: [{ id: "c1", content: "format" }],
          },
        ],
      },
    },
    { id: "after", role: "system", content: "after" },
    { id: "history", role: "system", content: "", type: "chat_history" },
  ];
  const before = JSON.stringify(presets);
  const context = {
    messages: [{ role: "user", content: "history" }],
    agentConfig: { id: "agent", modelId: "model", presetMessages: presets },
    sharedData: new Map([["anchorDefinitions", []]]),
    logs: [],
    timestamp: Date.now(),
  } as unknown as PipelineContext;
  await injectionAssembler.execute(context);
  expect(
    context.messages
      .filter((item) => item.role === "system")
      .map((item) => [item.sourceId, item.content])
  ).toEqual([
    ["before", "before"],
    ["host", "identity|brief|examples|format"],
    ["after", "after"],
  ]);
  expect(
    context.messages.find((item) => item.sourceId === "host")
      ?.presetContributingParts
  ).toHaveLength(4);
  expect(JSON.stringify(presets)).toBe(before);
});
