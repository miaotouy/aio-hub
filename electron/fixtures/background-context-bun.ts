// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import assert from "node:assert/strict";
import { createPreviewBuilder } from "../../src/tools/llm-chat/core/context-utils/preview-runtime";
import { DEFAULT_SETTINGS } from "../../src/tools/llm-chat/config/defaultSettings";
import { CONTEXT_ANCHORS } from "../../src/shared/chat/anchors";
import { TokenCalculatorEngine } from "../../src/tools/token-calculator/core/tokenCalculatorEngine";
import type { PipelineContext } from "../../src/tools/llm-chat/types/pipeline";
import fs from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { BackgroundHostClient } from "../../src/background-runtime/host/client";
import { BackgroundRuntimeServices } from "../../src/background-runtime/services";
import type { HostServiceResponse } from "../../src/background-runtime/host/protocol";
import type { PipelineAttachment } from "../../src/tools/llm-chat/types/pipeline-attachment";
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
      getAssetById: (id, signal) =>
        host.call("context.assets.get", { id }, signal),
      getAssetRoot: (signal) =>
        host.call("context.assets.root", undefined, signal),
      getLocalSecurity: (signal) =>
        host.call("context.files.policy", undefined, signal),
    });
    const contexts = services.contexts!;
    const models = [
      {
        id: "fixture-gpt4o",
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
      "fixture-gpt4o",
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
        modelId: "fixture-gpt4o",
        profileId: "profile",
        parameters: {},
      },
      sharedData: new Map([
        ["anchorDefinitions", CONTEXT_ANCHORS],
        [
          "profile",
          {
            name: "Saved profile",
            models: [{ id: "fixture-gpt4o", name: "Saved model" }],
          },
        ],
      ] as Array<[string, unknown]>),
      logs: [],
      timestamp: 1234,
    } as unknown as PipelineContext);
    assert.equal(preview.statistics.totalTokenCount, 1024);
    assert.equal(preview.chatHistory[0].content, "hello world");
    assert.equal(preview.agentInfo.modelName, "Saved model");
    first.dispose();
    await assert.rejects(async () => first.getAssetById("fixture"));
    await assert.rejects(first.getImageDimensions(original));
    assert.equal(
      (await second.tokens.calculateTokens("hello world", "fixture-gpt4o"))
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
    await services.shutdown();
    await canceled;
    await assert.rejects(
      second.tokens.calculateTokens("hello world", "fixture-gpt4o")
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
