// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import type { WireRequest, TransportOptions } from "@aiohub/llm-core";
import { BackgroundRuntimeServices } from "../../background-runtime/services";
import { BACKGROUND_RUNTIME_PROTOCOL_VERSION } from "../../background-runtime/protocol";
import { createBackendToolsClient } from "../../shared/runtime/tool-client";
import {
  AGENT_ASSET_DESCRIPTION_TOOL,
  type AssetDescriptionBatchResult,
} from "../../shared/runtime/agent-asset-descriptions";
import { validateDescriptionBatch } from "./asset-descriptions";
let root: string,
  runtime: BackgroundRuntimeServices,
  requests: WireRequest[],
  reply: (request: WireRequest, options: TransportOptions) => Promise<string>;
const disposed = vi.fn();
const call = async <T = unknown>(
  method: string,
  payload: unknown
): Promise<T> => {
  const response = await runtime.dispatch(
    {
      protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
      id: crypto.randomUUID(),
      method,
      payload,
    },
    {}
  );
  if (!response.ok)
    throw Object.assign(
      Error(response.error?.message ?? "后台调用失败"),
      response.error
    );
  return response.result as T;
};
const client = () =>
  createBackendToolsClient({
    call: async (method, payload) => call(method, payload),
  });
const asset = (id: string) => ({
  id,
  path: "assets/" + id + ".txt",
  filename: id + ".txt",
  type: "file" as const,
});
const args = (ids = ["one", "two", "three"]) => ({
  agentId: "draft-agent",
  assets: ids.map(asset),
  groups: [],
});
const setPrompt = async (prompt: string) => {
  const s = await runtime.backend!.assetDescriptionSettings.read();
  await runtime.backend!.assetDescriptionSettings.save({
    operationId: crypto.randomUUID(),
    expectedRevision: s.revision,
    config: { prompt },
  });
};
const setModel = async (model: string) => {
  const s = await runtime.backend!.transcriptionSettings.read();
  s.config.modelIdentifier = "profile:" + model;
  await runtime.backend!.transcriptionSettings.save({
    operationId: crypto.randomUUID(),
    expectedRevision: s.revision,
    config: s.config,
  });
};
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-asset-description-"));
  requests = [];
  disposed.mockReset();
  reply = async () => "资产短描述";
  runtime = new BackgroundRuntimeServices(root, undefined, {
    createTransport: () => ({
      dispose: disposed,
      send: async (request, options) => {
        requests.push(request);
        const content = await reply(request, options);
        const body =
          request.body?.kind === "json"
            ? (request.body.value as Record<string, unknown>)
            : {};
        const toolChoice = body.tool_choice as
          { function?: { name: string } } | undefined;
        const resultTool = toolChoice?.function?.name;
        return {
          status: 200,
          statusText: "OK",
          headers: { "content-type": "application/json" },
          body: (async function* () {
            yield new TextEncoder().encode(
              JSON.stringify({
                choices: [
                  {
                    message: {
                      role: "assistant",
                      content: resultTool
                        ? "好的，下面提交描述。"
                        : JSON.stringify({ description: content }),
                      ...(resultTool
                        ? {
                            tool_calls: [
                              {
                                id: "submitted-description",
                                type: "function",
                                function: {
                                  name: resultTool,
                                  arguments: JSON.stringify({
                                    description: content,
                                  }),
                                },
                              },
                            ],
                          }
                        : {}),
                    },
                    finish_reason: resultTool ? "tool_calls" : "stop",
                  },
                ],
              })
            );
          })(),
        };
      },
    }),
  });
  const config = await runtime.configuration!.load();
  await runtime.configuration!.save(
    [
      {
        id: "profile",
        name: "配置渠道",
        type: "new-api",
        enabled: true,
        baseUrl: "https://fixture.invalid",
        apiKeys: ["fixture-only"],
        models: [
          { id: "old", name: "旧模型", capabilities: {} },
          { id: "new", name: "新模型", capabilities: {} },
        ],
      },
    ],
    config.revision
  );
  await setModel("old");
  await setPrompt("原提示");
  const dir = path.join(root, "agent-manager/agents/draft-agent/assets");
  await fs.mkdir(dir, { recursive: true });
  await Promise.all(
    ["one", "two", "three"].map((id) =>
      fs.writeFile(path.join(dir, id + ".txt"), "季度预算 " + id)
    )
  );
});
it("uses a dedicated result tool for capable models and ignores assistant narration", async () => {
  const config = await runtime.configuration!.load();
  const profiles = config.profiles;
  profiles[0].models[0].capabilities = { toolUse: true };
  await runtime.configuration!.save(profiles, config.revision);
  const result = await client().execute<AssetDescriptionBatchResult>(
    AGENT_ASSET_DESCRIPTION_TOOL,
    "generate",
    args(["one"])
  );
  expect(result.jobs[0]).toMatchObject({
    status: "succeeded",
    description: "资产短描述",
  });
  expect(requests[0].body).toMatchObject({
    kind: "json",
    value: {
      tool_choice: {
        type: "function",
        function: { name: "submit_asset_description" },
      },
    },
  });
});
afterEach(async () => {
  await runtime.shutdown();
  if (
    path.dirname(root) !== os.tmpdir() ||
    !path.basename(root).startsWith("aio-asset-description-")
  )
    throw Error("Unsafe cleanup");
  await fs.rm(root, { recursive: true, force: true });
});
it("delivers completed item progress through the task client while remaining assets are still generating", async () => {
  let release!: () => void;
  const gate = new Promise<void>((done) => {
    release = done;
  });
  reply = async (request) => {
    if (!JSON.stringify(request.body).includes("one.txt")) await gate;
    return "资产短描述";
  };
  const tools = client();
  const receipt = await tools.submit({
    operationId: crypto.randomUUID(),
    toolId: AGENT_ASSET_DESCRIPTION_TOOL,
    method: "generate",
    args: args(),
  });
  const progress = vi.fn();
  const observation = tools.waitForTask(receipt.id, { onProgress: progress });
  try {
    await vi.waitFor(() => {
      expect(progress).toHaveBeenCalledWith(
        expect.objectContaining({
          status: "running",
          progress: expect.objectContaining({
            value: 1 / 3,
            data: {
              jobs: [
                expect.objectContaining({
                  index: 0,
                  status: "succeeded",
                  description: "资产短描述",
                }),
                expect.objectContaining({ status: "running" }),
                expect.objectContaining({ status: "running" }),
              ],
            },
          }),
        })
      );
    });
  } finally {
    release();
    await observation;
  }
  const task = await tools.read(receipt.id);
  expect(task.snapshot).toMatchObject({
    status: "completed",
    progress: { value: 1 },
  });
});
it("owns a stable model/prompt snapshot and two workers, while returning descriptions without saving draft Agents", async () => {
  let release!: () => void;
  const gate = new Promise<void>((done) => {
    release = done;
  });
  reply = async () => {
    await gate;
    return " 资产短描述\n";
  };
  const tools = client(),
    receipt = await tools.submit({
      operationId: crypto.randomUUID(),
      toolId: AGENT_ASSET_DESCRIPTION_TOOL,
      method: "generate",
      args: args(),
    });
  await vi.waitFor(() => expect(requests).toHaveLength(2));
  await setPrompt("新提示");
  await setModel("new");
  release();
  const task = await tools.waitForTask(receipt.id);
  expect(task.status).toBe("completed");
  expect(
    (task.result as unknown as AssetDescriptionBatchResult).jobs.map(
      (j) => j.description
    )
  ).toEqual(["资产短描述", "资产短描述", "资产短描述"]);
  for (const request of requests)
    expect(request.body).toMatchObject({
      kind: "json",
      value: {
        model: "old",
        messages: [
          { role: "system", content: expect.stringContaining("原提示") },
          { role: "user" },
        ],
      },
    });
  expect(disposed).toHaveBeenCalledTimes(1);
  expect(
    await fs.readdir(path.join(root, "agent-manager/agents/draft-agent"))
  ).toEqual(["assets"]);
  expect(task.requestSummary).toBeNull();
  await tools.execute(AGENT_ASSET_DESCRIPTION_TOOL, "generate", args(["one"]));
  expect(requests[requests.length - 1]?.body).toMatchObject({
    kind: "json",
    value: {
      model: "new",
      messages: [
        { content: expect.stringContaining("新提示") },
        { role: "user" },
      ],
    },
  });
});
it("isolates missing, oversized, invalid UTF-8, empty and overlong output failures while successful jobs remain usable", async () => {
  const dir = path.join(root, "agent-manager/agents/draft-agent/assets");
  await fs.writeFile(path.join(dir, "two.txt"), Buffer.from([0xff]));
  const large = await fs.open(path.join(dir, "large.txt"), "w");
  await large.truncate(32 * 1024 * 1024 + 1);
  await large.close();
  const result = await client().execute<AssetDescriptionBatchResult>(
    AGENT_ASSET_DESCRIPTION_TOOL,
    "generate",
    args(["missing", "two", "large", "one"])
  );
  expect(result.jobs.map((j) => j.status)).toEqual([
    "failed",
    "failed",
    "failed",
    "succeeded",
  ]);
  expect(requests).toHaveLength(1);
  for (const output of ["", "字".repeat(121), "抱歉，我无法处理这个请求"]) {
    reply = async () => output;
    const failed = await client().execute<AssetDescriptionBatchResult>(
      AGENT_ASSET_DESCRIPTION_TOOL,
      "generate",
      args(["one"])
    );
    expect(failed.jobs[0]).toMatchObject({
      status: "failed",
      error: expect.any(String),
    });
  }
});
it("detaches observers independently and explicitly cancels accepted work before releasing model resources", async () => {
  let active = 0;
  reply = async (request, { signal }) => {
    if (request.url.endsWith("/interrupt")) return "interrupted";
    active++;
    try {
      await new Promise<void>((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        });
        if (signal?.aborted) reject(signal.reason);
      });
      return "late";
    } finally {
      active--;
    }
  };
  const tools = client(),
    receipt = await tools.submit({
      operationId: crypto.randomUUID(),
      toolId: AGENT_ASSET_DESCRIPTION_TOOL,
      method: "generate",
      args: args(),
    });
  await vi.waitFor(() => expect(active).toBe(2));
  const observer = new AbortController(),
    wait = tools
      .waitForTask(receipt.id, { signal: observer.signal })
      .catch(() => null);
  observer.abort();
  await wait;
  expect(active).toBe(2);
  expect((await tools.read(receipt.id)).snapshot.status).toBe("running");
  await tools.cancelAndDrain(receipt.id);
  expect(active).toBe(0);
  expect(disposed).toHaveBeenCalledTimes(1);
  expect(requests.filter((r) => !r.url.endsWith("/interrupt"))).toHaveLength(2);
});
it("rejects traversal and cross-module links before exposing file contents", async () => {
  for (const name of [
    "assets/../secret",
    "assets/a:stream",
    "../other",
    "assets/CON.txt",
  ])
    expect(() =>
      validateDescriptionBatch({
        ...args(["one"]),
        assets: [{ ...asset("one"), path: name }],
      })
    ).toThrow();
  const dir = path.join(root, "outside");
  await fs.mkdir(dir);
  await fs.writeFile(path.join(dir, "private.txt"), "secret");
  await fs.symlink(
    dir,
    path.join(root, "agent-manager/agents/draft-agent/assets/redirect"),
    "junction"
  );
  const result = await client().execute<AssetDescriptionBatchResult>(
    AGENT_ASSET_DESCRIPTION_TOOL,
    "generate",
    {
      ...args(["one"]),
      assets: [{ ...asset("one"), path: "assets/redirect/private.txt" }],
    }
  );
  expect(result.jobs[0]).toMatchObject({
    status: "failed",
    error: expect.stringContaining("链接"),
  });
  expect(requests).toHaveLength(0);
});

it("can generate again after the service is disabled and re-enabled", async () => {
  const tools = client();
  let settings = await tools.getSettings();
  await tools.saveSettings({
    ...settings,
    tools: {
      ...settings.tools,
      [AGENT_ASSET_DESCRIPTION_TOOL]: { enabled: false, settings: {} },
    },
  });
  await expect(
    tools.query(AGENT_ASSET_DESCRIPTION_TOOL, "bindings", {})
  ).rejects.toMatchObject({ code: "TOOL_DISABLED" });
  settings = await tools.getSettings();
  await tools.saveSettings({
    ...settings,
    tools: {
      ...settings.tools,
      [AGENT_ASSET_DESCRIPTION_TOOL]: { enabled: true, settings: {} },
    },
  });
  const result = await tools.execute<AssetDescriptionBatchResult>(
    AGENT_ASSET_DESCRIPTION_TOOL,
    "generate",
    args(["one"])
  );
  expect(result.jobs[0]).toMatchObject({
    status: "succeeded",
    description: "资产短描述",
  });
});
