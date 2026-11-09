// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { beforeAll, afterAll, afterEach, expect, it, vi } from "vitest";
import { RECIPE_MATCH_READY } from "../../background-runtime/web-distillery/extraction-protocol";
import { DistilleryHtmlExtractor } from "./extraction";
import {
  runCapturedProcess,
  type CapturedProcess,
  type ProcessOptions,
  type ProcessOutput,
} from "../../background-runtime/host/process-runner";
import {
  htmlExtractionRequest,
  HTML_EXTRACTION_INPUT_BYTES,
} from "../../shared/web-distillery/extraction";
import type { HtmlExtractionRequest } from "../../shared/web-distillery/extraction";

let scratch: string, bun: string;
const owners: DistilleryHtmlExtractor[] = [];
const signal = () => new AbortController().signal;
const body =
  "Durable extraction keeps the article structure and its useful body. ".repeat(
    20
  );
const request = (
  patch: Partial<HtmlExtractionRequest> = {}
): HtmlExtractionRequest => ({
  url: "https://example.test/article",
  html: `<title>Article</title><article><h1>Heading</h1><p>${body}</p></article>`,
  extractSelectors: ["article"],
  ...patch,
});
const make = (run?: CapturedProcess) => {
  const owner = new DistilleryHtmlExtractor(
    scratch,
    run ??
      ((_executable, args, options) =>
        runCapturedProcess(bun, args, { ...options, cwd: scratch }))
  );
  owners.push(owner);
  return owner;
};
beforeAll(async () => {
  scratch = await fs.mkdtemp(path.join(os.tmpdir(), "aiohub-html-parser-"));
  bun = execFileSync("bun", ["-p", "process.execPath"], {
    encoding: "utf8",
    windowsHide: true,
  }).trim();
  // Build using the production packaging entry, then run outside the repository.
  const builder = pathToFileURL(
    path.resolve("scripts/prepare-distillery-runtime.ts")
  ).href;
  execFileSync(
    bun,
    [
      "-e",
      `const {prepareDistilleryRuntime}=await import(${JSON.stringify(builder)});await prepareDistilleryRuntime(${JSON.stringify(scratch)});`,
    ],
    { cwd: scratch, windowsHide: true }
  );
}, 30000);
afterEach(async () => {
  await Promise.all(owners.splice(0).map((owner) => owner.shutdown()));
  vi.useRealTimers();
});
afterAll(async () => {
  await fs.rm(scratch, {
    recursive: true,
    force: true,
    maxRetries: 6,
    retryDelay: 100,
  });
});

it("runs the standalone artifact with declarative recipes, all output formats and clean-mode links", async () => {
  const owner = make();
  const html = `<title>Fallback</title><script type="application/ld+json">{"@context":"https://schema.org","headline":"Saved title","author":"Ada"}</script><article><h2>Saved heading</h2><p>${body}<a href="https://example.test/next">Reference</a></p></article><aside>Noise</aside>`;
  const recipe = {
    id: "saved",
    name: "Saved recipe",
    extractSelectors: ["article"],
    metadataScrapers: [
      {
        type: "json-ld" as const,
        target: "",
        mapping: { title: "headline", author: "author" },
      },
    ],
  };
  for (const format of ["markdown", "text", "html", "json"] as const) {
    const result = await owner.extract(
      request({ html, recipe, format }),
      signal()
    );
    expect(result).toMatchObject({
      title: "Saved title",
      format,
      mode: "fast",
      metadata: { author: "Ada" },
    });
    expect(result.content).toContain("Saved heading");
    expect(result.content).not.toContain("Noise");
    if (format === "markdown")
      expect(result.content).toContain(
        "[Reference](https://example.test/next)"
      );
    if (format === "html") expect(result.content).toContain("<h2>");
    if (format === "json")
      expect(JSON.parse(result.content).text).toContain(body);
  }
  const clean = await owner.extract(
    request({ html, recipe, cleanMode: true }),
    signal()
  );
  expect(clean.content).toContain("Reference");
  expect(clean.content).not.toContain("](https://");
}, 30000);

it("shares built-in evaluators, RSS parsing and local text conversion with the workbench", async () => {
  const owner = make();
  const github = await owner.extract(
    request({
      url: "https://github.com/owner/project",
      builtinRecipeId: "builtin-github-repo",
      recipe: {
        id: "builtin-github-repo",
        name: "Saved GitHub recipe",
        metadataScrapers: [
          { type: "json-ld", target: "", mapping: { title: "headline" } },
        ],
      },
      html: `<script type="application/ld+json">{"@context":"https://schema.org","headline":"Saved project title"}</script><title>Project</title><strong itemprop="name"><a>project</a></strong><p class="f4">Project description</p><article class="markdown-body">${body}</article>`,
    }),
    signal()
  );
  expect(github.content).toContain("# GitHub Repository: project");
  expect(github.content).toContain("## README");
  expect(github.title).toBe("Saved project title");
  await expect(
    owner.extract(
      request({
        builtinRecipeId: "builtin-github-repo",
        recipe: { id: "different", name: "Mismatched recipe" },
      }),
      signal()
    )
  ).rejects.toMatchObject({ code: "INVALID_EXTRACTION" });
  const feed = await owner.extract(
    request({
      html: `<rss version="2.0"><channel><title>Feed</title><item><title>Entry</title><link>https://example.test/entry</link><description>Feed body</description></item></channel></rss>`,
    }),
    signal()
  );
  expect(feed).toMatchObject({ title: "Feed" });
  expect(feed.content).toContain("[Entry](https://example.test/entry)");
  const local = await owner.extract(
    request({ url: "file:///note.md", html: "# Local\n\n**Keep Markdown**" }),
    signal()
  );
  expect(local.content).toBe("# Local\n\n**Keep Markdown**");
}, 30000);

it("keeps page scripts and resources inert while preserving sanitized merged tables", async () => {
  let requests = 0;
  const server = createServer((_req, res) => {
    requests++;
    res.end("resource");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  const url = `http://127.0.0.1:${address.port}`;
  try {
    const result = await make().extract(
      request({
        html: `<title>Safe table</title><link rel="stylesheet" href="${url}/style"><script>document.body.innerHTML='ALTERED';fetch('${url}/script');</script><iframe src="${url}/frame"></iframe><article><p>${body}</p><table onclick="alert(1)"><tr><td rowspan="2"><a href="javascript:alert(2)">Merged</a></td><td><img src="${url}/image" onerror="alert(3)">Cell</td></tr><tr><td>Second</td></tr></table></article>`,
      }),
      signal()
    );
    expect(result.content).toContain('rowspan="2"');
    expect(result.content).toContain("Merged");
    expect(result.content).toContain(body.trim());
    expect(result.content).not.toMatch(/ALTERED|onclick|onerror|javascript:/);
    expect(requests).toBe(0);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve()))
    );
  }
}, 15000);

it("cancels a real CPU-bound parser and accepts subsequent work", async () => {
  const owner = make();
  const controller = new AbortController();
  const result = owner
    .extract(
      request({
        html: `<article>${"a".repeat(150000)}!</article>`,
        recipe: {
          id: "regex",
          name: "Regex",
          metadataScrapers: [
            { type: "regex", target: "(a+)+$", mapping: { title: "1" } },
          ],
        },
      }),
      controller.signal
    )
    .catch((error) => error);
  await new Promise((resolve) => setTimeout(resolve, 1200));
  const reason = new Error("user cancelled");
  controller.abort(reason);
  expect(await result).toBe(reason);
  expect((await owner.extract(request(), signal())).content).toContain(
    "Heading"
  );
}, 15000);

const output = (): ProcessOutput => ({
  exitCode: 0,
  stderr: "",
  stdout: JSON.stringify({
    ok: true,
    result: {
      url: "https://example.test/article",
      title: "Article",
      content: "Body",
      contentLength: 4,
      format: "markdown",
      mode: "fast",
      quality: 0.5,
      fetchedAt: "2026-11-09T00:00:00Z",
    },
  }),
});
function controlled() {
  const children: { options: ProcessOptions; ready(): void; finish(): void }[] =
    [];
  const run: CapturedProcess = async (_executable, _args, options) =>
    new Promise((resolve) =>
      children.push({
        options,
        ready: () => {
          // Pipe chunks may split the private prelude anywhere.
          options.onStdoutChunk?.(Buffer.from(RECIPE_MATCH_READY.slice(0, 7)));
          options.onStdoutChunk?.(Buffer.from(RECIPE_MATCH_READY.slice(7)));
        },
        finish: () =>
          resolve(
            JSON.parse(options.input as string).kind === "recipe-match"
              ? {
                  stdout:
                    RECIPE_MATCH_READY +
                    JSON.stringify({ ok: true, result: null }),
                  stderr: "",
                  exitCode: 0,
                }
              : output()
          ),
      })
    );
  return { children, owner: make(run) };
}
const tick = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

it("holds cancelled slots until physical completion and freezes queued request data", async () => {
  const { owner, children } = controlled();
  const abort = new AbortController();
  const a = owner.extract(request(), abort.signal).catch((error) => error);
  const b = owner.extract(request(), signal());
  const queued = request();
  const c = owner.extract(queued, signal());
  queued.html = "mutated";
  queued.extractSelectors!.push("aside");
  await tick();
  expect(children).toHaveLength(2);
  abort.abort(new Error("cancel"));
  await tick();
  expect(children).toHaveLength(2);
  children[0].finish();
  expect(await a).toMatchObject({ message: "cancel" });
  await tick();
  expect(children).toHaveLength(3);
  const accepted = JSON.parse(children[2].options.input as string);
  expect(accepted.html).toContain("Heading");
  expect(accepted.extractSelectors).toEqual(["article"]);
  children[1].finish();
  children[2].finish();
  await Promise.all([b, c]);
});

it("drains shutdown, removes cancelled queue entries and bounds accepted work", async () => {
  const { owner, children } = controlled();
  const queuedAbort = new AbortController();
  const pending = Array.from({ length: 32 }, (_, index) =>
    owner
      .extract(request(), index === 2 ? queuedAbort.signal : signal())
      .catch((error) => error)
  );
  await tick();
  await expect(owner.extract(request(), signal())).rejects.toMatchObject({
    code: "EXTRACTION_BUSY",
  });
  queuedAbort.abort(new Error("queued cancelled"));
  expect(await pending[2]).toMatchObject({ message: "queued cancelled" });
  let closed = false;
  const closing = owner.shutdown().then(() => {
    closed = true;
  });
  await tick();
  expect(closed).toBe(false);
  expect(children).toHaveLength(2);
  expect(children.every((child) => child.options.signal!.aborted)).toBe(true);
  for (const child of children) child.finish();
  await closing;
  const results = await Promise.all(pending);
  expect(
    results.filter((result) => result.code === "EXTRACTION_CLOSED")
  ).toHaveLength(31);
  await expect(owner.extract(request(), signal())).rejects.toMatchObject({
    code: "EXTRACTION_CLOSED",
  });
});

it("includes queue time in the deadline and keeps host credentials outside the parser", async () => {
  vi.useFakeTimers();
  const { owner, children } = controlled();
  const pending = Array.from({ length: 3 }, () =>
    owner.extract(request(), signal()).catch((error) => error)
  );
  await tick();
  expect(children).toHaveLength(2);
  for (const child of children) {
    expect(child.options).toMatchObject({
      inheritEnv: false,
      ownedProcessTree: true,
    });
    expect(
      Object.keys(child.options.env!).every((key) =>
        /^(systemroot|windir|temp|tmp|tmpdir|lang|lc_all)$/i.test(key)
      )
    ).toBe(true);
  }
  await vi.advanceTimersByTimeAsync(30000);
  expect(await pending[2]).toMatchObject({ code: "EXTRACTION_TIMEOUT" });
  for (const child of children) child.finish();
  expect(
    (await Promise.all(pending)).every(
      (result) => result.code === "EXTRACTION_TIMEOUT"
    )
  ).toBe(true);
});

it("rejects executable rules, credential URLs and oversized serialized input before spawning", async () => {
  const run = vi.fn<CapturedProcess>();
  const owner = make(run);
  expect(() =>
    htmlExtractionRequest(
      request({ recipe: { id: "x", name: "X", evaluatorFn: "code" } as never })
    )
  ).toThrowError(/参数无效/);
  await expect(
    owner.extract(
      request({ url: "https://user:password@example.test" }),
      signal()
    )
  ).rejects.toMatchObject({ code: "INVALID_EXTRACTION" });
  const polluted = JSON.parse(
    '{"id":"x","name":"X","metadataScrapers":[{"type":"meta","target":"all","mapping":{"__proto__":"title"}}]}'
  );
  await expect(
    owner.extract(request({ recipe: polluted }), signal())
  ).rejects.toMatchObject({ code: "INVALID_EXTRACTION" });
  await expect(
    owner.extract(
      request({ html: "中".repeat(HTML_EXTRACTION_INPUT_BYTES / 2) }),
      signal()
    )
  ).rejects.toMatchObject({ code: "EXTRACTION_INPUT_LIMIT" });
  expect(run).not.toHaveBeenCalled();
});

it("rejects broken worker frames and enforces the result budget independently from diagnostics", async () => {
  const run = vi.fn<CapturedProcess>();
  const owner = make(run);
  run.mockResolvedValueOnce({
    stdout: "not json",
    stderr: "private diagnostics",
    exitCode: 1,
  });
  await expect(owner.extract(request(), signal())).rejects.toMatchObject({
    code: "EXTRACTION_PROCESS_FAILED",
  });
  const invalid = JSON.parse(output().stdout);
  invalid.result.format = "unknown";
  run.mockResolvedValueOnce({
    stdout: JSON.stringify(invalid),
    stderr: "",
    exitCode: 0,
  });
  await expect(owner.extract(request(), signal())).rejects.toMatchObject({
    code: "EXTRACTION_PROCESS_FAILED",
  });
  run.mockResolvedValueOnce({
    stdout: " ".repeat(16 * 1024 ** 2 + 1),
    stderr: "",
    exitCode: 0,
  });
  await expect(owner.extract(request(), signal())).rejects.toMatchObject({
    code: "EXTRACTION_OUTPUT_LIMIT",
  });
  // A rejected result releases its slot for the next accepted request.
  run.mockResolvedValueOnce(output());
  expect(await owner.extract(request(), signal())).toMatchObject({
    content: "Body",
    format: "markdown",
  });
});

// User patterns execute in the same bounded pool, preserving URL precedence and invalid-regex literal fallback.
it("matches saved recipes by path, domain and content using the standalone artifact", async () => {
  const owner = make();
  const recipes = [
    { id: "domain", domain: "example.test" },
    { id: "path", domain: "example.test", pathPattern: "/articles/**" },
    { id: "disabled", domain: "", contentPatterns: ["marker"], disabled: true },
    {
      id: "content",
      domain: "other.test",
      contentPatterns: ["marker", "[invalid"],
    },
  ];
  expect(
    await owner.matchRecipes(
      { recipes, url: "https://example.test/articles/1" },
      signal()
    )
  ).toBe("path");
  expect(
    await owner.matchRecipes(
      { recipes, url: "https://example.test/elsewhere", content: "marker" },
      signal()
    )
  ).toBe("domain");
  expect(
    await owner.matchRecipes(
      { recipes, url: "file:///saved.html", content: "[invalid" },
      signal()
    )
  ).toBe("content");
  expect(
    await owner.matchRecipes(
      { recipes, url: "https://missing.test/" },
      signal()
    )
  ).toBeNull();
});
it("reserves the recipe execution budget after queueing and startup, then drains before reuse", async () => {
  vi.useFakeTimers();
  const { owner, children } = controlled();
  const occupied = [
    owner.extract(request(), signal()),
    owner.extract(request(), signal()),
  ];
  await tick();
  let settled = false;
  const matching = owner
    .matchRecipes({ recipes: [], url: "https://example.test/" }, signal())
    .catch((error) => error)
    .finally(() => {
      settled = true;
    });
  await tick();
  await vi.advanceTimersByTimeAsync(4000);
  expect(children).toHaveLength(2);
  children[0].finish();
  await occupied[0];
  await tick();
  expect(children).toHaveLength(3);
  await vi.advanceTimersByTimeAsync(4000);
  expect(children[2].options.signal!.aborted).toBe(false);
  children[2].ready();
  await vi.advanceTimersByTimeAsync(1999);
  expect(children[2].options.signal!.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  const next = owner.extract(request(), signal());
  await tick();
  try {
    expect(children).toHaveLength(3);
    expect(children[2].options.signal!.aborted).toBe(true);
    expect(settled).toBe(false);
  } finally {
    children[2].finish();
    children[1].finish();
  }
  expect(await matching).toMatchObject({ code: "EXTRACTION_TIMEOUT" });
  await tick();
  children[3].finish();
  await occupied[1];
  expect((await next).content).toBe("Body");
});

// A worker that never reaches readiness still consumes bounded capacity.
it("bounds recipe startup and rejects missing or malformed readiness", async () => {
  vi.useFakeTimers();
  const { owner, children } = controlled();
  const pending = owner
    .matchRecipes({ recipes: [], url: "https://example.test/" }, signal())
    .catch((error) => error);
  await tick();
  await vi.advanceTimersByTimeAsync(30000);
  expect(children[0].options.signal!.aborted).toBe(true);
  children[0].finish();
  expect(await pending).toMatchObject({ code: "EXTRACTION_TIMEOUT" });
  const invalid = make(async (_executable, _args, options) => {
    options.onStdoutChunk?.(Buffer.from("invalid"));
    return output();
  });
  await expect(
    invalid.matchRecipes(
      { recipes: [], url: "https://example.test/" },
      signal()
    )
  ).rejects.toMatchObject({ code: "EXTRACTION_PROCESS_FAILED" });
  const missing = make(async () => ({
    stdout: JSON.stringify({ ok: true, result: null }),
    stderr: "",
    exitCode: 0,
  }));
  await expect(
    missing.matchRecipes(
      { recipes: [], url: "https://example.test/" },
      signal()
    )
  ).rejects.toMatchObject({ code: "EXTRACTION_PROCESS_FAILED" });
});

it("terminates a real CPU-bound recipe pattern and accepts subsequent matching", async () => {
  const owner = make();
  await expect(
    owner.matchRecipes(
      {
        url: "https://example.test/",
        content: "a".repeat(60000) + "!",
        recipes: [
          {
            id: "regex",
            domain: "other.test",
            contentPatterns: Array.from({ length: 32 }, () => "(a+)+$"),
          },
        ],
      },
      signal()
    )
  ).rejects.toMatchObject({ code: "EXTRACTION_TIMEOUT" });
  expect(
    await owner.matchRecipes(
      {
        url: "https://example.test/",
        recipes: [{ id: "domain", domain: "example.test" }],
      },
      signal()
    )
  ).toBe("domain");
}, 35000);
