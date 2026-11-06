// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createServer, type Server } from "node:http";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { BackgroundRuntimeServices } from "../src/background-runtime/services";
import { createNodeLlmTransport } from "../src/background-runtime/host/network/node-transport";
import { createBackgroundChannelClient } from "../src/services/background-channel-client";
import { BACKGROUND_RUNTIME_PROTOCOL_VERSION } from "../src/background-runtime/protocol";
import type { ChannelTaskSubmit } from "../src/background-runtime/channel-task-protocol";
import type { LlmProfile } from "../src/types/llm-profiles";
import type { LlmRequestOptions } from "../src/llm-apis/types";
let root: string,
  origin: string,
  server: Server,
  runtime: BackgroundRuntimeServices;
const seen: Array<{
  path: string;
  body: any;
  headers: import("node:http").IncomingHttpHeaders;
}> = [];
const headers = {
  appName: "fixture",
  appVersion: "1",
  userAgent: "fixture",
  secChUa: "",
  secChUaPlatform: "Windows",
  acceptLanguage: "zh-CN",
};
const decisionInput: NonNullable<LlmRequestOptions["decisionInput"]> = {
  state: { intent: "fixture" },
  questions: {
    reachable: {
      type: "choice",
      instructions: "Reachable?",
      criteria: { yes: "yes", no: "no" },
    },
  },
};
const profile = (
  id: string,
  protocol:
    "typesafe-system-one" | "openrouter-decisions" = "typesafe-system-one"
): LlmProfile => ({
  id,
  name: id,
  type: "new-api",
  baseUrl: origin,
  enabled: true,
  apiKeys: [`fixture-${id}`],
  models: [
    {
      id: `${id}-model`,
      name: id,
      capabilities: { decision: true },
      routing: {
        bindings: {
          decision: {
            adapterId: protocol,
            endpoint: `/${id}/${protocol === "typesafe-system-one" ? "systemone" : "decisions"}`,
          },
        },
      },
    },
  ],
  customHeaders: { "X-Fixture": "{{appName}}" },
});
const save = async (profiles: LlmProfile[]) => {
  const old = await runtime.configuration!.load();
  return runtime.configuration!.save(profiles, old.revision);
};
const client = () =>
  createBackgroundChannelClient({
    getScope: () => ({ headers }),
    call: async <T>(method: string, payload: unknown): Promise<T> => {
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
        throw Object.assign(new Error(response.error!.message), response.error);
      return response.result as T;
    },
  });
beforeEach(async () => {
  seen.length = 0;
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aiohub-decision-tasks-"));
  await fs.mkdir(path.join(root, "app-settings"));
  await fs.writeFile(
    path.join(root, "app-settings/settings.json"),
    JSON.stringify({ proxy: { mode: "none" } })
  );
  server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    seen.push({ path: req.url!, body, headers: req.headers });
    if (body.state?.wait) return;
    if (req.url!.startsWith("/primary/") && body.state?.fallback) {
      res.writeHead(503).end("fixture unavailable");
      return;
    }
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        model: body.model,
        answers:
          req.url!.startsWith("/primary/") && body.state?.malformed
            ? {}
            : {
                reachable: {
                  type: "choice",
                  choice: "yes",
                  probabilities: { yes: 1, no: 0 },
                  confidence: 0.9,
                },
              },
        usage: { input_tokens: 3, output_tokens: 2 },
      })
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}`;
  runtime = new BackgroundRuntimeServices(root, undefined, {
    createTransport: (scope) =>
      createNodeLlmTransport({
        getProxy: () => scope.proxy,
        resolveProxy: async () => "DIRECT",
      }),
  });
});
afterEach(async () => {
  await runtime.shutdown();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (
    path.dirname(root) !== path.resolve(os.tmpdir()) ||
    !path.basename(root).startsWith("aiohub-decision-tasks-")
  )
    throw Error("invalid cleanup root");
  await fs.rm(root, { recursive: true, force: true });
});

it.each(["typesafe-system-one", "openrouter-decisions"] as const)(
  "executes %s with selected binding, questionnaire, assets and diagnostics",
  async (protocol) => {
    await save([profile("physical", protocol)]);
    let observed = false,
      captured: any;
    const result = await client().sendRequest({
      profileId: "physical",
      modelId: "physical-model",
      decisionInput: {
        ...decisionInput,
        longContext: true,
        assets: { sample: { format: "png", data_base64: "iVBORw==" } },
        extensions: { vendor_flag: true },
      },
      transportObserver: {
        onResponseStart: () => {
          observed = true;
        },
      },
      requestCapture: () => ({
        complete: (r) => {
          captured = r;
        },
        error: () => {},
      }),
    });
    expect(result.decision?.answers.reachable).toMatchObject({
      type: "choice",
      choice: "yes",
    });
    expect(result.usage).toEqual({
      promptTokens: 3,
      completionTokens: 2,
      totalTokens: 5,
    });
    expect(result.channelExecution).toMatchObject({
      operation: "decision",
      actual: { profileId: "physical", modelId: "physical-model" },
    });
    expect(seen[0]).toMatchObject({
      body: {
        model: "physical-model",
        state: decisionInput.state,
        questions: decisionInput.questions,
        assets: { sample: { format: "png", data_base64: "iVBORw==" } },
        vendor_flag: true,
      },
      headers: {
        authorization: "Bearer fixture-physical",
        "x-fixture": "fixture",
      },
    });
    if (protocol === "typesafe-system-one")
      expect(seen[0].headers).toMatchObject({
        "typesafe-danger-zone-images": "true",
        "typesafe-danger-zone-long-context": "true",
      });
    expect(observed).toBe(true);
    expect(captured.decision.answers.reachable.choice).toBe("yes");
  }
);

it.each(["fallback", "malformed"] as const)(
  "follows channel retry policy for a %s primary decision failure",
  async (failure) => {
    const primary = profile("primary"),
      backup = profile("backup");
    const logical: LlmProfile = {
      id: "logical",
      name: "logical",
      type: "virtual",
      baseUrl: "",
      apiKeys: [],
      enabled: true,
      virtualChannel: {
        mode: "failover",
        members: ["primary", "backup"],
        maxAttempts: 2,
        totalTimeoutMs: 3000,
      },
      models: [
        {
          id: "logical-model",
          name: "logical",
          capabilities: { decision: true },
          virtualBindings: {
            decision: [
              { profileId: primary.id, modelId: primary.models[0].id },
              { profileId: backup.id, modelId: backup.models[0].id },
            ],
          },
        },
      ],
    };
    await save([logical, primary, backup]);
    const pending = client().sendRequest({
      profileId: "logical",
      modelId: "logical-model",
      decisionInput: { ...decisionInput, state: { [failure]: true } },
    });
    if (failure === "malformed") {
      await expect(pending).rejects.toMatchObject({
        channelExecution: {
          attempts: [
            {
              profileId: "primary",
              status: "error",
              decision: { action: "stop", reason: "non_retryable_error" },
            },
          ],
        },
      });
      expect(seen).toHaveLength(1);
      return;
    }
    const result = await pending;
    expect(result.channelExecution).toMatchObject({
      operation: "decision",
      requested: { profileId: "logical", modelId: "logical-model" },
      actual: { profileId: "backup", modelId: "backup-model" },
    });
    expect(
      result.channelExecution!.attempts.map((a) => [a.profileId, a.status])
    ).toEqual([
      ["primary", "error"],
      ["backup", "success"],
    ]);
    expect(seen.map((s) => s.body.model)).toEqual([
      "primary-model",
      "backup-model",
    ]);
    expect(seen.map((s) => s.body.questions)).toEqual([
      decisionInput.questions,
      decisionInput.questions,
    ]);
    expect(seen.map((s) => s.headers.authorization)).toEqual([
      "Bearer fixture-primary",
      "Bearer fixture-backup",
    ]);
  }
);

it("owns cancellation and timeout while a decision waits for response headers", async () => {
  await save([profile("physical")]);
  const controller = new AbortController();
  const request: LlmRequestOptions = {
    profileId: "physical",
    modelId: "physical-model",
    decisionInput: { ...decisionInput, state: { wait: true } },
  };
  const pending = client().sendRequest({
    ...request,
    signal: controller.signal,
  });
  const cancelled = expect(pending).rejects.toMatchObject({
    name: "AbortError",
    code: "TASK_CANCELLED",
  });
  await expect.poll(() => seen.length).toBe(1);
  controller.abort();
  await cancelled;
  await expect(
    client().sendRequest({ ...request, timeout: 80 })
  ).rejects.toMatchObject({ code: "TASK_TIMEOUT" });
  expect(seen).toHaveLength(2);
});

it("checks a disabled unsaved decision draft without changing saved channels or ordinary key state", async () => {
  const saved = await save([profile("saved")]);
  const keys = await runtime.keys!.run({ method: "load" });
  const draft = { ...profile("draft", "openrouter-decisions"), enabled: false };
  const result = await client().sendProbeRequest(draft, {
    profileId: "draft",
    modelId: "draft-model",
    decisionInput,
  });
  expect(result.decision?.answers.reachable).toMatchObject({ choice: "yes" });
  expect(await runtime.configuration!.load()).toEqual(saved);
  expect(
    (await runtime.keys!.run({ method: "load" })).snapshot.storage
  ).toEqual(keys.snapshot.storage);
  expect(result.channelExecution?.configurationRevision).toMatch(/^probe:/);
});

it("rejects malformed or conflicting decisions before allocating a model scope", () => {
  const createScope = vi.spyOn(runtime.models!, "createScope"),
    tasks = runtime.tasks!;
  for (const invalid of [
    { decisionInput: { state: "x", questions: {} } },
    { decisionInput: { questions: decisionInput.questions } },
    { decisionInput: { ...decisionInput, extensions: { model: "unbound" } } },
    { decisionInput, rerankQuery: "question", rerankDocuments: ["doc"] },
    {
      decisionInput,
      transcriptionInput: { audio: { kind: "base64", data: "UklGRg==" } },
    },
  ]) {
    const input = {
      ownerId: tasks.ownerId,
      requestId: `${Date.now()}:${crypto.randomUUID()}`,
      scope: { headers },
      request: {
        kind: "chat",
        options: {
          profileId: "physical",
          modelId: "physical-model",
          ...invalid,
        },
      },
    };
    expect(() => tasks.submit(input as ChannelTaskSubmit)).toThrow(
      expect.objectContaining({ code: "INVALID_REQUEST" })
    );
  }
  expect(createScope).not.toHaveBeenCalled();
  expect(seen).toEqual([]);
});

// Protect the configuration classification across the actual task/client projection.
it("retains an unresolved draft route for actionable probe feedback", async () => {
  const draft = profile("unresolved");
  draft.type = "aggregate-compatible";
  draft.models[0].routing = undefined;
  await expect(
    client().sendProbeRequest(draft, {
      profileId: draft.id,
      modelId: draft.models[0].id,
      decisionInput,
    })
  ).rejects.toMatchObject({
    name: "UnresolvedModelRouteError",
    code: "CHANNEL_REQUEST_FAILED",
  });
  expect(seen).toHaveLength(0);
});
