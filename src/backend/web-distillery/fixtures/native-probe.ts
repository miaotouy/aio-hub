// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { DistilleryNativeOwner } from "../../../background-runtime/web-distillery/native";
import { BackendDistilleryLocal } from "../local";
import { DistilleryError } from "../../../shared/web-distillery/errors";
async function main() {
  const [runtimeRoot, base, scenario] = process.argv.slice(2);
  const owner = new DistilleryNativeOwner(runtimeRoot, async () => ({
    mode: "none",
  }));
  let result: unknown;
  try {
    if (scenario === "http") {
      const local = BackendDistilleryLocal.create(runtimeRoot, runtimeRoot);
      try {
        const article = await local.fetchHttp(
          {
            url: base + "/article",
            cookies: "session=article",
            headers: { "X-Article": "saved" },
            extractSelectors: ["article"],
          },
          new AbortController().signal
        );
        const gbk = await owner.withSession(new AbortController().signal, (s) =>
          s.fetch({ url: base + "/gbk" })
        );
        const errors: Record<string, unknown> = {};
        for (const route of [
          "/challenge",
          "/error",
          "/disconnect?private-query=secret",
        ]) {
          try {
            await local.fetchHttp(
              { url: base + route },
              new AbortController().signal
            );
          } catch (error) {
            if (!(error instanceof DistilleryError)) throw error;
            errors[route] = {
              code: error.code,
              message: error.message,
              status: error.status,
            };
          }
        }
        result = { article, gbk, errors };
      } finally {
        await local.shutdown();
      }
    } else if (scenario === "proxy") {
      let arrivals = 0,
        release!: () => void;
      const both = new Promise<void>((resolve) => {
        release = resolve;
      });
      const origins: string[] = [];
      const rows = await Promise.all(
        ["one", "two"].map((identity) =>
          owner.withSession(new AbortController().signal, async (session) => {
            const origin = await session.startProxy();
            origins.push(origin);
            await session.setCookies(`session=${identity}`);
            await session.setLocalStorage({ identity });
            if (++arrivals === 2) release();
            await both;
            const url = new URL(origin);
            const target = `http://127.0.0.1:${url.port}/proxy?url=${encodeURIComponent(base + "/proxy-target")}`;
            const accepted = await fetch(target, {
              headers: { host: url.host },
            });
            const html = await accepted.text();
            const rejected = await fetch(target, {});
            return {
              identity,
              html,
              status: accepted.status,
              rejected: rejected.status,
            };
          })
        )
      );
      const released = await Promise.all(
        origins.map(async (origin) => {
          try {
            const url = new URL(origin);
            await fetch(`http://127.0.0.1:${url.port}/`, {});
            return false;
          } catch {
            return true;
          }
        })
      );
      result = { rows, released, distinct: new Set(origins).size };
    } else if (scenario === "cancel") {
      const abort = new AbortController();
      const pending = owner
        .withSession(abort.signal, (s) => s.fetch({ url: base + "/hang" }))
        .catch((error) => ({ code: error.code, message: error.message }));
      await fetch(base + "/ready", {});
      abort.abort(
        Object.assign(new Error("user cancelled"), { code: "USER_CANCELLED" })
      );
      const cancelled = await pending;
      const reused = await owner.withSession(
        new AbortController().signal,
        (s) => s.fetch({ url: base + "/article" })
      );
      result = { cancelled, reused: reused.statusCode };
    } else throw Error("unknown scenario");
  } finally {
    await owner.shutdown();
  }
  process.stdout.write(JSON.stringify(result));
}
void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
