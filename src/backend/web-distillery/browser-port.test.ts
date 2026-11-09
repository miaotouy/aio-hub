// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import { BackgroundHostClient } from "../../background-runtime/host/client";
import {
  createBrowserCapturePort,
  type BrowserCaptureRequest,
} from "../../background-runtime/host/browser";
import type { HostServiceRequest } from "../../background-runtime/host/protocol";
const request: BrowserCaptureRequest = {
  id: "12345678-1234-1234-1234-123456789abc",
  resultKey: "__aioCapture_12345678123412341234123456789abc",
  url: "http://12345678123412341234123456789abc.localhost:12345/proxy?url=https%3A%2F%2Fexample.com%2F",
  script: "void 0",
  timeoutMs: 10000,
};
it("keeps browser cancellation available at the host capacity limit and waits for physical capture completion", async () => {
  const sent: HostServiceRequest[] = [];
  const host = new BackgroundHostClient((message) => sent.push(message));
  const waiting = Array.from({ length: 31 }, () =>
    host
      .call("context.files.directories", undefined, undefined, {
        waitForCompletion: true,
      })
      .catch(() => {})
  );
  const controller = new AbortController();
  let settled = false;
  const pending = createBrowserCapturePort(host)(request, controller.signal);
  const checked = expect(pending).rejects.toThrow("stopped");
  void pending
    .finally(() => {
      settled = true;
    })
    .catch(() => {});
  expect(sent).toHaveLength(32);
  controller.abort(Error("stopped"));
  expect(sent[sent.length - 1]?.method).toBe("context.browser.cancel");
  const cancel = sent[sent.length - 1]!;
  host.receive({
    type: "host-response",
    id: cancel.id,
    ok: true,
    result: null,
  });
  await Promise.resolve();
  expect(settled).toBe(false);
  const capture = sent[31];
  host.receive({
    type: "host-response",
    id: capture.id,
    ok: false,
    error: { code: "CAPTURE_CANCELLED", message: "closed" },
  });
  await checked;
  expect(settled).toBe(true);
  host.close();
  await Promise.all(waiting);
});
it("accepts a validated DOM snapshot and rejects privileged source URLs from page results", async () => {
  const sent: HostServiceRequest[] = [];
  const host = new BackgroundHostClient((message) => sent.push(message));
  const port = createBrowserCapturePort(host);
  const pending = port(request, new AbortController().signal);
  host.receive({
    type: "host-response",
    id: sent[0].id,
    ok: true,
    result: {
      html: "<article>Body</article>",
      title: "Title",
      url: "https://example.com/",
    },
  });
  await expect(pending).resolves.toMatchObject({ title: "Title" });
  const invalid = port(request, new AbortController().signal);
  host.receive({
    type: "host-response",
    id: sent[1].id,
    ok: true,
    result: {
      html: "<article>Body</article>",
      title: "Title",
      url: "file:///private.txt",
    },
  });
  await expect(invalid).rejects.toThrow("来源无效");
  const failed = port(request, new AbortController().signal);
  host.receive({
    type: "host-response",
    id: sent[2].id,
    ok: false,
    error: {
      code: "BROWSER_LOAD_FAILED",
      message: "private native diagnostics",
    },
  });
  await expect(failed).rejects.toMatchObject({
    code: "BROWSER_LOAD_FAILED",
    message: "网页加载失败，请检查网络与地址",
  });
  host.close();
});
