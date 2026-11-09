// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { app, BrowserWindow } from "electron";
import { spawn } from "node:child_process";
import { writeSync } from "node:fs";
import { createInterface } from "node:readline";
import { ManagedBrowser } from "../managed-browser";
import type { HostServiceRequest } from "../../src/background-runtime/host/protocol";

async function main() {
  const [bun, root, base, scenario] = JSON.parse(
    Buffer.from(process.argv[2], "base64").toString("utf8")
  ) as string[];
  app.setPath("userData", root + "/electron-data");
  await app.whenReady();
  app.removeAllListeners("window-all-closed");
  const browser = new ManagedBrowser();
  const child = spawn(
    bun,
    [root + "/browser-probe.cjs", root, base, scenario],
    {
      cwd: root,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    }
  );
  const counts: number[] = [];
  let final: unknown;
  child.stderr.pipe(process.stderr);
  const requests = new Set<Promise<void>>();
  const reader = createInterface({ input: child.stdout });
  reader.on("line", (line) => {
    const message = JSON.parse(line);
    if (message.type === "result") {
      final = message.result;
      return;
    }
    const request = message as HostServiceRequest;
    const work = (async () => {
      let response;
      try {
        const result =
          request.method === "context.browser.capture"
            ? await browser.capture(
                request.params as Parameters<ManagedBrowser["capture"]>[0]
              )
            : await browser.cancel(request.params as any);
        response = { type: "host-response", id: request.id, ok: true, result };
      } catch (error) {
        response = {
          type: "host-response",
          id: request.id,
          ok: false,
          error: { code: "BROWSER_CAPTURE_FAILED", message: String(error) },
        };
      }
      if (scenario !== "crash")
        counts.push(BrowserWindow.getAllWindows().length);
      if (!child.stdin.destroyed)
        child.stdin.write(JSON.stringify(response) + "\n");
    })();
    requests.add(work);
    void work.finally(() => requests.delete(work));
  });
  const code = await new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  await browser.reset();
  await Promise.allSettled(requests);
  const remaining = BrowserWindow.getAllWindows().length;
  writeSync(1, JSON.stringify({ result: final, counts, remaining }) + "\n");
  app.exit(code ?? 1);
}
void main().catch((error) => {
  console.error(error);
  app.exit(1);
});
