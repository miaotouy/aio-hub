// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import type { App } from "vue";
import type { MessagePart } from "@aiohub/llm-core";
import { createSsePayload } from "../../tests/tauri-e2e/support/openai-mock-core";
import type { DevConnection } from "../dev-control/connection";
import { setupChatPreview } from "./chat-preview-page";

const component = "llm-chat:chat-area";
const label = `detached-${component}`;
const paragraphs = [
  "First paragraph from the local model.",
  "Second paragraph arrived while the request was still open.",
  "Third paragraph arrived after reopening the chat window.",
];

interface ChatNode {
  id: string;
  role: string;
  status: string;
  content: MessagePart[];
  metadata?: { error?: string };
}

interface ChatProbeStore {
  currentSessionId: string | null;
  currentSessionDetail: { repositoryRevision?: number } | null;
  currentActivePath: ChatNode[];
  sessionIndexMap: ReadonlyMap<string, unknown>;
  generatingNodes: ReadonlySet<string>;
  switchSession(id: string): Promise<void>;
}

async function installChatProbe(trackSessionId: string | null) {
  const [
    { useLlmChatStore },
    { getMessageText },
    { backendSessionsClient },
    { backgroundJsRuntimeBridge },
    { useDetachedManager },
  ] = await Promise.all([
    import("/src/" + "tools/llm-chat/stores/llmChatStore.ts") as Promise<{
      useLlmChatStore(pinia: unknown): ChatProbeStore;
    }>,
    import("/src/" + "shared/chat/content.ts") as Promise<{
      getMessageText(node: ChatNode): string;
    }>,
    import("/src/" + "services/backend-sessions-client.ts") as Promise<{
      backendSessionsClient: {
        get(
          id: string
        ): Promise<{ detail: { nodes: Record<string, ChatNode> } } | null>;
      };
    }>,
    import("/src/" + "services/background-js-runtime-bridge.ts") as Promise<{
      backgroundJsRuntimeBridge: {
        call(
          method: string,
          payload: unknown,
          timeoutMs?: number
        ): Promise<unknown>;
      };
    }>,
    import("/src/" + "composables/useDetachedManager.ts") as Promise<{
      useDetachedManager(): {
        isDetached(id: string): boolean;
        closeWindow(id: string): Promise<boolean>;
      };
    }>,
  ]);
  const app = (
    document.querySelector("#app") as unknown as { __vue_app__: App }
  ).__vue_app__;
  const store = useLlmChatStore(app.config.globalProperties.$pinia);
  const previous = store.currentSessionId;
  const get = backendSessionsClient.get;
  const call = backgroundJsRuntimeBridge.call;
  const fullReads = { count: 0, responseBytes: 0 };
  const changes = { count: 0, responseBytes: 0 };
  if (trackSessionId) {
    // Read the actual wire result, including full fallbacks on a delta request.
    backgroundJsRuntimeBridge.call = async function (
      method,
      payload,
      timeoutMs
    ) {
      const result = await call.call(this, method, payload, timeoutMs);
      if (
        method !== "sessions.get" ||
        (payload as { id: string }).id !== trackSessionId ||
        !result ||
        typeof result !== "object"
      )
        return result;
      const reads = "baseHash" in result ? changes : fullReads;
      reads.count++;
      reads.responseBytes += new TextEncoder().encode(
        JSON.stringify(result)
      ).byteLength;
      return result;
    };
  }
  window.__NATIVE_CHAT_SYNC__ = {
    sample() {
      const node = [...store.currentActivePath]
        .reverse()
        .find((message) => message.role === "assistant");
      return {
        sessionId: store.currentSessionId,
        revision: store.currentSessionDetail?.repositoryRevision,
        id: node?.id,
        text: node && getMessageText(node),
        parts: node?.content,
        status: node?.status,
        error: node?.metadata?.error,
        generating: !!node && store.generatingNodes.has(node.id),
        fullReads: { ...fullReads },
        changes: { ...changes },
      };
    },
    async saved(sessionId: string, nodeId: string) {
      const snapshot = await get(sessionId);
      const node = snapshot?.detail.nodes[nodeId];
      return (
        node && {
          text: getMessageText(node),
          parts: node.content,
          status: node.status,
        }
      );
    },
    async close(componentId: string) {
      const manager = useDetachedManager();
      if (manager.isDetached(componentId))
        return manager.closeWindow(componentId);
      return true;
    },
    async cleanup() {
      try {
        await window.__CHAT_PREVIEW__?.cleanup();
        if (previous && store.sessionIndexMap.has(previous))
          await store.switchSession(previous);
      } finally {
        if (trackSessionId) backgroundJsRuntimeBridge.call = call;
        delete window.__NATIVE_CHAT_SYNC__;
      }
    },
  };
}

declare global {
  interface Window {
    __NATIVE_CHAT_SYNC__?: {
      sample(): {
        sessionId: string | null;
        revision?: number;
        id?: string;
        text?: string;
        parts?: unknown;
        status?: string;
        error?: string;
        generating: boolean;
        fullReads: { count: number; responseBytes: number };
        changes: { count: number; responseBytes: number };
      };
      saved(
        sessionId: string,
        nodeId: string
      ): Promise<{ text: string; parts: unknown; status: string } | undefined>;
      close(componentId: string): Promise<boolean>;
      cleanup(): Promise<void>;
    };
  }
}

function serveLocalModel(prompt: string) {
  const request = { opened: 0, chunks: 0, finished: false, cancelled: false };
  let output: ReadableStreamDefaultController<Uint8Array> | undefined;
  const encoder = new TextEncoder();
  const push = () => {
    assert(output && !request.cancelled, "Local model connection is closed");
    const index = request.chunks++;
    // End the Markdown paragraph before pausing so the renderer can commit its punctuation.
    const content = paragraphs[index] + "\n\n";
    const event = {
      id: "native-chat-sync",
      object: "chat.completion.chunk",
      choices: [
        {
          index: 0,
          delta: { ...(index === 0 ? { role: "assistant" } : {}), content },
          finish_reason: null,
        },
      ],
    };
    output.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
  };
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 120,
    async fetch(req) {
      const body = (await req.json()) as {
        messages?: unknown;
        stream?: boolean;
      };
      if (!body.stream || !JSON.stringify(body.messages ?? []).includes(prompt))
        return Response.json({
          choices: [
            {
              message: { role: "assistant", content: "Native sync" },
              finish_reason: "stop",
            },
          ],
        });
      if (++request.opened !== 1)
        return new Response("Duplicate local model request", { status: 409 });
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          output = controller;
          push();
        },
        cancel() {
          request.cancelled = true;
          output = undefined;
        },
      });
      return new Response(stream, {
        headers: {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
        },
      });
    },
  });
  return {
    baseUrl: `http://127.0.0.1:${server.port}`,
    request,
    push,
    finish() {
      assert(output, "Local model connection closed before completion");
      output.enqueue(
        encoder.encode(createSsePayload([], "stop", "native-chat-sync"))
      );
      request.finished = true;
      output.close();
    },
    close: () => server.stop(true),
  };
}

async function waitForAnswer(
  page: Page,
  { sessionId, id }: { sessionId: string; id?: string },
  count: number,
  final = false,
  verifyDom = true
) {
  const expected = paragraphs.slice(0, count);
  const result = await page.waitForFunction(
    ({ sessionId, id, text, final }) => {
      const sample = window.__NATIVE_CHAT_SYNC__?.sample();
      return (
        sample?.id &&
        sample.sessionId === sessionId &&
        (!id || sample.id === id) &&
        sample.text === text &&
        sample.status === (final ? "complete" : "generating") &&
        sample.generating === !final &&
        sample
      );
    },
    { sessionId, id, text: expected.join("\n\n") + "\n\n", final },
    { timeout: 15000 }
  );
  const sample = await result.jsonValue();
  await result.dispose();
  assert(sample && sample.id);
  const message = page
    .getByTestId("chat-message")
    .and(page.locator(`[data-message-id="${sample.id}"]`));
  for (const paragraph of verifyDom ? expected : []) {
    const rendered = message.getByText(paragraph, { exact: true });
    await rendered.waitFor({ state: "visible", timeout: 8000 });
    assert.equal(await rendered.count(), 1, `Repeated paragraph: ${paragraph}`);
  }
  return { ...sample, id: sample.id };
}

/** Verify that native window generation stays live through detach and reopen. */
export async function runChatSyncNative(connection: DevConnection, main: Page) {
  const rows: {
    id: string;
    elapsedMs: number;
    sample: unknown;
    passed: boolean;
  }[] = [];
  const original = new URL(main.url());
  const route = original.pathname + original.search + original.hash;
  await connection.verify(main, "main");
  assert(
    !(await connection.windows()).some(
      (item) => item.description.windowLabel === label
    ),
    "Close the detached chat window in this isolated instance before running the probe"
  );

  const key = `native-sync-${Date.now()}`;
  const model = serveLocalModel(`[preview:${key}]`);
  let child: Page | undefined;
  let ownsWindow = false;
  let stage = "local-model-setup";
  let started = performance.now();
  const next = (id: string) => {
    stage = id;
    started = performance.now();
  };
  const record = (sample: unknown, passed = true) =>
    rows.push({
      id: stage,
      elapsedMs: performance.now() - started,
      sample,
      passed,
    });
  const samplePage = (page?: Page) =>
    page
      ?.evaluate(() => window.__NATIVE_CHAT_SYNC__?.sample())
      .catch(() => undefined);
  const open = async (sessionId: string) => {
    ownsWindow = true;
    await main.evaluate(async (id) => {
      const { invoke } = await import("/src/" + "platform/native/core.ts");
      const sessionId = await invoke("begin_detach_session", {
        config: {
          id,
          displayName: "Native sync fixture",
          type: "component",
          width: 900,
          height: 750,
          mouseX: 800,
          mouseY: 450,
          handleOffsetX: 400,
          handleOffsetY: 20,
          disableNativeResize: false,
          disableDragDropHandler: false,
        },
      });
      await invoke("finalize_detach_session", {
        sessionId,
        shouldDetach: true,
      });
    }, component);
    child = await connection.window(label, 30000);
    await child.waitForSelector(".message-list", { timeout: 30000 });
    await child.evaluate(installChatProbe, sessionId);
    return child;
  };
  const close = async () => {
    const closed = main.evaluate(
      (id) => window.__NATIVE_CHAT_SYNC__!.close(id),
      component
    );
    if (child && !child.isClosed())
      await Promise.all([
        closed.then((ok) => assert(ok, "Detached chat close failed")),
        child.waitForEvent("close", { timeout: 10000 }),
      ]);
    else assert(await closed, "Detached chat close failed");
    ownsWindow = false;
    child = undefined;
  };

  try {
    await main.evaluate(() =>
      window.__AIO_DEV_CONTROL__!.navigate("/llm-chat", 20000)
    );
    await main.waitForSelector(".chat-area", { timeout: 30000 });
    await main.evaluate(installChatProbe, null);
    await main.evaluate(setupChatPreview, {
      baseUrl: model.baseUrl,
      profileId: key,
    });
    await main.evaluate((id) => window.__CHAT_PREVIEW__!.send(id), key);
    const sessionId = (await samplePage(main))?.sessionId;
    assert(sessionId, "Fixture session did not become current");

    next("detached-first-paragraph");
    const { id } = await waitForAnswer(main, { sessionId }, 1, false, false);
    assert.equal(model.request.opened, 1);
    const target = { sessionId, id };
    let detached = await open(sessionId);
    record(await waitForAnswer(detached, target, 1));

    next("detached-second-paragraph-while-generating");
    model.push();
    record(await waitForAnswer(detached, target, 2));

    next("detached-reopen-while-generating");
    await close();
    detached = await open(sessionId);
    const reopened = await waitForAnswer(detached, target, 2);
    record(reopened);

    next("detached-continues-after-reopen");
    model.push();
    record(await waitForAnswer(detached, target, 3));

    next("detached-matches-saved-answer");
    model.finish();
    const final = await waitForAnswer(detached, target, 3, true);
    assert.deepEqual(final.fullReads, reopened.fullReads);
    assert(
      final.changes.count > reopened.changes.count,
      "Missing committed session update"
    );
    const saved = await main.evaluate(
      ({ sessionId, id }) => window.__NATIVE_CHAT_SYNC__!.saved(sessionId, id),
      target
    );
    assert.deepEqual(saved, {
      text: final.text,
      parts: final.parts,
      status: final.status,
    });
    assert.equal(model.request.opened, 1);
    record({ ...final, saved, request: { ...model.request } });
  } catch (error) {
    const [mainSample, detachedSample] = await Promise.all([
      samplePage(main),
      samplePage(child),
    ]);
    record(
      {
        error: String(error),
        request: { ...model.request },
        main: mainSample,
        detached: detachedSample,
        rendered: await child
          ?.getByTestId("chat-message")
          .allInnerTexts()
          .catch(() => undefined),
      },
      false
    );
  } finally {
    model.close();
    next("detached-cleanup");
    if (ownsWindow)
      await close().catch((error) => record({ error: String(error) }, false));
    await main
      .evaluate(() => window.__NATIVE_CHAT_SYNC__?.cleanup())
      .catch((error) => record({ error: String(error) }, false));
    await main
      .evaluate(
        (path) => window.__AIO_DEV_CONTROL__!.navigate(path, 20000),
        route
      )
      .catch((error) => record({ error: String(error) }, false));
  }
  return rows;
}
