// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import {
  DEFAULT_TOOL_CALL_CONFIG,
  type ChatAgent,
} from "../../shared/agents/types";
import { migrateDistilleryAgentConfig } from "../../shared/web-distillery/agent-migration";
import { BackendDistilleryExecution } from "./execution";
import { createDistilleryTool } from "./tool";
import type { WebSearchItem } from "../../llm-apis/adapters/deepseek/tool-protocol";
import { createDefaultWebDistilleryConfig } from "../../shared/web-distillery/settings";
import { DistilleryError } from "../../shared/web-distillery/errors";
import { BackendToolRegistry } from "../tools/registry";
import { BackendToolRuntime } from "../tools/runtime";
import { createBackendToolsClient } from "../../shared/runtime/tool-client";
import { MemoryStorage } from "../tools/__tests__/memory-storage";
import type { ToolArguments, ToolRuntimeRpc } from "../../shared/runtime/tools";
import type { RecipeSnapshot } from "../../shared/web-distillery/recipes";
import type {
  FetchResult,
  CookieProfile,
} from "../../shared/web-distillery/types";
import type { DistilleryHttpRequest, DistilleryBrowserRequest } from "./local";
import type { HtmlExtractionRequest } from "../../shared/web-distillery/extraction";
const logger = { debug() {}, info() {}, warn() {}, error() {} };
const signal = () => new AbortController().signal;
const scope = () => ({ signal: signal(), reportStatus: vi.fn() });
const gate = <T = void>() => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};
const result: FetchResult = {
  url: "https://example.test/",
  title: "saved",
  content: "saved result",
  contentLength: 12,
  format: "markdown",
  mode: "fast",
  quality: 0.8,
  fetchedAt: "2026-11-09T06:00:00Z",
};
function fixture() {
  const config = createDefaultWebDistilleryConfig();
  const recipe: RecipeSnapshot = {
    revision: "recipe-revision",
    builtin: false,
    recipe: {
      id: "fixture-recipe",
      name: "Saved recipe",
      domain: "example.test",
      cookieProfile: "bound-id",
      actions: [{ type: "click", selector: "#more" }],
      extractSelectors: ["article"],
      createdAt: "",
      updatedAt: "",
      useCount: 0,
    },
  };
  const profile: CookieProfile = {
    id: "bound-id",
    name: "identity",
    domain: "example.test",
    cookies: [
      { name: "session", value: "old", domain: "example.test", path: "/" },
    ],
    localStorage: { token: "saved-storage" },
    isActive: false,
    createdAt: "",
    updatedAt: "",
  };
  const match = vi.fn(
    async (_url: string, _html?: string): Promise<RecipeSnapshot | null> =>
      structuredClone(recipe)
  );
  const readConfig = vi.fn(async () => config);
  const capture = vi.fn(async (_signal: AbortSignal) => ({ match }));
  const cookies = {
    match: vi.fn(async (_url: string, _id?: string) => ({
      profile: structuredClone(profile),
    })),
    touch: vi.fn(async (_id: string) => null),
  };
  const local = {
    fetchRaw: vi.fn(
      async (request: DistilleryHttpRequest, _signal: AbortSignal) => ({
        url: request.url,
        html: "<article>saved body</article>",
        contentLength: 27,
        statusCode: 200,
        isChallengePage: false,
        responseHeaders: {},
      })
    ),
    captureBrowser: vi.fn(
      async (_request: DistilleryBrowserRequest, _signal: AbortSignal) => ({
        url: result.url,
        title: "Rendered",
        html: "<article>rendered body</article>",
      })
    ),
    extractHtml: vi.fn(
      async (request: HtmlExtractionRequest, _signal: AbortSignal) => ({
        ...result,
        url: request.url,
        mode: request.mode ?? "fast",
        format: request.format ?? "markdown",
        recipeName: request.recipe?.name,
      })
    ),
  };
  const cloud = {
    fetchJina: vi.fn(
      async (_request: unknown, _signal: AbortSignal, _config?: unknown) => ({
        ...result,
        mode: "jina" as const,
        quality: null,
      })
    ),
    fetchDeepSeek: vi.fn(
      async (_request: unknown, _signal: AbortSignal, _config?: unknown) => ({
        ...result,
        mode: "deepseek" as const,
        quality: null,
      })
    ),
    searchDeepSeek: vi.fn(
      async (_request: unknown, _signal: AbortSignal, _config?: unknown) => ({
        results: [] as WebSearchItem[],
      })
    ),
  };
  const execution = new BackendDistilleryExecution({
    readConfig,
    recipes: { capture },
    cookies,
    local,
    cloud,
  });
  return {
    execution,
    config,
    recipe,
    profile,
    match,
    capture,
    cookies,
    local,
    cloud,
    readConfig,
  };
}
it("sends the full Unicode search through the task runtime even when its preview must be shortened", async () => {
  const f = fixture();
  const r = await runtime(f);
  const args = {
    query: "🌏".repeat(10_000),
    originalQuestion: "问".repeat(10_000),
  };
  try {
    const receipt = await r.tools.submitUser({
      operationId: crypto.randomUUID(),
      toolId: "web-distillery",
      method: "searchWeb",
      args,
    });
    const task = await r.client.waitForTask(receipt.id);
    expect(task.status).toBe("completed");
    expect(f.cloud.searchDeepSeek.mock.calls[0][0]).toEqual(args);
  } finally {
    await r.close();
  }
});
it("pairs search summaries with their sources and includes page content only on request", async () => {
  const f = fixture();
  const item = {
    title: "Example",
    siteName: "Source",
    date: "2026-12-01",
    url: result.url,
    summary: "Key facts",
    snippet: "Short snippet",
    content: "Entire article",
    siteIcon: null,
    rerankScore: null,
    authority: 1,
  };
  f.cloud.searchDeepSeek.mockResolvedValue({
    results: [
      item,
      { ...item, url: "https://second.test/", summary: "", content: "" },
    ],
  });
  const r = await runtime(f);
  const search = async (needContent: boolean) => {
    const receipt = await r.tools.submitUser({
      operationId: crypto.randomUUID(),
      toolId: "web-distillery",
      method: "searchWeb",
      args: { query: "example", needContent },
    });
    return (await r.client.waitForTask(receipt.id)).result;
  };
  try {
    const summary = await search(false);
    expect(summary).toMatch(
      /Source.*2026-12-01[\s\S]*example.test[\s\S]*Key facts[\s\S]*second.test[\s\S]*Short snippet/
    );
    expect(summary).not.toContain(item.content);
    expect(await search(true)).toContain(item.content);
  } finally {
    await r.close();
  }
});

it("uses one saved preference, recipe catalog and bound identity through HTTP sniffing and browser fallback", async () => {
  const f = fixture();
  f.config.network.maxAutoScrolls = 4;
  f.config.network.scrollDelay = 321;
  f.local.fetchRaw.mockImplementationOnce(async (request) => {
    f.config.defaultCleanMode = true;
    f.config.network.scrollDelay = 999;
    return {
      url: request.url,
      html: "<article>challenge</article>",
      contentLength: 27,
      statusCode: 403,
      isChallengePage: true,
      responseHeaders: {},
    };
  });
  const request = { url: result.url, engine: "fast" as const };
  expect(await f.execution.fetchPage(request, scope())).toMatchObject({
    mode: "smart",
    title: "Rendered",
  });
  expect(f.cookies.match).toHaveBeenCalledWith(result.url, "bound-id");
  expect(f.local.fetchRaw.mock.calls[0][0].cookies).toBe("session=old");
  expect(f.local.captureBrowser.mock.calls[0][0]).toMatchObject({
    cookies: "session=old",
    localStorage: { token: "saved-storage" },
    actions: [{ type: "click", selector: "#more" }],
    scroll: { maxScrolls: 4, delay: 321 },
  });
  expect(f.local.extractHtml.mock.calls[0][0]).toMatchObject({
    cleanMode: false,
    extractSelectors: ["article"],
    recipe: { id: "fixture-recipe" },
  });
  expect(f.readConfig).toHaveBeenCalledOnce();
  expect(f.capture).toHaveBeenCalledOnce();
  expect(f.cookies.match).toHaveBeenCalledOnce();
  expect(f.cookies.touch).toHaveBeenCalledOnce();
  await f.execution.shutdown();
});
it("supports content-only matching, explicit identity and selector overrides while preserving the accepted input", async () => {
  const f = fixture();
  f.match.mockImplementation(async (_url, content) =>
    content ? structuredClone(f.recipe) : null
  );
  const request = {
    url: result.url,
    cookieProfile: "chosen",
    extractSelectors: ["#saved"],
    cleanMode: false,
  };
  const pending = f.execution.fetchPage(request, scope());
  request.extractSelectors[0] = "#changed";
  await pending;
  expect(f.cookies.match).toHaveBeenCalledWith(result.url, "chosen");
  expect(f.local.extractHtml.mock.calls[0][0]).toMatchObject({
    extractSelectors: ["#saved"],
    recipe: { name: "Saved recipe" },
  });
  await f.execution.shutdown();
});
it("inherits compatible cloud formats and explicit false, and propagates cloud errors without provider fallback", async () => {
  const f = fixture();
  f.config.defaultMode = "deepseek";
  f.config.defaultFormat = "html";
  f.config.defaultCleanMode = true;
  await f.execution.fetchPage({ url: result.url, cleanMode: false }, scope());
  expect(f.cloud.fetchDeepSeek).toHaveBeenCalledWith(
    expect.objectContaining({ format: "markdown", cleanMode: false }),
    expect.any(AbortSignal),
    expect.objectContaining({ defaultFormat: "html" })
  );
  f.cloud.fetchJina.mockRejectedValueOnce(
    new DistilleryError("RATE_LIMITED", "请求过于频繁", 429, true)
  );
  await expect(
    f.execution.fetchPage({ url: result.url, engine: "jina" }, scope())
  ).rejects.toMatchObject({ code: "RATE_LIMITED" });
  expect(f.local.fetchRaw).not.toHaveBeenCalled();
  await expect(
    f.execution.fetchPage(
      { url: result.url, engine: "deepseek", format: "html" },
      scope()
    )
  ).rejects.toMatchObject({ code: "UNSUPPORTED_FORMAT" });
  await f.execution.shutdown();
});
it("reuses source content under saved preferences and processes local content using its file extension", async () => {
  const f = fixture();
  f.config.defaultCleanMode = true;
  expect(
    await f.execution.fetchSource(
      {
        url: result.url,
        title: "Source",
        content: "[正文](https://example.test/ref)",
      },
      scope()
    )
  ).toMatchObject({ content: "正文", mode: "deepseek" });
  expect(f.cloud.fetchDeepSeek).not.toHaveBeenCalled();
  await f.execution.fetchSource(
    { url: result.url, title: "Source", content: "" },
    scope()
  );
  expect(f.cloud.fetchDeepSeek).toHaveBeenCalledOnce();
  await f.execution.extractContent(
    { fileName: "clipboard.md", content: "# Saved Markdown" },
    scope()
  );
  expect(f.local.extractHtml).toHaveBeenCalledWith(
    expect.objectContaining({
      url: "file:///clipboard.md",
      html: "# Saved Markdown",
      cleanMode: true,
    }),
    expect.any(AbortSignal)
  );
  await f.execution.shutdown();
});
it("rejects invalid input before network activity and allows callers to forbid browser upgrade", async () => {
  const f = fixture();
  for (const url of [
    "file:///private",
    "https://user:password@example.test",
    "invalid",
  ]) {
    expect(() => f.execution.fetchPage({ url }, scope())).toThrow();
  }
  expect(f.readConfig).not.toHaveBeenCalled();
  f.local.fetchRaw.mockResolvedValueOnce({
    url: result.url,
    html: "Challenge",
    contentLength: 9,
    statusCode: 403,
    isChallengePage: true,
    responseHeaders: {},
  });
  await expect(
    f.execution.fetchPage(
      { url: result.url, engine: "fast", allowBrowserFallback: false },
      scope()
    )
  ).rejects.toMatchObject({ code: "BROWSER_REQUIRED" });
  expect(f.local.captureBrowser).not.toHaveBeenCalled();
  await f.execution.shutdown();
});
async function runtime(f: ReturnType<typeof fixture>, agent?: ChatAgent) {
  const registry = new BackendToolRegistry(logger);
  await registry.register(createDistilleryTool(f.execution));
  const storage = new MemoryStorage(),
    tools = new BackendToolRuntime(
      registry,
      storage,
      agent ? { get: async () => agent } : undefined
    );
  await tools.initialize();
  const client = createBackendToolsClient({
    call: async (method, payload) => {
      if (method === "tools.getTask") {
        const p = payload as ToolRuntimeRpc["tools.getTask"]["params"];
        return (await tools.read(p.taskId, p.cursor)) as never;
      }
      throw Error("unexpected method");
    },
  });
  return {
    registry,
    tools,
    storage,
    client,
    async close() {
      await tools.shutdown();
      await f.execution.shutdown();
      await registry.shutdown();
    },
  };
}
it("rejects a verification interstitial left after browser navigation", async () => {
  const f = fixture();
  f.local.captureBrowser.mockResolvedValueOnce({
    url: result.url,
    title: "请稍候…",
    html: '<script src="/cdn-cgi/challenge-platform/flow"></script>',
  });
  await expect(
    f.execution.fetchPage({ url: result.url, engine: "smart" }, scope())
  ).rejects.toMatchObject({ code: "VERIFICATION_REQUIRED" });
  await f.execution.shutdown();
});
it("lets the Agent locate supporting text beyond the first excerpt of a long page", async () => {
  const f = fixture(),
    r = await runtime(f);
  const text =
    "a".repeat(18000) + "Lossless Bitstream\nAlpha is encoded with the pixels.";
  f.local.extractHtml.mockResolvedValue({
    ...result,
    mode: "fast",
    recipeName: "saved",
    content: text,
    contentLength: text.length,
  });
  const fetch = async (args: ToolArguments) => {
    const receipt = await r.tools.submitUser({
      operationId: crypto.randomUUID(),
      toolId: "web-distillery",
      method: "fetchPage",
      args: { url: result.url, ...args },
    });
    const task = await r.client.waitForTask(receipt.id);
    expect(task.status).toBe("completed");
    return task.result;
  };
  try {
    expect(await fetch({})).not.toContain("Alpha is encoded");
    expect(await fetch({ findText: "Lossless Bitstream" })).toContain(
      "Alpha is encoded"
    );
    expect(await fetch({ startOffset: 18000 })).toContain("Lossless Bitstream");
  } finally {
    await r.close();
  }
});
it("keeps accepted public tasks alive after observer detachment and replays the original receipt across later edits", async () => {
  const f = fixture(),
    held = gate(),
    entered = gate();
  const raw = await f.local.fetchRaw({ url: result.url }, signal());
  f.local.fetchRaw.mockClear();
  f.local.fetchRaw.mockImplementationOnce(async () => {
    entered.resolve();
    await held.promise;
    return raw;
  });
  const r = await runtime(f);
  try {
    const command = {
      operationId: crypto.randomUUID(),
      toolId: "web-distillery",
      method: "fetchPage",
      args: { url: result.url, engine: "fast" as const },
    };
    const receipt = await r.tools.submitUser(command);
    await entered.promise;
    const observer = new AbortController();
    const first = r.client.waitForTask(receipt.id, { signal: observer.signal });
    observer.abort(new DOMException("observer detached", "AbortError"));
    await expect(first).rejects.toMatchObject({ name: "AbortError" });
    held.resolve();
    const terminal = await r.client.waitForTask(receipt.id);
    expect(terminal).toMatchObject({
      status: "completed",
      result: expect.stringContaining("saved result"),
    });
    f.config.defaultMode = "jina";
    expect((await r.tools.submitUser(command)).id).toBe(receipt.id);
    expect(f.local.fetchRaw).toHaveBeenCalledOnce();
    expect(r.storage.value?.tasks[0].snapshot).toMatchObject({
      requestSummary: { url: result.url },
      result: terminal.result,
    });
    expect(() =>
      r.registry.prepare(
        "web-distillery",
        "fetchPageData",
        { options: { url: result.url } },
        {},
        "agent"
      )
    ).toThrow("未开放调用");
  } finally {
    held.resolve();
    await r.close();
  }
});
it("waits for physical browser cleanup when an accepted task is cancelled", async () => {
  const f = fixture(),
    entered = gate(),
    cleanup = gate();
  let aborted!: () => void;
  const stopped = gate();
  f.local.captureBrowser.mockImplementationOnce(
    async (_request, ownerSignal) => {
      const abort = new Promise<never>((_resolve, reject) => {
        aborted = () => {
          stopped.resolve();
          reject(ownerSignal.reason);
        };
        ownerSignal.addEventListener("abort", aborted, { once: true });
      });
      entered.resolve();
      try {
        return await abort;
      } finally {
        await cleanup.promise;
      }
    }
  );
  const r = await runtime(f);
  try {
    const receipt = await r.tools.submitUser({
      operationId: crypto.randomUUID(),
      toolId: "web-distillery",
      method: "fetchPage",
      args: { url: result.url, engine: "smart" },
    });
    await entered.promise;
    let returned = false;
    const cancelling = r.tools.cancelAndDrain(receipt.id).then(() => {
      returned = true;
    });
    await stopped.promise;
    expect(returned).toBe(false);
    cleanup.resolve();
    await cancelling;
    expect((await r.tools.read(receipt.id)).snapshot.status).toBe("cancelled");
  } finally {
    cleanup.resolve();
    await r.close();
  }
});

it("retains restore exclusion after cancellation until the physical request and identity bookkeeping finish", async () => {
  const f = fixture(),
    entered = gate(),
    release = gate(),
    controller = new AbortController();
  f.local.fetchRaw.mockImplementationOnce(async () => {
    entered.resolve();
    await release.promise;
    return {
      url: result.url,
      html: "<article>body</article>",
      statusCode: 200,
      contentLength: 23,
      isChallengePage: false,
      responseHeaders: {},
    };
  });
  const pending = f.execution.fetchPage(
    { url: result.url },
    { signal: controller.signal }
  );
  const checked = expect(pending).rejects.toThrow("cancelled");
  try {
    await entered.promise;
    controller.abort(Error("cancelled"));
    await expect(
      f.execution.withRepositoryRestore(async () => {})
    ).rejects.toMatchObject({ code: "REPOSITORY_DISTILLERY_ACTIVE" });
  } finally {
    release.resolve();
  }
  await checked;
  await f.execution.withRepositoryRestore(async () => {
    await expect(
      f.execution.fetchPage({ url: result.url }, scope())
    ).rejects.toMatchObject({ code: "REPOSITORY_RESTORING" });
  });
  await f.execution.shutdown();
});

it("lets upgraded agents with inherited methods keep using the preferred engine", async () => {
  const f = fixture();
  f.config.defaultMode = "jina";
  const config = {
    ...structuredClone(DEFAULT_TOOL_CALL_CONFIG),
    enabled: true,
    toolToggles: { "web-distillery": true },
    autoApproveTools: { "web-distillery": true },
    methodToggles: { "web-distillery_quickFetch": true },
  };
  migrateDistilleryAgentConfig(config);
  const agent: ChatAgent = {
    id: "default-reader",
    name: "Default reader",
    createdAt: new Date().toISOString(),
    profileId: "fixture",
    modelId: "fixture",
    repositoryRevision: 1,
    toolCallConfig: config,
  };
  const r = await runtime(f, agent);
  try {
    expect(
      (await r.tools.getToolSettings("web-distillery")).fields
    ).toMatchObject([
      {
        name: "allowedEngines",
        defaultValue: ["fast", "smart", "jina", "deepseek"],
      },
    ]);
    const receipt = await r.tools.submitAgent({
      operationId: crypto.randomUUID(),
      toolId: "web-distillery",
      method: "fetchPage",
      agent: { id: agent.id },
      args: { url: result.url },
    });
    expect(await r.client.waitForTask(receipt.id)).toMatchObject({
      status: "completed",
    });
    expect(f.cloud.fetchJina).toHaveBeenCalledOnce();
  } finally {
    await r.close();
  }
});

it("keeps disabled legacy extraction disabled without creating an empty engine override", () => {
  const config = {
    ...structuredClone(DEFAULT_TOOL_CALL_CONFIG),
    methodToggles: {
      "web-distillery_fetchPage": false,
      "web-distillery_quickFetch": false,
      "web-distillery_smartExtract": false,
      "web-distillery_jinaFetch": false,
    },
  };
  expect(migrateDistilleryAgentConfig(config)).toBe(true);
  expect(config.methodToggles).toEqual({ "web-distillery_fetchPage": false });
  expect(
    config.toolSettings?.["web-distillery"]?.allowedEngines
  ).toBeUndefined();
});

it("keeps migrated local-only agents local even when the module defaults to a cloud engine", async () => {
  const f = fixture();
  f.config.defaultMode = "jina";
  const config = {
    ...structuredClone(DEFAULT_TOOL_CALL_CONFIG),
    enabled: true,
    mode: "auto" as const,
    toolToggles: { "web-distillery": true },
    autoApproveTools: { "web-distillery": true },
    methodToggles: {
      "web-distillery_fetchPage": false,
      "web-distillery_smartExtract": true,
      "web-distillery_quickFetch": false,
      "web-distillery_jinaFetch": false,
    },
  };
  expect(migrateDistilleryAgentConfig(config)).toBe(true);
  const agent: ChatAgent = {
    id: "local-reader",
    name: "Local reader",
    createdAt: new Date().toISOString(),
    profileId: "fixture",
    modelId: "fixture",
    repositoryRevision: 1,
    toolCallConfig: config,
  };
  const r = await runtime(f, agent);
  const submit = (
    args: ToolRuntimeRpc["tools.submitAgent"]["params"]["args"]
  ) =>
    r.tools.submitAgent({
      operationId: crypto.randomUUID(),
      toolId: "web-distillery",
      method: "fetchPage",
      agent: { id: agent.id },
      args,
    });
  try {
    const local = await submit({ url: result.url, waitFor: "#article" });
    expect(await r.client.waitForTask(local.id)).toMatchObject({
      status: "completed",
    });
    expect(f.local.captureBrowser).toHaveBeenCalledWith(
      expect.objectContaining({ waitFor: "#article" }),
      expect.anything()
    );
    const cloud = await submit({
      url: result.url,
      engine: "jina",
      allowedEngines: ["jina"],
    });
    expect(await r.client.waitForTask(cloud.id)).toMatchObject({
      status: "failed",
      error: { code: "ENGINE_NOT_ALLOWED" },
    });
    expect(f.cloud.fetchJina).not.toHaveBeenCalled();
  } finally {
    await r.close();
  }
});
