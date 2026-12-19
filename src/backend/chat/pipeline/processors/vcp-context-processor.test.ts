// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  createVcpEnvironmentAnchor,
  createVcpMemoryAnchor,
} from "../../../../shared/vcp/memory";
import { describe, expect, it, vi } from "vitest";
import {
  createVcpContextProcessor,
  type LoopExpansion,
  type VcpContextRequest,
} from "./vcp-context-processor";
import { MemoryTurnCache } from "../../context-utils/memory-turn-cache";
import {
  longImageFixture,
  pngFixture,
} from "../../../../../electron/fixtures/raster-image";
import { NodeContextAttachments } from "../../../../background-runtime/context/attachments";
import { NodeContextImages } from "../../../../background-runtime/context/images";
import { createAssetResolver } from "./asset-resolver";
import type { PipelineContext } from "../../../../shared/chat/pipeline/types";
const raw = "《《AIO开发日记本::RiverMemo::Time》》";
const context = (messages: PipelineContext["messages"]): PipelineContext =>
  ({
    messages,
    logs: [],
    sharedData: new Map(),
    agentConfig: {},
    detail: {},
    index: {},
    settings: {},
    timestamp: 0,
  }) as unknown as PipelineContext;

describe("VCP request-time memory", () => {
  const weather = "{{VCPWeatherInfo}}\n{{TransBase64+}}";
  const envSource = createVcpEnvironmentAnchor();
  function environmentTurn(
    toolFollowup: boolean,
    template = weather,
    memo = ""
  ) {
    const ctx = context([]);
    ctx.agentConfig.presetMessages = [envSource];
    if (toolFollowup) ctx.messages.push({ role: "tool", content: "新结果" });
    if (template)
      ctx.messages.push({
        role: "system",
        sourceId: envSource.id,
        _preserveMessageBoundary: true,
        content: template,
      });
    if (memo)
      ctx.messages.push({ role: "system", sourceId: "memo", content: memo });
    return { ...ctx, toolFollowup };
  }

  it("keeps the environment through tool turns without a diary and refreshes on the next question", async () => {
    let count = 0;
    const resolveContext = vi.fn(async ({ messages }: VcpContextRequest) => {
      if (messages[0].role === "tool") throw new Error("offline");
      messages[0].content = `天气 ${++count}`;
      return { messages, environmentResolved: true };
    });
    const processor = createVcpContextProcessor({ resolveContext });
    await processor.execute(environmentTurn(false));
    const followup = environmentTurn(true);
    await processor.execute(followup);
    expect(followup.messages).toMatchObject([
      { content: "新结果" },
      { content: "天气 1", _vcpExpanded: true },
    ]);
    expect(resolveContext).toHaveBeenCalledOnce();
    const next = environmentTurn(false);
    await processor.execute(next);
    expect(next.messages[0].content).toBe("天气 2");
  });

  it("resolves added and edited environment templates even when memory can replay", async () => {
    const processor = createVcpContextProcessor({
      async resolveContext({ messages, environment }) {
        if (environment) {
          const env = messages[environment[0]];
          env.content = env.content === weather ? "晴" : "晴，冬至";
        }
        messages[messages.length - 1].content = "记忆";
        return { messages, environmentResolved: true };
      },
    });
    await processor.execute(environmentTurn(false, "", raw));
    const added = environmentTurn(true, weather, raw);
    await processor.execute(added);
    expect(added.messages[1].content).toBe("晴");
    const edited = environmentTurn(true, weather + "\n{{Festival}}", raw);
    await processor.execute(edited);
    expect(edited.messages[1].content).toBe("晴，冬至");
  });

  it("retains matching weather when a changed diary needs the bridge and it goes offline", async () => {
    const processor = createVcpContextProcessor({
      async resolveContext({ messages }) {
        if (messages.some((m) => m.content === "《《新日记本》》"))
          throw new Error("offline");
        messages[0].content = "晴";
        messages[1].content = "旧记忆";
        return { messages, environmentResolved: true };
      },
    });
    await processor.execute(environmentTurn(false, weather, raw));
    const followup = environmentTurn(true, weather, "《《新日记本》》");
    await processor.execute(followup);
    expect(followup.messages.map((m) => m.content)).toEqual([
      "新结果",
      "晴",
      "《《新日记本》》",
    ]);
    expect(followup.logs).toMatchObject([{ level: "warn" }]);
  });

  it("reuses passive recall across tool turns while rebuilding history and the local clock", async () => {
    const env = createVcpEnvironmentAnchor();
    const turn = (time: string, toolFollowup: boolean) => {
      const ctx = context([
        {
          role: "system",
          sourceId: env.id,
          _preserveMessageBoundary: true,
          content: "{{VCPWeatherInfo}}",
        },
        {
          role: "user",
          sourceType: "session_history",
          sourceId: "question",
          content: "问题",
        },
        {
          role: "user",
          sourceId: "memory",
          _preserveMessageBoundary: true,
          content: `[系统通知]\n${raw}\n当前时间：${time}\n[系统通知结束]`,
        },
      ]);
      ctx.agentConfig.presetMessages = [env];
      if (toolFollowup)
        ctx.messages.splice(
          2,
          0,
          { role: "assistant", content: "查询工具" },
          {
            role: "user",
            sourceId: "result",
            _historyRole: "tool",
            content: `结果 ${time}`,
          }
        );
      return { ...ctx, toolFollowup };
    };
    let count = 0;
    const resolveContext = vi.fn(async ({ messages }: VcpContextRequest) => {
      count++;
      messages[0].content = `天气 ${count}`;
      const memo = messages[messages.length - 1];
      memo.content = String(memo.content).replace(raw, `记忆 ${count}`);
      return { messages, environmentResolved: true };
    });
    const processor = createVcpContextProcessor({ resolveContext });
    await processor.execute(turn("10:00", false));
    for (const time of ["10:01", "10:02"]) {
      const ctx = turn(time, true);
      await processor.execute(ctx);
      expect(ctx.messages.map((m) => m.content)).toEqual([
        "天气 1",
        "问题",
        "查询工具",
        `结果 ${time}`,
        `[系统通知]\n记忆 1\n当前时间：${time}\n[系统通知结束]`,
      ]);
      expect(ctx.messages[ctx.messages.length - 1]._vcpExpanded).toBe(true);
    }
    expect(resolveContext).toHaveBeenCalledOnce();
    const next = turn("10:03", false);
    await processor.execute(next);
    expect(next.messages[next.messages.length - 1].content).toContain("记忆 2");
  });

  it("appends each tool batch after the original palette and memory while the clock advances", async () => {
    const memory = { ...createVcpMemoryAnchor(), role: "system" as const };
    const resolveContext = vi.fn(async ({ messages }: VcpContextRequest) => {
      messages.find((m) => m.content === raw)!.content = "日记记忆";
      return { messages };
    });
    const processor = createVcpContextProcessor({ resolveContext });
    const history: PipelineContext["messages"] = [
      {
        role: "user",
        sourceType: "session_history",
        sourceId: "u",
        content: "整理日记",
      },
    ];
    const path = [{ id: "u", role: "user" }];
    const prefix = ["整理日记", "配色", "日记记忆"];
    for (let batch = 0; batch <= 2; batch++) {
      const ctx = context([
        ...history,
        {
          role: "user",
          sourceType: "anchor_injection",
          sourceId: "auto-visual-theme",
          content: "配色",
        },
        {
          role: "system",
          sourceType: "agent_preset",
          sourceId: memory.id,
          content: raw,
        },
        {
          role: "system",
          sourceType: "agent_preset",
          sourceId: "clock",
          content: `时间 ${batch}`,
        },
      ]);
      ctx.detail.id = "session";
      ctx.agentConfig.presetMessages = [memory];
      ctx.sharedData.set("pathToUserNode", path);
      ctx.sharedData.set("requestAssistantNodeId", `a${batch}`);
      const step = { ...ctx, toolFollowup: batch > 0 };
      await processor.execute(step);
      expect(step.messages.map((m) => m.content)).toEqual([
        ...prefix,
        `时间 ${batch}`,
      ]);
      const call = `调用 ${batch}`,
        result = `结果 ${batch}`;
      path.push(
        { id: `a${batch}`, role: "assistant" },
        { id: `t${batch}`, role: "tool" }
      );
      history.push(
        {
          role: "assistant",
          sourceType: "session_history",
          sourceId: `a${batch}`,
          content: call,
        },
        {
          role: "user",
          _historyRole: "tool",
          sourceType: "session_history",
          sourceId: `t${batch}`,
          content: result,
        }
      );
      prefix.push(call, result);
    }
    expect(resolveContext).toHaveBeenCalledOnce();
  });

  it("excludes the opening greeting from bridge search while retaining real replies and model history", async () => {
    const ctx = context([
      {
        role: "assistant",
        sourceType: "session_history",
        metadata: { isGreeting: true },
        content: "固定开场白",
      },
      { role: "user", sourceType: "session_history", content: "问题" },
      { role: "system", content: raw },
    ]);
    const resolveContext = vi.fn(async (request: VcpContextRequest) => request);
    const processor = createVcpContextProcessor({ resolveContext });
    await processor.execute(ctx);
    expect(
      resolveContext.mock.calls[0][0].messages.map((m) => m.content)
    ).toEqual(["问题", raw]);
    expect(ctx.messages[0].content).toBe("固定开场白");
    ctx.messages.splice(
      2,
      0,
      {
        role: "assistant",
        sourceType: "session_history",
        content: "真正的回答",
      },
      { role: "user", sourceType: "session_history", content: "继续" }
    );
    await processor.execute(ctx);
    expect(resolveContext.mock.calls[1][0].messages[1].content).toBe(
      "真正的回答"
    );
  });

  it.each([false, true])(
    "keeps presets and palette out of the VCP query (upstream: %s)",
    async (upstream) => {
      const question = "本轮界面配色能用于 HTML 吗？";
      const notice = `[系统通知]\n${raw}\n[系统通知结束]`;
      const input = context([
        {
          role: "user",
          sourceType: "merged",
          content: question + "\n补充设定",
          _mergeSeparator: "\n",
          _mergedSources: [
            { role: "user", sourceType: "session_history", content: question },
            {
              role: "user",
              sourceType: "depth_injection",
              content: "补充设定",
            },
          ],
        },
        { role: "user", sourceType: "agent_preset", content: "用中文" },
        { role: "assistant", sourceType: "agent_preset", content: "示例回答" },
        {
          role: "user",
          sourceType: "anchor_injection",
          sourceId: "auto-visual-theme",
          content: "<runtime-context>配色</runtime-context>",
        },
        { role: "user", sourceType: "anchor_injection", content: notice },
      ]);
      const ctx = { ...input, isVcpRequestChannel: upstream };
      const original = structuredClone(ctx.messages);
      const resolveContext = vi.fn(
        async (request: VcpContextRequest) => request
      );
      await createVcpContextProcessor({ resolveContext }).execute(ctx);
      const sent = upstream
        ? ctx.messages
        : resolveContext.mock.calls[0][0].messages;
      expect(sent.map((m) => m.content)).toEqual(
        upstream
          ? [
              question + "\n[系统通知]\n补充设定\n[系统通知结束]",
              "[系统通知]\n用中文\n[系统通知结束]",
              "示例回答",
              "[系统通知]\n<runtime-context>配色</runtime-context>\n[系统通知结束]",
              notice,
            ]
          : [question, notice]
      );
      if (!upstream) expect(ctx.messages).toEqual(original);
    }
  );

  it("retries failed recall and never pastes an old expansion over a changed directive", async () => {
    const resolveContext = vi
      .fn(async ({ messages }: VcpContextRequest) => {
        messages[0].content = messages[0].content === raw ? "第一次" : "第二次";
        return { messages };
      })
      .mockRejectedValueOnce(new Error("offline"));
    const processor = createVcpContextProcessor({ resolveContext });
    const run = async (content: string, toolFollowup: boolean) => {
      const ctx = {
        ...context([{ role: "system", sourceId: "preset", content }]),
        toolFollowup,
      };
      await processor.execute(ctx);
      return ctx.messages[0].content;
    };
    expect(await run(raw, false)).toBe(raw);
    expect(await run(raw, true)).toBe("第一次");
    expect(await run(raw, true)).toBe("第一次");
    expect(await run("《《另一本日记本》》", true)).toBe("第二次");
    expect(resolveContext).toHaveBeenCalledTimes(3);
  });

  it("skips remote recall for lightweight statistics and reports the estimate", async () => {
    const resolveContext = vi.fn();
    const ctx = {
      ...context([
        { role: "user", content: "[系统通知]" + raw + "[系统通知结束]" },
      ]),
      previewPurpose: "statistics" as const,
    };
    await createVcpContextProcessor({ resolveContext }).execute(ctx);
    expect(resolveContext).not.toHaveBeenCalled();
    expect(ctx.sharedData.get("hasDeferredVcpMemory")).toBe(true);
    expect(ctx.messages[0].content).toContain(raw);
  });
  it("uses the request route even when tool ownership differs", async () => {
    const resolveContext = vi.fn(async (request: VcpContextRequest) => request);
    const processor = createVcpContextProcessor({ resolveContext });
    await processor.execute({
      ...context([{ role: "system", content: raw }]),
      isVcpRequestChannel: true,
      isVcpTextChannel: false,
    });
    expect(resolveContext).not.toHaveBeenCalled();
    await processor.execute({
      ...context([{ role: "system", content: raw }]),
      isVcpRequestChannel: false,
      isVcpTextChannel: true,
    });
    expect(resolveContext).toHaveBeenCalledOnce();
  });
  it.each([false, true])(
    "reports recall while the request is pending and leaves recall on settlement (failure: %s)",
    async (fail) => {
      const ctx = context([{ role: "system", content: raw }]);
      const report = vi.fn();
      ctx.reportPreparation = report;
      let release!: () => void;
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      const executing = createVcpContextProcessor({
        resolveContext: async (request) => {
          await pending;
          if (fail) throw Error("unavailable");
          return request;
        },
      }).execute(ctx);
      expect(report).toHaveBeenLastCalledWith("正在召回 VCP 记忆…");
      release();
      await executing;
      expect(report).toHaveBeenLastCalledWith("正在准备上下文…");
      expect(ctx.messages[0].content).toBe(raw);
    }
  );
  it("preserves directive flags, long history and native tool exchanges before the current question", async () => {
    const messages: PipelineContext["messages"] = [
      {
        role: "system",
        content: "before [[AIMemo=True]] " + raw + raw + " after",
        sourceId: "preset",
      },
      ...Array.from({ length: 16 }, (_, i) => ({
        role: i % 2 ? ("assistant" as const) : ("user" as const),
        content: `turn${i}:` + "长".repeat(25000),
        sourceType: "session_history" as const,
      })),
      {
        role: "user",
        _historyRole: "assistant",
        content: "[系统提示]{{公共日记本::Last1}}",
      },
      {
        role: "assistant",
        sourceType: "session_history",
        content: [
          {
            type: "tool_use",
            toolUseId: "call",
            toolName: "lookup",
            toolInput: { q: "full" },
          },
        ],
      },
      {
        role: "tool",
        sourceType: "session_history",
        content: [
          {
            type: "tool_result",
            toolResultId: "call",
            toolResultContent: "tool output",
          },
        ],
      },
      { role: "user", sourceType: "session_history", content: "当前问题" },
    ];
    const ctx = context(structuredClone(messages));
    const resolveContext = vi.fn(async (request: VcpContextRequest) => request);
    await createVcpContextProcessor({ resolveContext }).execute(ctx);
    const sent = resolveContext.mock.calls[0][0].messages;
    expect(sent).toHaveLength(messages.length);
    expect(sent.slice(0, 18)).toEqual(
      messages.slice(0, 18).map(({ role, content }) => ({ role, content }))
    );
    expect(sent[18]).toMatchObject({
      role: "assistant",
      tool_calls: [
        { id: "call", function: { name: "lookup", arguments: '{"q":"full"}' } },
      ],
    });
    expect(sent[19]).toEqual({
      role: "tool",
      content: "tool output",
      tool_call_id: "call",
    });
    expect(ctx.messages).toEqual(messages);
  });

  it("keeps ordered block positions when RAG merges and edits the wire body", async () => {
    const parts = [
      { type: "text" as const, id: "a", text: "before " + raw.slice(0, 4) },
      { type: "reasoning" as const, id: "r", text: "private thought" },
      { type: "text" as const, id: "b", text: raw.slice(4) + " after" },
    ];
    const ctx = context([
      {
        role: "system",
        sourceType: "agent_preset",
        content: parts,
        reasoningArtifacts: [
          {
            provider: "gemini",
            kind: "model.parts",
            replayPolicy: "always",
            payload: { parts: [] },
          },
        ],
      },
    ]);
    await createVcpContextProcessor({
      resolveContext: async ({ messages }) => {
        expect(messages[0].content).toEqual([
          { type: "text", text: parts[0].text },
          { type: "text", text: parts[2].text },
        ]);
        messages[0].content = "before retrieved $& after";
        return { messages };
      },
    }).execute(ctx);
    expect(ctx.logs).toEqual([]);
    expect(ctx.messages[0].content).toEqual([
      { ...parts[0], text: "before retrieved $&" },
      parts[1],
      { ...parts[2], text: " after" },
    ]);
    expect(ctx.messages[0].reasoningArtifactsDropped).toBe(true);
    expect(ctx.messages[0].reasoningArtifacts).toBeUndefined();
  });

  it("shares an in-flight image recall with the reply analyzer across scopes", async () => {
    const contextCache = new MemoryTurnCache<LoopExpansion>();
    const resolveContext = vi.fn(async ({ messages }: VcpContextRequest) => {
      messages[1].content = "晴";
      messages[2].content = "日记";
      return { messages, environmentResolved: true };
    });
    const run = async (preview: boolean, signal?: AbortSignal) => {
      const ctx = environmentTurn(false, weather, raw);
      ctx.detail.id = "session";
      const user = { id: "u", role: "user" };
      const reply = { id: "a", role: "assistant" };
      ctx.sharedData.set("pathToUserNode", preview ? [user, reply] : [user]);
      if (preview) ctx.sharedData.set("isPreviewMode", true);
      else ctx.sharedData.set("requestAssistantNodeId", reply.id);
      ctx.messages.unshift({
        role: "user",
        sourceId: user.id,
        sourceType: "session_history",
        content: [{ type: "image", imageBase64: "data:image/png;base64,AQID" }],
      });
      if (preview)
        ctx.messages.push({
          role: "assistant",
          sourceType: "session_history",
          content: "回答",
        });
      const input = { ...ctx, signal };
      await createVcpContextProcessor({ contextCache, resolveContext }).execute(
        input
      );
      return input.messages.slice(1).map((m) => m.content);
    };
    const sending = run(false);
    const close = new AbortController();
    const closed = run(true, close.signal);
    const inspecting = run(true);
    close.abort();
    await expect(closed).rejects.toMatchObject({ name: "AbortError" });
    expect(await sending).toEqual(["晴", "日记"]);
    expect(await inspecting).toEqual(["晴", "日记", "回答"]);
    expect(resolveContext).toHaveBeenCalledOnce();
  });

  it("sends identical user slices for merged history and preview, excluding preset media", async () => {
    const image = (id: string, buffer: ArrayBuffer) => ({
      id,
      name: `${id}.png`,
      type: "image" as const,
      mimeType: "image/png",
      source: {
        kind: "inline" as const,
        base64: Buffer.from(buffer).toString("base64"),
        mimeType: "image/png",
      },
    });
    const preset = image(
      "preset",
      pngFixture(2, 2, () => [0, 0, 0, 255]).buffer
    );
    const user = image("user", longImageFixture().buffer);
    const logger = {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    };
    const root = process.env.AIO_FILE_METADATA_RUNTIME_ROOT!;
    const resolveContext = vi.fn(async (request: VcpContextRequest) => request);
    for (const preview of [false, true]) {
      const ctx = context([
        {
          role: "user",
          sourceType: "merged",
          content: "设定\n问题",
          _attachments: [preset, user],
          _mergedSources: [
            {
              role: "user",
              sourceType: "agent_preset",
              content: "设定",
              _attachments: [preset],
            },
            {
              role: "user",
              sourceType: "session_history",
              content: "问题",
              _attachments: [user],
            },
          ],
        },
        { role: "system", content: raw },
      ]);
      ctx.sharedData.set("isPreviewMode", preview);
      Object.assign(ctx.settings, { requestSettings: {} });
      ctx.agentConfig.parameters = {
        imageCompression: {
          enabled: true,
          maxDimension: 128,
          format: "jpeg",
          quality: 0.8,
        },
      };
      const images = new NodeContextImages(root);
      const scope = images.createScope(
        new NodeContextAttachments({
          root,
          getAssetRoot: vi.fn(),
          getLocalSecurity: vi.fn(),
        }),
        {
          logger,
          slicing: {
            enabled: true,
            aspectRatioThreshold: 3,
            minCutHeight: 100,
          },
        }
      );
      try {
        await createAssetResolver({
          ...scope,
          logger,
          errorHandler: { handle: vi.fn() },
          convertPdfToImages: vi.fn(),
        }).execute(ctx);
        await createVcpContextProcessor({ resolveContext }).execute(ctx);
      } finally {
        await scope.dispose();
        await images.shutdown();
      }
    }
    const [sent, inspected] = resolveContext.mock.calls.map(
      ([request]) => request.messages[0].content
    );
    if (!Array.isArray(sent)) throw Error("Missing user slices");
    expect(sent[0]).toEqual({ type: "text", text: "问题" });
    expect(sent.slice(1)).toEqual(
      Array(4).fill({
        type: "image_url",
        image_url: { url: expect.stringMatching(/^data:image\/jpeg;base64,/) },
      })
    );
    expect(inspected).toEqual(sent);
  });

  it("sends a pure image for recall and keeps the original reference before Base64Memo additions", async () => {
    const ref = { id: "asset-1", name: "pasted-image-123.png", position: 1 };
    const label = "\n\n附件 1 · pasted-image-123.png · asset_id: asset-1";
    const image = {
      type: "image" as const,
      imageBase64: "data:image/png;base64,AQID",
    };
    const ctx = context([
      { role: "system", content: raw },
      {
        role: "user",
        sourceType: "session_history",
        _mediaReferences: [ref],
        content: [{ type: "text", text: label }, image],
        _attachmentPreviews: [
          { id: ref.id, name: ref.name, contentIndices: [1] },
        ],
      },
    ]);
    const resolveContext = vi.fn(async ({ messages }: VcpContextRequest) => {
      const content = messages[1].content;
      if (!Array.isArray(content)) throw Error("missing image");
      messages[1].content = [
        ...content,
        { type: "text", text: "来源：日记" },
        { type: "image_url", image_url: { url: "data:image/png;base64,BAUG" } },
      ];
      return { messages };
    });
    const followup = {
      ...context(structuredClone(ctx.messages)),
      toolFollowup: true,
    };
    let query: unknown;
    const processor = createVcpContextProcessor({
      resolveContext: async (request) => {
        query = request.messages[1].content;
        return resolveContext(request);
      },
    });
    await processor.execute(ctx);
    await processor.execute(followup);
    expect(resolveContext).toHaveBeenCalledOnce();
    expect(followup.messages).toEqual(ctx.messages);
    expect(query).toEqual([
      { type: "image_url", image_url: { url: image.imageBase64 } },
    ]);
    expect(ctx.messages[1].content).toEqual([
      { type: "text", text: label },
      image,
      { type: "text", text: "来源：日记" },
      { type: "image", imageBase64: "data:image/png;base64,BAUG" },
    ]);
    expect(ctx.messages[1]._attachmentPreviews?.[0].contentIndices).toEqual([
      1,
    ]);
  });

  it("keeps quoted IDs and transcripts in recall while user-shaped tool receipts stay local", async () => {
    const refs = [
      { id: "pic", name: "设计.png", position: 1 },
      { id: "wav", name: "录音.wav", position: 2 },
    ];
    const list =
      "\n\n附件 1 · 设计.png · asset_id: pic\n附件 2 · 录音.wav · asset_id: wav";
    const quote = `用户引用${list}\n请解释 asset_id: pic`;
    const ctx = context([
      { role: "system", content: raw },
      {
        role: "user",
        sourceType: "session_history",
        _mediaReferences: refs,
        content: quote + list + "\n转写：海报",
      },
      {
        role: "user",
        _historyRole: "tool",
        sourceType: "session_history",
        _mediaReferences: refs,
        content: "结果" + list,
      },
      { role: "user", sourceType: "session_history", content: list },
    ]);
    const original = structuredClone(ctx.messages);
    const resolveContext = vi.fn(async (request: VcpContextRequest) => request);
    await createVcpContextProcessor({ resolveContext }).execute(ctx);
    expect(
      resolveContext.mock.calls[0][0].messages.map((m) => m.content)
    ).toEqual([raw, quote + "\n转写：海报", list]);
    expect(ctx.messages).toEqual(original);
  });

  it("accepts native text merging and Base64Memo additions while preserving existing media and local metadata", async () => {
    const ctx = context([
      { role: "system", sourceId: "preset", content: raw },
      {
        role: "user",
        sourceId: "question",
        sourceType: "session_history",
        _attachmentPreviews: [
          { id: "image", name: "image.png", contentIndices: [1] },
          { id: "audio", name: "audio.wav", contentIndices: [3] },
          { id: "video", name: "video.mp4", contentIndices: [4] },
          { id: "document", name: "document.pdf", contentIndices: [5] },
        ],
        content: [
          { type: "text", text: "first" },
          { type: "image", imageBase64: "data:image/png;base64,AQID" },
          { type: "text", text: "second" },
          {
            type: "audio",
            source: { type: "base64", media_type: "audio/wav", data: "AA==" },
          },
          {
            type: "video",
            source: {
              type: "file_uri",
              mime_type: "video/mp4",
              file_uri: "https://example.test/video.mp4",
            },
          },
          {
            type: "document",
            source: {
              type: "base64",
              media_type: "application/pdf",
              data: "JVBERg==",
            },
          },
        ],
      },
    ]);
    const before = structuredClone(ctx.messages);
    await createVcpContextProcessor({
      resolveContext: async ({ messages }) => {
        expect(messages[1].content).toMatchObject([
          { type: "text", text: "first" },
          { type: "image_url" },
          { type: "text", text: "second" },
          { type: "input_audio" },
          { type: "image_url" },
          { type: "file" },
        ]);
        messages[0].content = "retrieved $& " + raw;
        const parts = messages[1].content as Exclude<
          (typeof messages)[1]["content"],
          string | null
        >;
        messages[1].content = [
          { type: "text", text: "firstsecond + native" },
          ...parts.filter((part) => part.type !== "text"),
          {
            type: "image_url",
            image_url: { url: "data:image/jpeg;base64,NEW" },
          },
        ];
        return { messages };
      },
    }).execute(ctx);
    expect(ctx.logs).toEqual([]);
    expect(ctx.messages[0]).toEqual({
      ...before[0],
      _vcpExpanded: true,
      _vcpOriginalLength: raw.length,
      content: "retrieved $& " + raw,
    });
    const original = before[1].content as Exclude<
      (typeof before)[1]["content"],
      string
    >;
    expect(ctx.messages[1]).toEqual({
      ...before[1],
      _vcpExpanded: true,
      _vcpOriginalLength: "firstsecond".length,
      _attachmentPreviews: [
        { id: "image", name: "image.png", contentIndices: [1] },
        { id: "audio", name: "audio.wav", contentIndices: [2] },
        { id: "video", name: "video.mp4", contentIndices: [3] },
        { id: "document", name: "document.pdf", contentIndices: [4] },
      ],
      content: [
        { type: "text", text: "firstsecond + native" },
        ...original.filter((part) => part.type !== "text"),
        { type: "image", imageBase64: "data:image/jpeg;base64,NEW" },
      ],
    });
  });

  it.each([
    "[[研究知识库]]",
    "[[VCP元思考]]",
    "[[AIMemo=True]]",
    "[[VCPTimeLine::公共]]",
    "[系统提示]{{公共日记本::Last1}}",
  ])("delegates directive interpretation: %s", async (content) => {
    const resolveContext = vi.fn(async (request: VcpContextRequest) => request);
    await createVcpContextProcessor({ resolveContext }).execute(
      context([
        {
          role: content.startsWith("[系统提示]") ? "user" : "system",
          sourceType: "agent_preset",
          content,
        },
      ])
    );
    expect(resolveContext).toHaveBeenCalledOnce();
  });

  it("leaves ordinary chats and upstream VCP channels alone", async () => {
    const resolveContext = vi.fn();
    const processor = createVcpContextProcessor({ resolveContext });
    await processor.execute(
      context([{ role: "user", content: "ordinary question" }])
    );
    const ctx = context([{ role: "system", content: raw }]);
    await processor.execute({ ...ctx, isVcpTextChannel: true });
    expect(resolveContext).not.toHaveBeenCalled();
    expect(ctx.messages[0].content).toBe(raw);
  });

  it.each([
    async () => ({ messages: [] }),
    async () => {
      throw new Error("disconnected");
    },
  ])(
    "preserves original context and reports failures",
    async (resolveContext) => {
      const ctx = context([
        { role: "system", content: raw },
        { role: "user", content: "question" },
      ]);
      const before = structuredClone(ctx.messages);
      await createVcpContextProcessor({ resolveContext }).execute(ctx);
      expect(ctx.logs).toMatchObject([{ level: "warn" }]);
      expect(ctx.messages).toEqual(before);
    }
  );

  it("resolves an environment-only request and preserves the upstream template for VCP routes", async () => {
    const source = createVcpEnvironmentAnchor();
    const ctx = context([
      {
        role: "system",
        content: "{{Festival}}",
        sourceId: source.id,
        _preserveMessageBoundary: true,
      },
    ]);
    ctx.agentConfig.presetMessages = [source];
    const resolveContext = vi.fn(async (request: VcpContextRequest) => ({
      messages: request.messages.map((message) => ({
        ...message,
        content: "农历冬月",
      })),
      environmentResolved: true,
    }));
    const processor = createVcpContextProcessor({ resolveContext });
    await processor.execute({ ...ctx, isVcpRequestChannel: true });
    expect(resolveContext).not.toHaveBeenCalled();
    expect(ctx.messages[0].content).toBe("{{Festival}}");
    await processor.execute(ctx);
    expect(resolveContext).toHaveBeenCalledOnce();
    expect(ctx.messages[0].content).toBe("农历冬月");
  });

  it("targets only the isolated environment source and combines its expansion with recall", async () => {
    const source = createVcpEnvironmentAnchor();
    const ctx = context([
      { role: "system", content: "{{Date}}" },
      {
        role: "system",
        content: "{{Date}}",
        sourceId: source.id,
        _preserveMessageBoundary: true,
      },
      { role: "user", sourceType: "session_history", content: "{{Date}}" },
      { role: "user", content: "[系统通知]" + raw },
    ]);
    ctx.agentConfig.presetMessages = [source];
    ctx.agentConfig.modelId = "bound-model";
    const resolveContext = vi.fn(async (request: VcpContextRequest) => {
      request.messages[0].content = "today";
      request.messages[2].content = "memo";
      return { messages: request.messages, environmentResolved: true };
    });
    const processor = createVcpContextProcessor({ resolveContext });
    await processor.execute(ctx);
    expect(resolveContext).toHaveBeenCalledOnce();
    expect(resolveContext.mock.calls[0][0]).toMatchObject({
      environment: [0],
      model: "bound-model",
    });
    expect(ctx.messages.map((m) => m.content)).toEqual([
      "{{Date}}",
      "today",
      "{{Date}}",
      "memo",
    ]);
    expect(ctx.logs).toEqual([]);
    await processor.execute(ctx);
    expect(resolveContext).toHaveBeenCalledOnce();
  });

  it("discards cancelled results without changing messages", async () => {
    const abort = new AbortController();
    const ctx = {
      ...context([{ role: "system", content: raw }]),
      signal: abort.signal,
    };
    await expect(
      createVcpContextProcessor({
        resolveContext: async (request) => {
          abort.abort();
          return request;
        },
      }).execute(ctx)
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(ctx.messages[0].content).toBe(raw);
    expect(ctx.logs).toEqual([]);
  });
});
