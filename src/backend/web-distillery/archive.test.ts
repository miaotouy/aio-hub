// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import { BackendDistilleryLocal } from "./local";
import { DistilleryHtmlExtractor } from "./extraction";
import { DistilleryNativeOwner } from "../../background-runtime/web-distillery/native";
import { deferred } from "../tools/__tests__/fixture";
import type { FetchResult } from "../../shared/web-distillery/types";
const signal = () => new AbortController().signal;
const request = { url: "https://example.test/" };
const raw = {
  ...request,
  html: "<article>body</article>",
  statusCode: 200,
  contentLength: 23,
  isChallengePage: false,
  responseHeaders: {},
};
const result: FetchResult = {
  ...request,
  title: "Result",
  content: "body",
  contentLength: 4,
  format: "markdown",
  mode: "smart",
  quality: 1,
  fetchedAt: "2026-11-10T00:00:00Z",
};
function native(shutdown: () => Promise<void>) {
  return new DistilleryNativeOwner(
    "fixture-runtime",
    async () => ({ mode: "none" }),
    () => ({
      WebDistilleryRuntime: class {
        async run(command: string) {
          return JSON.stringify(
            command === "distillery_quick_fetch"
              ? raw
              : command === "distillery_get_proxy_origin"
                ? "http://0123456789abcdef0123456789abcdef.localhost:12345"
                : null
          );
        }
        cancel() {}
        shutdown = shutdown;
      },
    })
  );
}
// Native session cleanup is part of the accepted operation, including after caller cancellation.
it("holds local restore exclusion through native shutdown and freezes every local entry point", async () => {
  const entered = deferred(),
    release = deferred(),
    controller = new AbortController();
  const local = new BackendDistilleryLocal(
    native(async () => {
      entered.resolve();
      await release.promise;
    })
  );
  const pending = local.fetchRaw(request, controller.signal),
    checked = expect(pending).rejects.toThrow("cancelled");
  try {
    await entered.promise;
    controller.abort(Error("cancelled"));
    await expect(
      local.withRepositoryRestore(async () => {})
    ).rejects.toMatchObject({ code: "REPOSITORY_DISTILLERY_ACTIVE" });
  } finally {
    release.resolve();
  }
  await checked;
  await local.withRepositoryRestore(async () => {
    for (const invoke of [
      () => local.fetchRaw(request, signal()),
      () => local.fetchHttp(request, signal()),
      () => local.fetchBrowser(request, signal()),
      () => local.captureBrowser(request, signal()),
      () => local.extractHtml({ ...request, html: raw.html }, signal()),
    ])
      await expect(invoke()).rejects.toMatchObject({
        code: "REPOSITORY_RESTORING",
      });
  });
  await local.shutdown();
});
it("retains the complete browser-to-extraction operation after the native session has released", async () => {
  const entered = deferred(),
    release = deferred(),
    extractor = new DistilleryHtmlExtractor();
  const extract = vi
    .spyOn(extractor, "extract")
    .mockImplementationOnce(async () => {
      entered.resolve();
      await release.promise;
      return result;
    });
  const local = new BackendDistilleryLocal(
    native(async () => {}),
    extractor,
    async () => ({ ...request, title: "Captured", html: raw.html })
  );
  const pending = local.fetchBrowser(request, signal());
  try {
    await entered.promise;
    await expect(
      local.withRepositoryRestore(async () => {})
    ).rejects.toMatchObject({ code: "REPOSITORY_DISTILLERY_ACTIVE" });
  } finally {
    release.resolve();
  }
  expect(await pending).toMatchObject({ title: "Captured", content: "body" });
  expect(extract).toHaveBeenCalledOnce();
  await expect(local.withRepositoryRestore(async () => "ready")).resolves.toBe(
    "ready"
  );
  await local.shutdown();
  vi.restoreAllMocks();
});
