// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { installPdfRuntimeFixture } from "./fixtures/pdf-runtime";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { createInterface } from "node:readline";
import { expect, it } from "vitest";
import { createBackgroundHostServices } from "./background-host-services";
import { ContextFilePolicyReader } from "./context-file-policy";
import { installRasterRuntimeFixture } from "./fixtures/raster-image";
import { installBundledTokenizerFixture } from "./fixtures/tokenizer-assets";
import type { HostServiceRequest } from "../src/background-runtime/host/protocol";

// Protects the production CJS/Bun boundary: actual N-API codecs, tokenizer assets,
// private host replies, refreshed file policy and owner-driven cancellation/exit.
it("preserves context capabilities and shutdown in a bundled Bun process", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-bun-context-"));
  const runtimeRoot = await installRasterRuntimeFixture();
  let child: ReturnType<typeof spawn> | undefined;
  let exited: Promise<number | null> | undefined;
  try {
    await installPdfRuntimeFixture(runtimeRoot);
    await installBundledTokenizerFixture(
      path.join(runtimeRoot, "renderer/tokenizers")
    );
    const bundle = path.join(root, "context.cjs");
    await promisify(execFile)(
      "bun",
      [
        "build",
        "electron/fixtures/background-context-bun.ts",
        "--target=bun",
        "--format=cjs",
        "--outfile",
        bundle,
      ],
      { windowsHide: true, timeout: 30_000 }
    );
    const calls: string[] = [];
    let recallReads = 0;
    const handler = createBackgroundHostServices({
      knowledge: {
        run: async (command) => {
          if (command === "knowledge_search")
            return [
              {
                sourceType: "knowledge",
                libraryId: "allowed",
                libraryName: "Current Knowledge library",
                documentId: "doc",
                sourcePath: "guide.md",
                title: "Guide",
                tags: [],
                chunkId: "chunk",
                chunkIndex: 0,
                content: "Bun native Knowledge fact",
                score: 1,
                signals: [],
              },
            ];
          if (command !== "knowledge_list_libraries")
            throw Error("unexpected knowledge command");
          return [
            {
              id: "allowed",
              name: "Current Knowledge library",
              documentCount: 2,
            },
            { id: "private", name: "Private library", documentCount: 9 },
          ];
        },
      },
      recall: {
        run: async (command) => {
          if (command !== "recall_get_entries")
            throw Error("unexpected Recall command");
          return [
            {
              id: "entry",
              key: "Saved fact",
              content: recallReads++
                ? "Edited Recall fact"
                : "First Recall fact",
              recallId: "allowed",
              recallName: "Saved Recall",
              enabled: true,
              tags: [],
              assets: [],
              priority: 100,
              createdAt: 1,
              updatedAt: 1,
            },
          ];
        },
      },
      environment: { root, runtimeRoot },
      files: new ContextFilePolicyReader(root, async () => [root]),
      assets: {
        getRoot: async () => path.join(root, "assets"),
        getById: async (id) =>
          id === "fixture"
            ? ({
                id,
                name: "fixture image.png",
              } as import("../src/types/asset-management").Asset)
            : null,
      },
      configuration: {
        load: async () => {
          throw new Error("unexpected credential read");
        },
      },
      keys: {
        run: async () => {
          throw new Error("unexpected key operation");
        },
      },
    });
    child = spawn("bun", [bundle], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    exited = new Promise((resolve, reject) => {
      child!.once("error", reject);
      child!.once("close", resolve);
    });
    let stderr = "";
    const results: unknown[] = [];
    child.stderr!.setEncoding("utf8").on("data", (chunk) => {
      stderr += chunk;
    });
    const lines = createInterface({ input: child.stdout! });
    const pending = new Set<Promise<void>>();
    let wireError: unknown;
    lines.on("line", (line) => {
      try {
        const message = JSON.parse(line);
        if (message.type === "result") {
          results.push(message);
          return;
        }
        if (message.type !== "host-request")
          throw new Error("Unexpected context fixture frame");
        calls.push(message.method);
        const reply = handler(message as HostServiceRequest)
          .then(
            (result) => ({
              type: "host-response",
              id: message.id,
              ok: true,
              result,
            }),
            () => ({
              type: "host-response",
              id: message.id,
              ok: false,
              error: {
                code: "HOST_SERVICE_FAILED",
                message: "fixture host error",
              },
            })
          )
          .then((response) => {
            child!.stdin!.write(JSON.stringify(response) + "\n");
          });
        pending.add(reply);
        void reply.then(
          () => pending.delete(reply),
          (error) => {
            wireError = error;
            pending.delete(reply);
          }
        );
      } catch (error) {
        wireError = error;
        child!.kill();
      }
    });
    const timer = setTimeout(() => child!.kill(), 45_000);
    try {
      expect(await exited, stderr).toBe(0);
    } finally {
      clearTimeout(timer);
      lines.close();
    }
    await Promise.allSettled([...pending]);
    expect(wireError).toBeUndefined();
    expect(results).toEqual([
      expect.objectContaining({
        engine: "bun",
        dimensions: expect.objectContaining({ width: 80, height: 800 }),
        slices: 4,
        budget: 1022,
        assetName: "fixture image.png",
        previewTokens: 1024,
        formats: ["png", "jpeg", "webp"],
        pdfImages: true,
        pdfTextRead: true,
        knowledgeDirectory: true,
        knowledgeSearch: true,
        officeImages: true,
        recall: true,
        assembledContent: "Saved in Bun\n\n---\n\nAccepted Agent / Saved model",
      }),
    ]);
    expect(calls[0]).toBe("host.initialize");
    expect(calls).toContain("context.files.policy");
    expect(calls).toContain("context.assets.root");
    expect(calls).toContain("context.assets.get");
    expect(
      calls.every((method) =>
        [
          "host.initialize",
          "context.files.policy",
          "context.assets.root",
          "context.assets.get",
          "context.recall.run",
          "context.knowledge.listLibraries",
          "context.knowledge.run",
        ].includes(method)
      )
    ).toBe(true);
  } finally {
    if (child && child.exitCode === null) child.kill();
    await exited?.catch(() => {});
    for (const [target, prefix] of [
      [root, "aio-bun-context-"],
      [runtimeRoot, "aio-raster-addon-"],
    ]) {
      if (
        path.dirname(target) !== os.tmpdir() ||
        !path.basename(target).startsWith(prefix)
      )
        throw new Error("Unexpected fixture cleanup path");
      await fs.rm(target, { recursive: true, force: true });
    }
  }
}, 90_000);
