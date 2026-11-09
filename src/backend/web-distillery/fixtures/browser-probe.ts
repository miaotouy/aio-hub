// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createInterface } from "node:readline";
import { BackgroundHostClient } from "../../../background-runtime/host/client";
import { createBrowserCapturePort } from "../../../background-runtime/host/browser";
import { BackendDistilleryLocal } from "../local";
async function main() {
  const [root, base, scenario] = process.argv.slice(2);
  let immediateCancel: AbortController | undefined;
  const host = new BackgroundHostClient((message) => {
    process.stdout.write(JSON.stringify(message) + "\n");
    if (message.method === "context.browser.capture" && immediateCancel) {
      const controller = immediateCancel;
      immediateCancel = undefined;
      queueMicrotask(() => controller.abort(Error("probe-cancelled")));
    }
  });
  const reader = createInterface({ input: process.stdin });
  reader.on("line", (line) => host.receive(JSON.parse(line)));
  const local = BackendDistilleryLocal.create(
    root,
    root,
    createBrowserCapturePort(host)
  );
  const signals = () => new AbortController().signal;
  let result: unknown;
  try {
    if (scenario === "browser") {
      const rows = await Promise.all(
        ["one", "two"].map((identity) =>
          local.fetchBrowser(
            {
              url: base + "/dynamic",
              timeout: 10000,
              cookies: "session=" + identity,
              headers: {
                "X-Fixture": "saved-" + identity,
                Authorization: "Bearer " + identity,
              },
              localStorage: { identity },
              scroll: { disabled: true },
              extractSelectors: ["article"],
              waitFor: "#ready",
              actions: [
                { type: "wait", value: 0, selector: "#query" },
                { type: "input", selector: "#query", value: identity },
                { type: "hover", selector: "#hover" },
                { type: "click", selector: "#apply" },
                { type: "remove", selector: "#advert" },
              ],
            },
            signals()
          )
        )
      );
      const navigation = await local.fetchBrowser(
        {
          url: base + "/navigate",
          timeout: 10000,
          scroll: { disabled: true },
          extractSelectors: ["article"],
          waitFor: "#arrived",
          actions: [
            { type: "click", selector: "#next" },
            { type: "wait", selector: "#destination", value: 0 },
            { type: "click", selector: "#destination" },
          ],
        },
        signals()
      );
      result = { rows, navigation };
    } else {
      const controller = new AbortController();
      if (scenario === "early-cancel") immediateCancel = controller;
      const pending = local.fetchBrowser(
        {
          url: base + (scenario === "blocked" ? "/blocked" : "/endless"),
          waitFor: "#never",
          scroll: { disabled: true },
          timeout: scenario === "timeout" ? 1500 : 20000,
        },
        controller.signal
      );
      const settled = pending.then(
        () => "complete",
        (error) => ({ message: error.message })
      );
      if (scenario !== "timeout" && scenario !== "early-cancel") {
        const readiness = new AbortController();
        try {
          await Promise.race([
            fetch(base + "/browser-ready", { signal: readiness.signal }).then(
              (response) => response.text()
            ),
            settled.then((result) => {
              throw new Error(
                "Browser capture settled before fixture readiness: " +
                  JSON.stringify(result)
              );
            }),
          ]);
        } finally {
          readiness.abort();
        }
      }
      if (scenario === "crash") process.exit(0);
      if (scenario === "blocked")
        await new Promise((resolve) => setTimeout(resolve, 150));
      if (scenario === "cancel" || scenario === "blocked")
        controller.abort(Error("probe-cancelled"));
      const cancelled = await settled;
      const reused = await local.fetchBrowser(
        {
          url: base + "/article",
          scroll: { disabled: true },
          extractSelectors: ["article"],
        },
        signals()
      );
      result = { cancelled, reused };
    }
  } finally {
    await local.shutdown();
    host.close();
    reader.close();
    process.stdin.destroy();
  }
  process.stdout.write(JSON.stringify({ type: "result", result }) + "\n");
}
void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
