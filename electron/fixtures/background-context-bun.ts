// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  contextKnowledgeRequest,
  type ContextKnowledgeRequest,
} from "../../src/background-runtime/host/context-knowledge";

import { contextRecallRequest } from "../../src/background-runtime/host/context-recall";
import { pdfFixture } from "./pdf";
import assert from "node:assert/strict";
import JSZip from "jszip";
import {
  DEFAULT_AGENT_EXTENSION_CONFIG,
  DEFAULT_TOOL_CALL_CONFIG,
} from "../../src/shared/agents/types";
import { BACKGROUND_RUNTIME_PROTOCOL_VERSION } from "../../src/background-runtime/protocol";
import type { ContextPreviewData } from "../../src/shared/chat/context";
import { textMessageParts } from "../../src/shared/chat/content";
import { createPreviewBuilder } from "../../src/backend/chat/context-utils/preview-runtime";
import { DEFAULT_SETTINGS } from "../../src/shared/chat/default-settings";
import { CONTEXT_ANCHORS } from "../../src/shared/chat/anchors";
import { TokenCalculatorEngine } from "../../src/shared/tokenizers/token-calculator-engine";
import type { PipelineContext } from "../../src/shared/chat/pipeline/types";
import fs from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { BackgroundHostClient } from "../../src/background-runtime/host/client";
import { BackgroundRuntimeServices } from "../../src/background-runtime/services";
import type { HostServiceResponse } from "../../src/background-runtime/host/protocol";
import type { PipelineAttachment } from "../../src/shared/chat/pipeline-attachment";
import { longImageFixture } from "./raster-image";

async function main() {
  const write = (value: unknown) =>
    process.stdout.write(JSON.stringify(value) + "\n");
  const lines = createInterface({ input: process.stdin });
  const host = new BackgroundHostClient(write);
  lines.on("line", (line) =>
    host.receive(JSON.parse(line) as HostServiceResponse)
  );
  let services: BackgroundRuntimeServices | undefined;
  try {
    const environment = await host.call("host.initialize", undefined);
    const { root, runtimeRoot } = environment;
    services = new BackgroundRuntimeServices(root, undefined, undefined, {
      runtimeRoot,
      knowledge: async <T>(
        request: ContextKnowledgeRequest,
        signal?: AbortSignal
      ) =>
        (await host.call(
          "context.knowledge.run",
          contextKnowledgeRequest(request),
          signal,
          { waitForCompletion: true }
        )) as T,
      listKnowledgeLibraries: (signal) =>
        host.call("context.knowledge.listLibraries", undefined, signal, {
          waitForCompletion: true,
        }),
      recall: async <T>(
        command: string,
        args?: Record<string, unknown>,
        signal?: AbortSignal
      ) =>
        (await host.call(
          "context.recall.run",
          contextRecallRequest({ command, args: args ?? {} }),
          signal,
          { waitForCompletion: true }
        )) as T,
      getAssetById: (id, signal) =>
        host.call("context.assets.get", { id }, signal, {
          waitForCompletion: true,
        }),
      getAssetRoot: (signal) =>
        host.call("context.assets.root", undefined, signal, {
          waitForCompletion: true,
        }),
      getLocalSecurity: (signal) =>
        host.call("context.files.policy", undefined, signal, {
          waitForCompletion: true,
        }),
    });
    const contexts = services.contexts!;
    const models = [
      {
        id: "gpt-4o-fixture",
        tokenizerProfileId: "gpt4o",
        capabilities: {
          vision: true,
          visionTokenCost: {
            calculationMethod: "openai_tile" as const,
            parameters: { baseCost: 85, tileCost: 170, tileSize: 512 },
          },
        },
      },
    ];
    const warnings: unknown[] = [];
    const logger = { warn: (...args: unknown[]) => warnings.push(args) };
    const setPolicy = async (allowed: boolean) => {
      const file = path.join(root, "aio-file-operator/config.json");
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(
        file,
        JSON.stringify({
          allowedDirectories: allowed ? [root] : [],
          blackListRules: [],
        }),
        "utf8"
      );
    };
    await setPolicy(true);
    const file = path.join(root, "long.png");
    await fs.writeFile(file, Buffer.from(longImageFixture().buffer));
    const attachment: PipelineAttachment = {
      id: "long",
      name: "long.png",
      type: "image",
      mimeType: "image/png",
      source: { kind: "local-file", path: file },
    };
    const slicing = {
      enabled: true,
      aspectRatioThreshold: 3,
      minCutHeight: 120,
    };
    const preparing = contexts.createScope({ models, slicing, logger });
    slicing.enabled = false;
    const first = await preparing;
    const second = await contexts.createScope({ models, logger });
    const metadata = await first.getAssetById("fixture");
    assert.equal(metadata?.name, "fixture image.png");
    assert.equal(await first.getAssetById("missing"), null);
    const original = await first.getAttachmentBuffer(attachment);
    const dimensions = await first.getImageDimensions(original);
    assert.equal(dimensions.width, 80);
    assert.equal(dimensions.height, 800);
    const slices = await first.processImageSlices(
      attachment,
      original,
      {},
      (data) => first.getImageDimensions(data).then((value) => [value])
    );
    assert.equal(slices.length, 4);
    const budget = await first.tokens.calculateMessageTokens(
      "hello world",
      "gpt-4o-fixture",
      [attachment]
    );
    assert.equal(budget.textTokenCount, 2);
    assert.equal(budget.imageTokenCount, 1020);
    assert.equal(budget.count, 1022);
    assert.equal(budget.isEstimated, false);
    const formats: string[] = [];
    for (const format of ["png", "jpeg", "webp"] as const) {
      const encoded = await first.resizeImage(original, {
        maxWidth: 40,
        maxHeight: 400,
        format,
      });
      const result = await first.getImageDimensions(encoded);
      assert.equal(result.width, 40);
      assert.equal(result.height, 400);
      formats.push(format);
    }
    await setPolicy(false);
    await assert.rejects(first.getAttachmentBuffer(attachment), /白名单/);
    await setPolicy(true);
    await fs.writeFile(file, "changed after snapshot");
    assert.deepEqual(await first.getAttachmentBuffer(attachment), original);
    const assetDirectory = path.join(root, "assets/images");
    await fs.mkdir(assetDirectory, { recursive: true });
    await fs.writeFile(
      path.join(assetDirectory, "fixture.png"),
      Buffer.from(original)
    );
    const asset: PipelineAttachment = {
      ...attachment,
      source: { kind: "asset-library", path: "images/fixture.png" },
    };
    assert.deepEqual(await second.getAttachmentBuffer(asset), original);
    await assert.rejects(
      second.getAttachmentBuffer({
        ...asset,
        source: { kind: "asset-library", path: "../outside.png" },
      })
    );
    const preview = await createPreviewBuilder({
      getContextTokenCalculator: () => first.tokens,
      getAssetById: (id) => first.getAssetById(id),
      resolveAttachmentsBatch: async (assets) =>
        assets.map((asset) => ({ type: "media" as const, asset })),
      transcription: { getTranscriptionStatus: () => "none" },
      media: new TokenCalculatorEngine(),
    }).buildPreviewDataFromContext({
      messages: [
        {
          role: "system",
          content: "hello world",
          sourceType: "agent_preset",
          _attachments: [attachment],
        },
        {
          role: "user",
          content: "hello world",
          sourceType: "session_history",
          sourceId: "leaf",
        },
      ],
      index: { id: "session" },
      detail: {
        id: "session",
        nodes: { leaf: { id: "leaf", content: "original long text" } },
      },
      settings: DEFAULT_SETTINGS,
      agentConfig: {
        id: "agent",
        modelId: "gpt-4o-fixture",
        profileId: "profile",
        parameters: {},
      },
      sharedData: new Map([
        ["anchorDefinitions", CONTEXT_ANCHORS],
        [
          "profile",
          {
            name: "Saved profile",
            models: [{ id: "gpt-4o-fixture", name: "Saved model" }],
          },
        ],
      ] as Array<[string, unknown]>),
      logs: [],
      timestamp: 1234,
    } as unknown as PipelineContext);
    assert.equal(preview.statistics.totalTokenCount, 1024);
    assert.equal(preview.chatHistory[0].content, "hello world");
    assert.equal(preview.agentInfo.modelName, "Saved model");
    const owner = services.backend!;
    await owner.agents.save({
      operationId: crypto.randomUUID(),
      expectedRevision: null,
      agent: {
        id: "preview-agent",
        name: "Accepted Agent",
        profileId: "profile",
        modelId: "gpt-4o-fixture",
        parameters: {},
        createdAt: "2026-11-07",
        presetMessages: [
          {
            id: "history",
            parentId: null,
            childrenIds: [],
            role: "system",
            content: textMessageParts(""),
            type: "chat_history",
            status: "complete",
          },
        ],
        greetings: [],
        toolCallConfig: structuredClone(DEFAULT_TOOL_CALL_CONFIG),
        extensionConfig: structuredClone(DEFAULT_AGENT_EXTENSION_CONFIG),
      },
    });
    await owner.sessions.save({
      operationId: crypto.randomUUID(),
      expectedRevision: null,
      session: {
        id: "session",
        name: "Saved",
        createdAt: "2026-11-07",
        updatedAt: "2026-11-07",
        messageCount: 1,
        rootNodeId: "root",
        activeLeafId: "user",
        history: [],
        historyIndex: -1,
        nodes: {
          root: {
            id: "root",
            parentId: null,
            childrenIds: ["user"],
            content: textMessageParts(""),
            role: "system",
            status: "complete",
          },
          user: {
            id: "user",
            parentId: "root",
            childrenIds: [],
            content: textMessageParts("Saved in Bun"),
            role: "user",
            status: "complete",
          },
        },
      },
    });
    const savedConfig = await services.configuration!.load();
    await services.configuration!.save(
      [
        {
          id: "profile",
          name: "Saved channel",
          type: "new-api",
          enabled: true,
          baseUrl: "https://fixture.invalid",
          apiKeys: ["fixture-private-key"],
          models: [{ ...models[0], name: "Saved model" }],
        },
      ],
      savedConfig.revision
    );
    const before = await owner.sessions.get("session");
    const response = await services.dispatch(
      {
        protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
        id: "preview",
        method: "chat.previewContext",
        payload: {
          requestId: "preview",
          sessionId: "session",
          targetNodeId: "user",
          agent: { id: "preview-agent" },
          pendingInput: { text: "{{char}} / {{modelName}}" },
        },
      },
      {}
    );
    assert.equal(response.ok, true, JSON.stringify(response));
    const assembled = (response as { result: ContextPreviewData }).result;
    assert.equal(
      assembled.finalMessages?.at(-1)?.content,
      "Saved in Bun\n\n---\n\nAccepted Agent / Saved model"
    );
    assert.ok((assembled.statistics.totalTokenCount ?? 0) > 0);
    assert.equal(
      JSON.stringify(assembled).includes("fixture-private-key"),
      false
    );
    assert.deepEqual(await owner.sessions.get("session"), before);
    // Real Office parsing and inline image assembly use the same production processors.
    for (const text of ["Office first version", "Office changed version"]) {
      const zip = new JSZip();
      zip.file(
        "ppt/slides/slide1.xml",
        "<p:sld><a:t>" + text + "</a:t></p:sld>"
      );
      zip.file(
        "ppt/media/image1.png",
        new Uint8Array(longImageFixture().buffer)
      );
      const base64 = await zip.generateAsync({ type: "base64" });
      const mimeType =
        "application/vnd.openxmlformats-officedocument.presentationml.presentation";
      const officeResponse = await services.dispatch(
        {
          protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
          id: crypto.randomUUID(),
          method: "chat.previewContext",
          payload: {
            requestId: crypto.randomUUID(),
            sessionId: "session",
            targetNodeId: "user",
            agent: { id: "preview-agent" },
            pendingInput: {
              attachments: [
                {
                  id: "same-office-id",
                  type: "document",
                  name: "slides.pptx",
                  path: "",
                  mimeType,
                  inlineData: { base64, mimeType },
                },
              ],
            },
          },
        },
        {}
      );
      assert.equal(officeResponse.ok, true, JSON.stringify(officeResponse));
      const value = (officeResponse as { result: ContextPreviewData }).result;
      assert.ok(JSON.stringify(value.finalMessages).includes(text));
      const parts =
        value.finalMessages?.flatMap((message) =>
          Array.isArray(message.content) ? message.content : []
        ) ?? [];
      assert.ok(parts.some((part) => part.type === "image"));
      assert.deepEqual(await owner.sessions.get("session"), before);
    }
    const savedAgent = await owner.agents.get("preview-agent");
    assert.ok(savedAgent);
    await owner.agents.save({
      operationId: crypto.randomUUID(),
      expectedRevision: savedAgent.repositoryRevision!,
      agent: {
        ...savedAgent,
        recallConfig: {
          enabled: true,
          bindings: [
            {
              recallId: "allowed",
              recallName: "Saved Recall",
              enabled: true,
              when: "static",
              whenParams: ["entry"],
            },
          ],
        },
        presetMessages: [
          {
            id: "recall",
            parentId: null,
            childrenIds: [],
            role: "system",
            content: textMessageParts("{{recall_list}}\n{{recall}}"),
            status: "complete",
          },
          ...(savedAgent.presetMessages ?? []),
        ],
      },
    });
    // Identical previews reuse Recall results. A new draft reads the edited entry.
    for (const [pendingInput, expected] of [
      [undefined, "First Recall fact"],
      [{ text: "Follow-up question" }, "Edited Recall fact"],
    ] as const) {
      const result = await services.chatContexts!.preview({
        requestId: crypto.randomUUID(),
        sessionId: "session",
        targetNodeId: "user",
        agent: { id: "preview-agent" },
        pendingInput,
      });
      assert.ok(JSON.stringify(result?.finalMessages).includes(expected));
      assert.deepEqual(await owner.sessions.get("session"), before);
    }
    const accepted = await owner.agents.get("preview-agent");
    assert.ok(accepted);
    await owner.agents.save({
      operationId: crypto.randomUUID(),
      expectedRevision: accepted.repositoryRevision!,
      agent: {
        ...accepted,
        recallConfig: { enabled: false, bindings: [] },
        toolCallConfig: {
          ...structuredClone(DEFAULT_TOOL_CALL_CONFIG),
          enabled: true,
          toolToggles: { knowledge: true },
          defaultAutoApprove: true,
        },
        knowledgeAccess: {
          enabled: true,
          allowedLibraryIds: ["allowed", "deleted"],
          allowSearchAll: true,
          allowDocumentRead: true,
          allowResearch: false,
        },
        presetMessages: [
          {
            id: "directory",
            parentId: null,
            childrenIds: [],
            content: textMessageParts("{{knowledge_list}}"),
            role: "system",
            status: "complete",
          },
          {
            id: "history",
            parentId: null,
            childrenIds: [],
            content: textMessageParts(""),
            role: "system",
            type: "chat_history",
            status: "complete",
          },
        ],
      },
    });
    const searchReceipt = await owner.tools.submitAgent({
      operationId: crypto.randomUUID(),
      agent: { id: "preview-agent" },
      toolId: "knowledge",
      method: "search",
      args: {
        query: "Bun native Knowledge",
        strategy: "keyword",
        libraryIds: ["allowed"],
      },
    });
    let searched;
    for (let n = 0; n < 100; n++) {
      searched = (await owner.tools.read(searchReceipt.id)).snapshot;
      if (["completed", "failed"].includes(searched.status)) break;
      await Bun.sleep(10);
    }
    assert.equal(
      searched?.status,
      "completed",
      JSON.stringify(searched?.error)
    );
    assert.ok(
      JSON.stringify(searched?.result).includes("Bun native Knowledge fact")
    );
    const pdf = pdfFixture();
    const pdfFile = path.join(root, "file-tool.pdf");
    await fs.writeFile(pdfFile, pdf);
    const pdfReadReceipt = await owner.tools.submitUser({
      operationId: crypto.randomUUID(),
      toolId: "aio-file-operator",
      method: "read_file",
      args: { path: pdfFile, startLine: 3, endLine: 3 },
    });
    let pdfRead;
    for (let n = 0; n < 200; n++) {
      pdfRead = (await owner.tools.read(pdfReadReceipt.id)).snapshot;
      if (["completed", "failed"].includes(pdfRead.status)) break;
      await Bun.sleep(10);
    }
    assert.ok(pdfRead);
    assert.equal(pdfRead.status, "completed", JSON.stringify(pdfRead));
    assert.equal(
      (pdfRead.result as { data: { content: string } }).data.content,
      "Page 2"
    );
    assert.equal(
      (pdfRead.result as { data: { pageCount: number } }).data.pageCount,
      2
    );
    const pdfPreview = await services.chatContexts!.preview({
      requestId: crypto.randomUUID(),
      sessionId: "session",
      targetNodeId: "user",
      agent: { id: "preview-agent" },
      pendingInput: {
        attachments: [
          {
            id: "pdf",
            name: "pages.pdf",
            path: "",
            type: "document",
            mimeType: "application/pdf",
            inlineData: {
              base64: pdf.toString("base64"),
              mimeType: "application/pdf",
            },
          },
        ],
      },
    });
    assert.ok(pdfPreview);
    const final = JSON.stringify(pdfPreview.finalMessages);
    assert.ok(final.includes("Current Knowledge library"));
    assert.ok(final.includes("状态=已删除"));
    assert.equal(final.includes("Private library"), false);
    const pdfParts =
      pdfPreview.finalMessages?.flatMap((message) =>
        Array.isArray(message.content) ? message.content : []
      ) ?? [];
    assert.equal(pdfParts.filter((part) => part.type === "image").length, 2);
    assert.deepEqual(await owner.sessions.get("session"), before);
    first.dispose();
    await assert.rejects(async () => first.getAssetById("fixture"));
    await assert.rejects(first.getImageDimensions(original));
    assert.equal(
      (await second.tokens.calculateTokens("hello world", "gpt-4o-fixture"))
        .count,
      2
    );
    const abort = new AbortController();
    abort.abort(new Error("fixture canceled"));
    await assert.rejects(
      contexts.createScope({ models, logger, signal: abort.signal }),
      /fixture canceled/
    );
    const pending = contexts.createScope({ models, logger });
    const canceled = assert.rejects(pending);
    await contexts.shutdown();
    await services.shutdown();
    await canceled;
    await assert.rejects(
      second.tokens.calculateTokens("hello world", "gpt-4o-fixture")
    );
    await assert.rejects(contexts.createScope({ models, logger }), /关闭/);
    assert.equal(warnings.length, 0);
    write({
      type: "result",
      engine: "bun",
      bunVersion: Bun.version,
      dimensions,
      slices: slices.length,
      budget: budget.count,
      assetName: metadata?.name,
      previewTokens: preview.statistics.totalTokenCount,
      formats,
      pdfImages: true,
      pdfTextRead: true,
      knowledgeDirectory: true,
      knowledgeSearch: true,
      officeImages: true,
      recall: true,
      assembledContent: assembled.finalMessages?.at(-1)?.content,
    });
  } finally {
    await services?.shutdown();
    host.close();
    lines.close();
    process.stdin.destroy();
  }
}
void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
