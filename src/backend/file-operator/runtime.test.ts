// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import JSZip from "jszip";
import path from "node:path";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { createFileOperatorTool, type FileOperatorPorts } from "./runtime";
import { createNativeToolPlan } from "../chat/execution/native-tools";
import { runNativeBatch } from "../chat/execution/native-batch";
import type { ToolCallContext } from "../tools/types";
import type { ContextFilePolicy } from "../../background-runtime/host/context-file-policy";
import type { ToolArguments } from "../../shared/runtime/tools";
import type { ChatAgent } from "../../shared/agents/types";
import { DEFAULT_AGENT_KNOWLEDGE_ACCESS } from "../../shared/agents/knowledge-access";
import { stringifyToolResult } from "../../utils/toolResult";
import { createAgentImageAccess } from "../agents/image-access";
import { createToolFixture, deferred } from "../tools/__tests__/fixture";
import { DEFAULT_TOOL_CALL_CONFIG } from "../../shared/agents/types";
let root: string,
  allowed: string,
  policy: ContextFilePolicy,
  ports: FileOperatorPorts;
const approval = vi.fn(async () => {});
function context(signal = new AbortController().signal): ToolCallContext {
  return {
    signal,
    taskId: crypto.randomUUID(),
    settings: {},
    requestApproval: approval,
    reportProgress() {},
  };
}
let dispose: (() => void | Promise<void>) | undefined;
let invoke: (
  method: string,
  args: ToolArguments,
  ctx?: ToolCallContext
) => Promise<any>;
beforeEach(async () => {
  root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "aio-backend-files-"))
  );
  allowed = path.join(root, "allowed");
  await fs.mkdir(allowed);
  policy = {
    sandboxMode: "whitelist",
    allowedDirectories: [allowed],
    blackListRules: [],
    maxFileSize: 1024 * 1024,
  };
  ports = {
    loadPolicy: async () => structuredClone(policy),
    recycle: vi.fn(async () => {}),
  };
  approval.mockReset();
  approval.mockResolvedValue(undefined);
  const service = createFileOperatorTool(root, ports);
  dispose = service.dispose;
  invoke = async (method, args, ctx = context()) =>
    service.methods
      .find((item) => item.metadata.name === method)!
      .invoke(args, ctx);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await dispose?.();
  await fs.rm(root, { recursive: true, force: true });
});
const file = (name: string) => path.join(allowed, name);
it("reads a file while a directory search is awaiting authorization", async () => {
  await fs.writeFile(file("notes.txt"), "ready");
  const entered = deferred(),
    release = deferred();
  let first = true;
  ports.loadPolicy = async () => {
    if (first) {
      first = false;
      entered.resolve();
      await release.promise;
    }
    return structuredClone(policy);
  };
  const service = createFileOperatorTool(root, ports);
  const call = (method: string, args: ToolArguments) =>
    Promise.resolve(
      service.methods
        .find((item) => item.metadata.name === method)!
        .invoke(args, context())
    ) as Promise<any>;
  const search = call("search_files", { path: allowed, pattern: "*.txt" });
  await entered.promise;
  let content: string | undefined;
  const read = call("read_file", { path: file("notes.txt") }).then((result) => {
    content = result.data.content;
  });
  try {
    await vi.waitFor(() => expect(content).toBe("ready"));
  } finally {
    release.resolve();
    await Promise.all([search, read]);
    await service.dispose?.();
  }
});
it("writes, appends in one owner lane, reads literal ranges and protects an existing filename without overwrite", async () => {
  await invoke("write", {
    mode: "write",
    path: file("notes.txt"),
    content: "first\r\nsecond\r\n",
  });
  await invoke("write", {
    mode: "write",
    path: file("notes.txt"),
    content: "renamed",
  });
  expect(await fs.readFile(file("notes(1).txt"), "utf8")).toBe("renamed");
  await Promise.all([
    invoke("write", {
      mode: "append",
      path: file("notes.txt"),
      content: "third\r\n",
    }),
    invoke("write", {
      mode: "append",
      path: file("notes.txt"),
      content: "fourth\r\n",
    }),
  ]);
  const read = await invoke("read_file", {
    path: file("notes.txt"),
    startLine: 2,
    endLine: 3,
  });
  const content = await fs.readFile(file("notes.txt"), "utf8");
  const lines = content.split("\r\n");
  expect(lines.slice(0, 2)).toEqual(["first", "second"]);
  expect(lines.slice(2, 4).sort()).toEqual(["fourth", "third"]);
  expect(lines).toHaveLength(5);
  expect(read.data).toMatchObject({
    content: lines.slice(1, 3).join("\r\n") + "\r\n",
    lineRange: { startLine: 2, endLine: 3, totalLines: 4, returnedLines: 2 },
  });
});
it("applies the saved overwrite policy to full writes and reports the actual path", async () => {
  const target = file("notes.txt");
  await fs.writeFile(target, "original");
  policy.overwritePolicy = "never";
  const renamed = await invoke("write", {
    mode: "write",
    path: target,
    content: "separate copy",
    allowOverwrite: true,
  });
  expect(renamed.data.path).toBe(file("notes(1).txt"));
  expect(await fs.readFile(renamed.data.path, "utf8")).toBe("separate copy");
  expect(await fs.readFile(target, "utf8")).toBe("original");

  policy.overwritePolicy = "always";
  const overwritten = await invoke("write", {
    mode: "write",
    path: target,
    content: "replacement",
    allowOverwrite: false,
  });
  expect(overwritten.data.path).toBe(target);
  expect(await fs.readFile(target, "utf8")).toBe("replacement");
  expect(await fs.readdir(allowed)).toEqual(["notes(1).txt", "notes.txt"]);
});
it("resolves both workspace path forms for file operations and returns the renamed file", async () => {
  const chat = { ...context(), chatSessionId: "chat" };
  const relative = "notes/100%20 完成.txt";
  const reference = "workspace:notes/100%2520%20完成.txt";
  const first = await invoke(
    "write",
    { path: relative, content: "original" },
    chat
  );
  const renamed = await invoke(
    "write",
    { mode: "write", path: reference, content: "new" },
    chat
  );
  expect(renamed.data.path).toBe(
    path.join(path.dirname(first.data.path), "100%20 完成(1).txt")
  );
  expect(stringifyToolResult(renamed)).toContain(renamed.data.path);
  expect(
    (await invoke("read_file", { path: reference }, chat)).data.content
  ).toBe("original");
  await invoke(
    "apply_diff",
    { path: relative, search: "original", replace: "processed" },
    chat
  );
  await invoke("create_directory", { path: "workspace:out" }, chat);
  const copied = await invoke(
    "transfer",
    {
      mode: "copy",
      sourcePath: reference,
      targetPath: "out/copy.txt",
    },
    chat
  );
  expect(await fs.readFile(copied.data.targetPath, "utf8")).toBe("processed");
  const listed = await invoke(
    "inspect",
    { mode: "list", path: "workspace:out" },
    chat
  );
  expect(
    listed.data.entries.map((entry: { path: string }) => entry.path)
  ).toEqual([copied.data.targetPath]);
  const found = await invoke("search_content", { query: "processed" }, chat);
  expect(found.data.matches).toHaveLength(2);
  const filtered = await invoke(
    "search_content",
    { query: "processed", pattern: "copy.*" },
    chat
  );
  expect(
    filtered.data.matches.map((m: { relativePath: string }) => m.relativePath)
  ).toEqual(["out/copy.txt"]);
  await invoke("delete_file", { path: "workspace:out/copy.txt" }, chat);
  expect(ports.recycle).toHaveBeenCalledWith(
    expect.objectContaining({ path: copied.data.targetPath }),
    chat.signal
  );
});

it("keeps workspace references inside the current session while preserving absolute path access", async () => {
  const chat = { ...context(), chatSessionId: "one" };
  const other = { ...context(), chatSessionId: "two" };
  const write = await invoke(
    "write",
    { mode: "write", path: "secret.txt", content: "other session" },
    other
  );
  const {
    data: { path: workspace },
  } = await invoke("get_working_directory", {}, chat);
  await fs.writeFile(file("allowed.txt"), "allowed absolute file");
  await fs.symlink(allowed, path.join(workspace, "alias"), "junction");
  const escape = path
    .relative(workspace, write.data.path)
    .split(path.sep)
    .join("/");
  for (const filename of [
    escape,
    `workspace:%2e%2e/${escape.slice(3)}`,
    "workspace:%2Fabsolute.txt",
    "workspace:%ZZ.txt",
    "alias/allowed.txt",
  ]) {
    await expect(
      invoke("read_file", { path: filename }, chat)
    ).rejects.toMatchObject({ code: "INVALID_FILE_PATH" });
  }
  await expect(
    invoke("read_file", { path: write.data.path }, chat)
  ).rejects.toThrow("只能访问当前会话");
  await expect(
    invoke("read_file", { path: "allowed.txt" })
  ).rejects.toMatchObject({ code: "INVALID_FILE_PATH" });
  expect(
    (await invoke("read_file", { path: file("allowed.txt") }, chat)).data
      .content
  ).toBe("allowed absolute file");
});

it("copies parallel role images into a new workspace directory", async () => {
  ports.agentImages = async (ref) => ({
    bytes: Buffer.from(ref),
    mimeType: "image/png",
    extension: "png",
  });
  const names = ["a", "b", "c", "d"];
  const copies = await Promise.allSettled(
    names.map((name) =>
      invoke(
        "transfer",
        {
          mode: "copy",
          sourcePath: `agent-asset://self/wardrobe/${name}`,
          targetPath: `workspace:refs/${name}.png`,
        },
        { ...context(), chatSessionId: "chat" }
      )
    )
  );
  for (const [index, copy] of copies.entries()) {
    if (copy.status === "rejected") throw copy.reason;
    const target = copy.value.data.targetPath;
    expect(path.basename(target)).toBe(`${names[index]}.png`);
    expect(await fs.readFile(target, "utf8")).toBe(
      `agent-asset://self/wardrobe/${names[index]}`
    );
  }
});
it("copies authorized role images through transfer and keeps destination policy and rollback", async () => {
  const bytes = Buffer.from([137, 80, 78, 71, 0, 255]);
  const viewer: ChatAgent = {
    id: "viewer",
    name: "Viewer",
    profileId: "profile",
    modelId: "model",
    createdAt: "2026-12-22",
  };
  const owner: ChatAgent = {
    ...viewer,
    id: "owner",
    shortId: "library1",
    assets: [
      {
        id: "face",
        entryId: "portrait",
        path: "assets/face.png",
        filename: "face.png",
        type: "image",
      },
    ],
  };
  let current = {
    ...viewer,
    assetLibraries: [{ agentId: owner.id, groupIds: ["default"] }],
  };
  const readImage = vi.fn(async () => ({
    bytes,
    mimeType: "image/png",
    extension: "png",
  }));
  ports.agentImages = createAgentImageAccess(
    async (id) =>
      id === viewer.id ? current : id === owner.id ? owner : undefined,
    { readImage }
  ).readPreview;
  const chat = {
    ...context(),
    chatSessionId: "chat",
    agent: {
      id: viewer.id,
      revision: 1,
      knowledgeAccess: DEFAULT_AGENT_KNOWLEDGE_ACCESS,
    },
  };
  const {
    data: { path: workspace },
  } = await invoke("get_working_directory", {}, chat);
  const target = path.join(workspace, "face.png");
  const args = {
    mode: "copy",
    sourcePath: "agent-asset://library1/default/face",
    targetPath: "workspace:face.png",
  };

  await expect(
    invoke("transfer", { ...args, targetPath: file("outside.png") }, chat)
  ).rejects.toMatchObject({ code: "INVALID_FILE_PATH" });
  await expect(
    invoke("transfer", { ...args, mode: "move" }, chat)
  ).rejects.toMatchObject({ code: "INVALID_ARGUMENTS" });
  policy.blackListRules = [{ path: target, type: "approve" }];
  approval.mockRejectedValueOnce(new Error("approval denied"));
  await expect(invoke("transfer", args, chat)).rejects.toThrow(
    "approval denied"
  );
  expect(readImage).not.toHaveBeenCalled();

  const copy = await invoke("transfer", args, chat);
  expect(copy.data).toMatchObject({
    sourcePath: args.sourcePath,
    targetPath: target,
  });
  expect(await fs.readFile(target)).toEqual(bytes);
  await fs.writeFile(target, "existing");
  policy.overwritePolicy = "never";
  await expect(
    invoke("transfer", { ...args, allowOverwrite: true }, chat)
  ).rejects.toMatchObject({ code: "FILE_EXISTS" });
  expect(await fs.readFile(target, "utf8")).toBe("existing");

  policy.overwritePolicy = "always";
  // A file destination typo must never replace the whole working directory.
  await expect(
    invoke("transfer", { ...args, targetPath: "workspace:." }, chat)
  ).rejects.toMatchObject({ code: "INVALID_FILE" });
  expect(await fs.readFile(target, "utf8")).toBe("existing");
  const link = fs.link.bind(fs);
  const failingLink = vi
    .spyOn(fs, "link")
    .mockImplementation(async (from, to) => {
      if (String(to) === target && String(from).endsWith(".tmp"))
        throw new Error("publish failed");
      await link(from, to);
    });
  await expect(invoke("transfer", args, chat)).rejects.toThrow(
    "publish failed"
  );
  failingLink.mockRestore();
  expect(await fs.readFile(target, "utf8")).toBe("existing");
  expect(await fs.readdir(workspace)).toEqual(["face.png"]);
  await invoke("transfer", { ...args, targetPath: target }, chat);
  expect(await fs.readFile(target)).toEqual(bytes);
  current = { ...current, assetLibraries: [] };
  await expect(invoke("transfer", args, chat)).rejects.toMatchObject({
    code: "AGENT_IMAGE_ACCESS_DENIED",
  });
  expect(await fs.readFile(target)).toEqual(bytes);
});
it("applies the shared search/replace algorithm with CRLF preservation and rejects stale content versions", async () => {
  await fs.writeFile(file("notes.md"), "# title\r\noriginal\r\n");
  const read = await invoke("read_file", { path: file("notes.md") });
  const expectedContentHash = stringifyToolResult(read).match(
    /^文件版本（contentHash）：([a-f0-9]{64})$/m
  )?.[1];
  if (!expectedContentHash)
    throw new Error("read_file did not return a content version to the agent");
  expect(expectedContentHash).toBe(read.data.contentHash);
  const applied = await invoke("apply_diff", {
    path: file("notes.md"),
    search: "original\n",
    replace: "replacement\n",
    expectedContentHash,
  });
  const reply = stringifyToolResult(applied);
  expect(reply).toContain("修改前的匹配行：2–3");
  expect(reply).toContain(applied.data.contentHash);
  expect(applied.data).toMatchObject({
    strategy: "exact",
    confidence: 1,
    matchRange: [2, 3],
    warnings: [],
  });
  expect(await fs.readFile(file("notes.md"), "utf8")).toBe(
    "# title\r\nreplacement\r\n"
  );
  await expect(
    invoke("apply_diff", {
      path: file("notes.md"),
      search: "replacement",
      replace: "stale",
      expectedContentHash: read.data.contentHash,
    })
  ).rejects.toMatchObject({ code: "FILE_CHANGED" });
  expect(await fs.readFile(file("notes.md"), "utf8")).toContain("replacement");
});
it.each([
  ["## Test mode ON", "## Test mode OFF"],
  ["const enabled = true", "const enabled = false"],
])(
  "leaves the file byte-for-byte intact when only similar text exists",
  async (actual, search) => {
    const target = file("flags.txt");
    const original = Buffer.from(`\uFEFF# header\r\n${actual}\n# footer\r\n`);
    await fs.writeFile(target, original);
    const read = await invoke("read_file", { path: target });
    await expect(
      invoke("apply_diff", {
        path: target,
        search,
        replace: "changed",
        expectedContentHash: read.data.contentHash,
      })
    ).rejects.toMatchObject({
      code: "DIFF_NOT_FOUND",
      message: expect.stringContaining(`2 | ${actual}`),
      details: {
        editIndex: 1,
        matchCount: 0,
        candidates: [{ line: 2, context: expect.stringContaining("# footer") }],
      },
    });
    expect(await fs.readFile(target)).toEqual(original);
  }
);
it("edits original lines and literal matches together, preserving BOM and line separators", async () => {
  const target = file("lines.md");
  const original = "\uFEFFintro\r\nold\n\rthird\rtail";
  await fs.writeFile(target, original);
  const { data } = await invoke("read_file", {
    path: target,
    startLine: 2,
    endLine: 3,
  });
  const edits: ToolArguments[] = [
    { startLine: 1, endLine: 2, replace: "new\nline\nthree" },
    { startLine: 3, endLine: 3, replace: "filled" },
    { search: "tail", startLine: 5, replace: "end" },
  ];
  const args = { path: target, expectedContentHash: data.contentHash, edits };
  await expect(
    invoke("apply_diff", { path: target, edits })
  ).rejects.toMatchObject({ code: "INVALID_ARGUMENTS" });
  for (const [startLine, code] of [
    [6, "DIFF_RANGE"],
    [2, "DIFF_OVERLAP"],
  ] as const)
    await expect(
      invoke("apply_diff", {
        ...args,
        edits: [
          ...edits,
          { startLine, endLine: startLine, replace: "conflict" },
        ],
      })
    ).rejects.toMatchObject({ code });
  expect(await fs.readFile(target, "utf8")).toBe(original);
  await invoke("apply_diff", args);
  expect(await fs.readFile(target, "utf8")).toBe(
    "\uFEFFnew\r\nline\r\nthree\nfilled\rthird\rend"
  );
  await expect(invoke("apply_diff", args)).rejects.toMatchObject({
    code: "FILE_CHANGED",
    details: {
      reread: [
        { startLine: 1, endLine: 2 },
        { startLine: 3, endLine: 3 },
        { startLine: 5, endLine: 5 },
      ],
    },
  });
});

async function draftFixture() {
  const f = createToolFixture(createFileOperatorTool(root, ports));
  await f.ready;
  const originalDispose = dispose;
  dispose = async () => {
    await f.runtime.shutdown();
    await originalDispose?.();
  };
  const config = {
    ...structuredClone(DEFAULT_TOOL_CALL_CONFIG),
    enabled: true,
    defaultToolEnabled: true,
    defaultAutoApprove: true,
  };
  const agent = f.saveAgent({ toolCallConfig: config });
  const other = f.saveAgent({ toolCallConfig: config });
  const call = async (
    args: ToolArguments,
    { sessionId = "a", id = agent.id, method = "apply_diff", deny = false } = {}
  ) => {
    const receipt = await f.runtime.submitOwnedAgent(
      {
        operationId: crypto.randomUUID(),
        toolId: "aio-file-operator",
        method,
        args,
        agent: { id },
      },
      { kind: "chatGeneration", sessionId, generationId: crypto.randomUUID() }
    );
    return f.client.waitForTask(receipt.id, {
      onApproval: async () => (deny ? "deny" : "approve"),
    });
  };
  return {
    call,
    other,
    configure: (changes: Partial<typeof config>) =>
      f.saveAgent({ ...agent, toolCallConfig: { ...config, ...changes } }),
  };
}
it("resolves multiple ambiguities including repeated matches on one line only for the original owner and version", async () => {
  const { call, other } = await draftFixture();
  const target = file("choices.txt");
  const args = {
    path: target,
    edits: [
      { search: "a", replace: "1" },
      { search: "b", replace: "2" },
      { search: "c", replace: "3" },
    ],
  };
  await fs.writeFile(target, "a a\nb\nb\nc");
  const failed = await call(args);
  expect(failed.result).toMatchObject({
    ambiguities: [
      { editIndex: 1, candidates: [{ column: 1 }, { column: 3 }] },
      { editIndex: 2 },
    ],
  });
  const retry = {
    ticket: (failed.result as ToolArguments).ticket,
    fixes: [
      { editIndex: 1, candidate: 2 },
      { editIndex: 2, candidate: 1 },
    ],
  };
  for (const owner of [
    { sessionId: "other" },
    { id: other.id },
    { method: "write" },
  ])
    expect((await call(retry, owner)).error?.code).toBe("EDIT_TICKET_INVALID");
  expect((await call(retry)).status).toBe("completed");
  expect(await fs.readFile(target, "utf8")).toBe("a 1\n2\nb\n3");
  expect((await call(retry)).error?.code).toBe("EDIT_TICKET_INVALID");
  const stale = await call({ path: target, search: "absent", replace: "new" });
  await fs.writeFile(target, "from outside");
  expect(
    (
      await call({
        ticket: (stale.result as ToolArguments).ticket,
        fixes: [{ editIndex: 1, search: "outside" }],
      })
    ).error?.code
  ).toBe("FILE_CHANGED");
  expect(await fs.readFile(target, "utf8")).toBe("from outside");
});
it("rechecks method, approval and expiry when correcting a failed anchor and only one draft line", async () => {
  const { call, configure } = await draftFixture();
  const target = file("anchor.md");
  await fs.writeFile(target, "intro\r\nbody\r\n");
  const prepare = async () => {
    const task = await call({
      path: target,
      search: "bodx",
      replace: "first\nsecond\nthird",
    });
    return {
      ticket: (task.result as ToolArguments).ticket,
      fixes: [
        {
          editIndex: 1,
          search: "body",
          draftEdits: [{ startLine: 2, endLine: 2, replace: "fixed" }],
        },
      ],
    };
  };
  const retry = await prepare();
  configure({ methodToggles: { "aio-file-operator_apply_diff": false } });
  await expect(call(retry)).rejects.toMatchObject({
    code: "AGENT_METHOD_DISABLED",
  });
  configure({ defaultAutoApprove: false });
  const blocked = await prepare();
  policy.blackListRules = [{ path: target, type: "block" }];
  expect((await call(blocked)).status).toBe("failed");
  policy.blackListRules = [];
  const denied = await call(retry, { deny: true });
  expect(denied.error?.code).toBe("APPROVAL_DENIED");
  expect(denied.approval?.details.args).toMatchObject({
    path: target,
    edits: [{ search: "body", replace: "first\nfixed\nthird" }],
  });
  const expired = await prepare();
  const later = Date.now() + 601000;
  const clock = vi.spyOn(Date, "now").mockReturnValue(later);
  try {
    expect((await call(expired)).error?.code).toBe("EDIT_TICKET_INVALID");
  } finally {
    clock.mockRestore();
  }
  expect(await fs.readFile(target, "utf8")).toBe("intro\r\nbody\r\n");
  expect((await call(await prepare())).status).toBe("completed");
  expect(await fs.readFile(target, "utf8")).toBe(
    "intro\r\nfirst\r\nfixed\r\nthird\r\n"
  );
});
it("corrects oversized write drafts and protects a destination created between attempts", async () => {
  policy.maxFileSize = 12;
  const { call } = await draftFixture();
  const target = file("new.txt");
  const prepare = async () => {
    const failed = await call(
      {
        path: target,
        content: "first\nway too long\nend",
        allowOverwrite: true,
      },
      { method: "write" }
    );
    return {
      ticket: (failed.result as ToolArguments).ticket,
      fixes: [
        {
          editIndex: 1,
          draftEdits: [{ startLine: 2, endLine: 2, replace: "ok" }],
        },
      ],
    };
  };
  const retry = await prepare();
  await fs.writeFile(target, "external");
  expect((await call(retry, { method: "write" })).error?.code).toBe(
    "FILE_CHANGED"
  );
  expect(await fs.readFile(target, "utf8")).toBe("external");
  expect((await call(await prepare(), { method: "write" })).status).toBe(
    "completed"
  );
  expect(await fs.readFile(target, "utf8")).toBe("first\nok\nend");
});
it("requires a unique exact match or explicit scope and counts replace-all hits", async () => {
  const target = file("repeat.txt");
  const original = Buffer.from("repeat\r\nkeep\nrepeat\rrepeat");
  await fs.writeFile(target, original);
  const args = { path: target, search: "repeat", replace: "updated" };
  await expect(invoke("apply_diff", args)).rejects.toMatchObject({
    code: "DIFF_AMBIGUOUS",
    details: {
      editIndex: 1,
      matchCount: 3,
      candidates: [1, 3, 4].map((line) => expect.objectContaining({ line })),
    },
  });
  await expect(
    invoke("apply_diff", { ...args, startLine: 2 })
  ).rejects.toMatchObject({
    code: "DIFF_NOT_FOUND",
    details: { editIndex: 1, matchCount: 0 },
  });
  expect(await fs.readFile(target)).toEqual(original);
  const single = await invoke("apply_diff", { ...args, startLine: 3 });
  expect(single.data).toMatchObject({
    matchRange: [3, 3],
    matchCount: 1,
    duplicateCount: 3,
  });
  expect(await fs.readFile(target, "utf8")).toBe(
    "repeat\r\nkeep\nupdated\rrepeat"
  );
  const all = await invoke("apply_diff", { ...args, replaceAll: true });
  expect(all.data).toMatchObject({
    matchCount: 2,
    edits: [{ editIndex: 1, matchCount: 2 }],
  });
  expect(stringifyToolResult(all)).toContain("替换 2 处");
  expect(await fs.readFile(target, "utf8")).toBe(
    "updated\r\nkeep\nupdated\rupdated"
  );
});
it("preserves mixed line endings and applies batch edits against the same original bytes", async () => {
  const target = file("batch.txt");
  const original = Buffer.from("\uFEFF7 | source\r\nnext\nomega\rtail\r\n");
  await fs.writeFile(target, original);
  const read = await invoke("read_file", { path: target });
  const edits = [
    { search: "next\r\nomega", replace: "7 | source\nadded" },
    { search: "7 | source", replace: "1 | final" },
  ];
  const applied = await invoke("apply_diff", {
    path: target,
    edits,
    expectedContentHash: read.data.contentHash,
  });
  expect(applied.data).toMatchObject({
    matchCount: 2,
    edits: [
      { editIndex: 1, matchCount: 1, matchRange: [2, 3] },
      { editIndex: 2, matchCount: 1, matchRange: [1, 1] },
    ],
  });
  expect(stringifyToolResult(applied)).toContain("第 2 组替换 1 处");
  const updated = Buffer.from("\uFEFF1 | final\r\n7 | source\nadded\rtail\r\n");
  expect(await fs.readFile(target)).toEqual(updated);
  await expect(
    invoke("apply_diff", {
      path: target,
      edits: [{ search: "tail", replace: "stale" }],
      expectedContentHash: read.data.contentHash,
    })
  ).rejects.toMatchObject({ code: "FILE_CHANGED" });
  expect(await fs.readFile(target)).toEqual(updated);
});
it("rejects a missing or overlapping edit group without publishing any edits", async () => {
  const target = file("atomic.txt");
  const original = Buffer.from("alpha\r\nbeta\n");
  await fs.writeFile(target, original);
  const first = { search: "alpha", replace: "gamma" };
  await expect(
    invoke("apply_diff", {
      path: target,
      edits: [first, { search: "gamma", replace: "staged-only" }],
    })
  ).rejects.toMatchObject({
    code: "DIFF_NOT_FOUND",
    details: { editIndex: 2, matchCount: 0 },
  });
  expect(await fs.readFile(target)).toEqual(original);
  await expect(
    invoke("apply_diff", {
      path: target,
      edits: [first, { search: "pha\nbeta", replace: "overlap" }],
    })
  ).rejects.toMatchObject({
    code: "DIFF_OVERLAP",
    details: { editIndex: 2, conflictingEditIndex: 1, matchCount: 1 },
  });
  expect(await fs.readFile(target)).toEqual(original);
});
it("uses persisted path policy for block and approval rules, ignoring argument-side grants", async () => {
  const target = file("approve.txt");
  await fs.writeFile(target, "kept");
  policy.blackListRules = [{ path: target, type: "approve" }];
  approval.mockRejectedValueOnce(Error("denied"));
  await expect(
    invoke("write", {
      mode: "write",
      path: target,
      content: "changed",
      allowOverwrite: true,
      approvalGranted: true,
      security: { approvalGranted: true },
    })
  ).rejects.toThrow("denied");
  expect(await fs.readFile(target, "utf8")).toBe("kept");
  await invoke("write", { mode: "append", path: target, content: " accepted" });
  expect(await fs.readFile(target, "utf8")).toBe("kept accepted");
  policy.blackListRules = [{ path: target, type: "block" }];
  await expect(invoke("read_file", { path: target })).rejects.toThrow("禁止");
  await expect(
    invoke("write", {
      mode: "write",
      path: path.join(root, "outside.txt"),
      content: "blocked",
    })
  ).rejects.toThrow("白名单");
});
it("rechecks changed policy after approval before side effects and cancels an operation queued behind that approval", async () => {
  const target = file("pending.txt");
  await fs.writeFile(target, "kept");
  policy.blackListRules = [{ path: target, type: "approve" }];
  let release!: () => void;
  approval.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      })
  );
  const first = invoke("write", {
    mode: "append",
    path: target,
    content: " first",
  });
  await vi.waitFor(() => expect(approval).toHaveBeenCalledTimes(1));
  const controller = new AbortController();
  const queued = invoke(
    "write",
    { mode: "append", path: target, content: " queued" },
    context(controller.signal)
  );
  controller.abort(Error("cancelled"));
  await expect(queued).rejects.toThrow("cancelled");
  policy.blackListRules = [{ path: target, type: "block" }];
  release();
  await expect(first).rejects.toMatchObject({ code: "FILE_POLICY_CHANGED" });
  expect(await fs.readFile(target, "utf8")).toBe("kept");
});
it("filters blocked or unapproved descendants in directory reads and bounded recursive search", async () => {
  await fs.mkdir(file("sub"));
  await fs.writeFile(file("visible.txt"), "text");
  await fs.writeFile(file("sub/match.txt"), "text");
  await fs.writeFile(file("hidden.txt"), "secret");
  await fs.writeFile(file("approval.txt"), "private");
  policy.blackListRules = [
    { path: file("hidden.txt"), type: "block" },
    { path: file("approval.txt"), type: "approve" },
  ];
  const listing = await invoke("inspect", { mode: "list", path: allowed });
  expect(listing.data.entries.map((entry: any) => entry.name)).toEqual([
    "sub",
    "visible.txt",
  ]);
  const search = await invoke("search_files", {
    directoryPath: allowed,
    pattern: "*.txt",
    recursive: true,
    maxResults: 1,
  });
  expect(search.data.hits).toHaveLength(1);
  expect(search.data.hits[0].name).toBe("visible.txt");
  expect(search.data.truncated).toBe(true);
  expect(stringifyToolResult(search)).toContain(`搜索目录：${allowed}`);
  expect(stringifyToolResult(search)).toContain("还有更多匹配");
  const all = await invoke("search_files", {
    directoryPath: allowed,
    pattern: "txt",
    recursive: true,
    maxResults: 2,
  });
  expect(all.data.truncated).toBe(false);
  expect(stringifyToolResult(all)).not.toContain("还有更多匹配");
  expect(all.data.hits.map((entry: any) => entry.name).sort()).toEqual([
    "match.txt",
    "visible.txt",
  ]);
});
it("prunes ignored trees in filename search while allowing a directly selected dependency root", async () => {
  await fs.mkdir(file("sub"));
  await fs.mkdir(file("node_modules"));
  await fs.mkdir(file(".git"));
  await fs.mkdir(file("dist"));
  for (const name of [
    "sub/keep.omit.ts",
    "sub/skip.omit.ts",
    "node_modules/dependency.ts",
    ".git/internal.ts",
    "dist/bundle.ts",
    ".hidden.ts",
  ])
    await fs.writeFile(file(name), "text");
  await fs.writeFile(file(".gitignore"), "dist/\n*.omit.ts\n");
  await fs.writeFile(file("sub/.gitignore"), "!keep.omit.ts\n");
  const search = await invoke("search_files", {
    directoryPath: allowed,
    pattern: "*.ts",
  });
  expect(search.data.hits.map((hit: any) => hit.relativePath).sort()).toEqual([
    ".hidden.ts",
    path.join("sub", "keep.omit.ts"),
  ]);
  expect(search.data).toMatchObject({ stopReason: null, truncated: false });
  const direct = await invoke("search_files", {
    directoryPath: file("node_modules"),
    pattern: "*.ts",
  });
  expect(direct.data.hits.map((hit: any) => hit.name)).toEqual([
    "dependency.ts",
  ]);
});
it.each(["time", "entries"])(
  "returns partial filename results when the %s budget is reached",
  async (reason) => {
    await fs.writeFile(file("match.txt"), "text");
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const original = fs.opendir.bind(fs);
    const opened = await original(allowed);
    let closed = false;
    vi.spyOn(fs, "opendir").mockResolvedValue({
      async *[Symbol.asyncIterator]() {
        try {
          for await (const entry of opened) yield entry;
          if (reason === "time") now = 10_001;
          for (let index = 0; index < 20_001; index++)
            yield {
              name: "unrelated.bin",
              isDirectory: () => false,
              isFile: () => true,
            };
        } finally {
          closed = true;
        }
      },
    } as any);
    const result = await invoke("search_files", {
      directoryPath: allowed,
      pattern: "*.txt",
    });
    expect(result.data.hits.map((hit: any) => hit.name)).toEqual(["match.txt"]);
    expect(result.data).toMatchObject({ stopReason: reason, truncated: false });
    expect(result.data.warnings).toHaveLength(1);
    expect(stringifyToolResult(result)).toContain(result.data.warnings[0]);
    expect(closed).toBe(true);
  }
);
it("cancels filename scanning and releases the directory for the next operation", async () => {
  await fs.writeFile(file("match.txt"), "text");
  const controller = new AbortController();
  const original = fs.opendir.bind(fs);
  let closed = false;
  vi.spyOn(fs, "opendir").mockImplementationOnce(async (...args) => {
    const opened = await original(...args);
    return {
      async *[Symbol.asyncIterator]() {
        try {
          for await (const entry of opened) {
            controller.abort(Error("cancelled"));
            yield entry;
          }
        } finally {
          closed = true;
        }
      },
    } as any;
  });
  await expect(
    invoke(
      "search_files",
      { directoryPath: allowed, pattern: "*" },
      context(controller.signal)
    )
  ).rejects.toThrow("cancelled");
  expect(closed).toBe(true);
  expect(
    (await invoke("read_file", { path: file("match.txt") })).data.content
  ).toBe("text");
});
it("searches literal text with file and ignore filters and presents read_file locations to the agent", async () => {
  await fs.mkdir(file("sub"));
  await fs.mkdir(file("node_modules"));
  for (const [name, data] of [
    [".gitignore", "*.omit.ts\n"],
    ["sub/.gitignore", "!keep.omit.ts\n"],
    ["sub/keep.omit.ts", "first\r\nA+B? | yes\r\n"],
    ["sub/skip.omit.ts", "a+b?"],
    ["node_modules/dependency.ts", "a+b?"],
    ["unrelated.ts", "abbb"],
    ["picture.ts", "a+b?\0"],
    [".hidden.ts", "a+b?"],
    ["note.md", "a+b?"],
  ])
    await fs.writeFile(file(name), data);
  const search = { directoryPath: allowed, query: "a+b?", extensions: [".TS"] };
  const result = await invoke("search_content", search);
  expect(result.data).toMatchObject({
    directoryPath: allowed,
    matches: [
      {
        relativePath: "sub/keep.omit.ts",
        lineNumber: 2,
        snippet: "A+B? | yes",
      },
    ],
    stopReason: null,
  });
  expect(result.content[0].text).toContain(
    "| sub/keep.omit.ts | 2 | A+B? \\| yes |"
  );
  const hit = result.data.matches[0];
  const read = await invoke("read_file", {
    path: path.join(result.data.directoryPath, hit.relativePath),
    startLine: Math.max(1, hit.lineNumber - 1),
    endLine: hit.lineNumber + 1,
  });
  expect(read.data.content).toBe("first\r\nA+B? | yes\r\n");
  const exact = await invoke("search_content", {
    ...search,
    caseSensitive: true,
    includeHidden: true,
  });
  expect(exact.data.matches).toEqual([
    { relativePath: ".hidden.ts", lineNumber: 1, snippet: "a+b?" },
  ]);
});
it("filters restricted descendants and links, while allowing an explicitly approved search root", async () => {
  await fs.mkdir(file("private"));
  await fs.writeFile(file("private/hit.txt"), "needle private");
  await fs.writeFile(file("hidden.txt"), "needle blocked");
  await fs.writeFile(file("public.txt"), "needle public");
  const outside = path.join(root, "other");
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, "outside.txt"), "needle outside");
  policy.allowedDirectories.push(outside);
  await fs.symlink(outside, file("link"), "junction");
  policy.blackListRules = [
    { path: file("private"), type: "approve" },
    { path: file("hidden.txt"), type: "block" },
  ];
  const result = await invoke("search_content", {
    directoryPath: allowed,
    query: "needle",
  });
  expect(result.data.matches).toEqual([
    { relativePath: "public.txt", lineNumber: 1, snippet: "needle public" },
  ]);
  expect(approval).not.toHaveBeenCalled();
  const approved = await invoke("search_content", {
    directoryPath: file("private"),
    query: "needle",
  });
  expect(approval).toHaveBeenCalledTimes(1);
  expect(approved.data.matches[0].snippet).toBe("needle private");
});
it("reports partial content results and caps reads even for a search with no matches", async () => {
  await fs.writeFile(file("hits.txt"), "needle\nneedle\n");
  const search = { directoryPath: allowed, query: "needle", maxResults: 1 };
  const partial = await invoke("search_content", search);
  expect(partial.data).toMatchObject({
    matches: [{ relativePath: "hits.txt", lineNumber: 1 }],
    stopReason: "results",
  });
  expect(partial.data.warnings).toHaveLength(1);

  const MiB = 1024 ** 2;
  policy.maxFileSize = 2 * MiB;
  await fs.writeFile(file("first.dat"), Buffer.alloc(2 * MiB, "x"));
  for (let index = 0; index < 32; index++)
    await fs.link(file("first.dat"), file(`copy-${index}.dat`));
  const empty = await invoke("search_content", {
    ...search,
    extensions: ["dat"],
  });
  expect(empty.data).toMatchObject({ matches: [], stopReason: "bytes" });
  expect(empty.data.warnings).toHaveLength(1);
});
it("reports whether the path exists in the Agent-facing result", async () => {
  const target = file("presence-check.txt");
  const absent = await invoke("inspect", { mode: "exists", path: target });
  await fs.writeFile(target, "fixture");
  const present = await invoke("inspect", { mode: "exists", path: target });
  expect((await invoke("inspect", { path: target })).data).toMatchObject({
    exists: true,
    metadata: { isFile: true, size: 7 },
  });
  expect(absent).toMatchObject({
    data: { exists: false },
    content: [{ text: expect.stringContaining("不存在") }],
  });
  expect(present).toMatchObject({
    data: { exists: true },
    content: [{ text: expect.stringContaining("路径存在") }],
  });
});
it("requires a concrete write or transfer action before changing a file", async () => {
  const sourcePath = file("keep.txt"),
    targetPath = file("other.txt");
  await fs.writeFile(sourcePath, "before");
  await expect(
    invoke("transfer", { sourcePath, targetPath })
  ).rejects.toMatchObject({ code: "INVALID_ARGUMENTS" });
  await expect(
    invoke("write", {
      path: sourcePath,
      content: "after",
      mode: "append",
      allowOverwrite: true,
    })
  ).rejects.toMatchObject({ code: "INVALID_ARGUMENTS" });
  expect(await fs.readFile(sourcePath, "utf8")).toBe("before");
  expect(await fs.readdir(allowed)).toEqual(["keep.txt"]);
});
it("copies directories, moves files and rejects blocked nested paths before publishing a destination", async () => {
  await fs.mkdir(file("source"));
  await fs.writeFile(file("source/note.txt"), "original");
  const copy = await invoke("transfer", {
    mode: "copy",
    sourcePath: file("source"),
    targetPath: file("copy"),
  });
  expect(stringifyToolResult(copy)).toContain(
    `源路径：${file("source")}\n目标路径：${file("copy")}`
  );
  expect(await fs.readFile(file("copy/note.txt"), "utf8")).toBe("original");
  const move = await invoke("transfer", {
    mode: "move",
    sourcePath: file("copy/note.txt"),
    targetPath: file("moved.txt"),
  });
  expect(stringifyToolResult(move)).toContain(
    `源路径：${file("copy/note.txt")}\n目标路径：${file("moved.txt")}`
  );
  expect(await fs.readFile(file("moved.txt"), "utf8")).toBe("original");
  await expect(
    invoke("transfer", {
      mode: "copy",
      sourcePath: file("source/note.txt"),
      targetPath: file("moved.txt"),
    })
  ).rejects.toMatchObject({ code: "FILE_EXISTS" });
  policy.blackListRules = [{ path: file("source/note.txt"), type: "block" }];
  await expect(
    invoke("transfer", {
      mode: "copy",
      sourcePath: file("source"),
      targetPath: file("blocked-copy"),
    })
  ).rejects.toThrow("禁止");
  expect(
    (await invoke("inspect", { mode: "exists", path: file("blocked-copy") }))
      .data.exists
  ).toBe(false);
});
it("rejects an oversized edit without changing the original and hands approved deletion to the private native recycler", async () => {
  await fs.writeFile(file("small.txt"), "small");
  policy.maxFileSize = 5;
  await expect(
    invoke("write", {
      mode: "append",
      path: file("small.txt"),
      content: "too big",
    })
  ).rejects.toThrow("大小");
  expect(await fs.readFile(file("small.txt"), "utf8")).toBe("small");
  policy.blackListRules = [{ path: file("small.txt"), type: "approve" }];
  await invoke("delete_file", { path: file("small.txt") });
  expect(ports.recycle).toHaveBeenCalledWith(
    {
      path: await fs.realpath(file("small.txt")),
      security: {
        ...policy,
        approvalGranted: true,
        sessionWorkspaces: { base: path.join(root, "chat-workspaces") },
      },
    },
    expect.any(AbortSignal)
  );
});

it("keeps an original content precondition separate from an auto-renamed destination", async () => {
  await fs.writeFile(file("version.txt"), "original");
  const read = await invoke("read_file", { path: file("version.txt") });
  const renamed = await invoke("write", {
    mode: "write",
    path: file("version.txt"),
    content: "new document",
    expectedContentHash: read.data.contentHash,
  });
  expect(renamed.data.path).toBe(file("version(1).txt"));
  expect(await fs.readFile(file("version.txt"), "utf8")).toBe("original");
  expect(await fs.readFile(file("version(1).txt"), "utf8")).toBe(
    "new document"
  );
  await fs.writeFile(file("version.txt"), "changed externally");
  await expect(
    invoke("write", {
      mode: "write",
      path: file("version.txt"),
      content: "stale",
      expectedContentHash: read.data.contentHash,
    })
  ).rejects.toMatchObject({ code: "FILE_CHANGED" });
  expect(await fs.readdir(allowed)).toEqual(["version(1).txt", "version.txt"]);
});
it.each(["copy", "move"])(
  "%s preserves a newly occupied destination and keeps the source",
  async (method) => {
    await fs.mkdir(file("source"));
    await fs.writeFile(file("source/note.txt"), "original");
    const copy = fs.copyFile.bind(fs);
    vi.spyOn(fs, "copyFile").mockImplementation(async (...args) => {
      await copy(...args);
      await fs.mkdir(file("target"));
      await fs.writeFile(file("target/foreign.txt"), "external");
    });
    await expect(
      invoke("transfer", {
        mode: method,
        sourcePath: file("source"),
        targetPath: file("target"),
      })
    ).rejects.toMatchObject({ code: "FILE_CHANGED" });
    expect(await fs.readFile(file("source/note.txt"), "utf8")).toBe("original");
    expect(await fs.readFile(file("target/foreign.txt"), "utf8")).toBe(
      "external"
    );
    expect((await fs.readdir(allowed)).sort()).toEqual(["source", "target"]);
  }
);
it("rechecks already copied descendants before publishing a directory", async () => {
  await fs.mkdir(file("source"));
  await fs.writeFile(file("source/a.txt"), "first");
  await fs.writeFile(file("source/b.txt"), "second");
  const copy = fs.copyFile.bind(fs);
  vi.spyOn(fs, "copyFile").mockImplementation(async (...args) => {
    await copy(...args);
    if (String(args[0]).endsWith("b.txt"))
      await fs.writeFile(file("source/a.txt"), "changed after its copy");
  });
  await expect(
    invoke("transfer", {
      mode: "move",
      sourcePath: file("source"),
      targetPath: file("target"),
    })
  ).rejects.toMatchObject({ code: "FILE_CHANGED" });
  expect(await fs.readFile(file("source/a.txt"), "utf8")).toBe(
    "changed after its copy"
  );
  expect(await fs.readdir(allowed)).toEqual(["source"]);
});
it("retains source additions after destination publication and reports both paths", async () => {
  await fs.mkdir(file("source"));
  await fs.writeFile(file("source/a.txt"), "first");
  const unlink = fs.unlink.bind(fs);
  vi.spyOn(fs, "unlink").mockImplementation(async (filename) => {
    await unlink(filename);
    if (String(filename) === file("source/a.txt"))
      await fs.writeFile(file("source/new.txt"), "external new content");
  });
  await expect(
    invoke("transfer", {
      mode: "move",
      sourcePath: file("source"),
      targetPath: file("target"),
    })
  ).rejects.toMatchObject({
    code: "FILE_MOVE_SOURCE_RETAINED",
    details: { sourcePath: file("source"), targetPath: file("target") },
  });
  expect(await fs.readFile(file("target/a.txt"), "utf8")).toBe("first");
  expect(await fs.readFile(file("source/new.txt"), "utf8")).toBe(
    "external new content"
  );
  expect((await fs.readdir(allowed)).sort()).toEqual(["source", "target"]);
});

it("never overwrites a file that appears between destination validation and exclusive publication", async () => {
  await fs.writeFile(file("source.txt"), "original");
  const link = fs.link.bind(fs);
  vi.spyOn(fs, "link").mockImplementation(async (from, to) => {
    if (String(to) === file("target.txt"))
      await fs.writeFile(file("target.txt"), "external");
    await link(from, to);
  });
  await expect(
    invoke("transfer", {
      mode: "move",
      sourcePath: file("source.txt"),
      targetPath: file("target.txt"),
    })
  ).rejects.toMatchObject({ code: "EEXIST" });
  expect(await fs.readFile(file("source.txt"), "utf8")).toBe("original");
  expect(await fs.readFile(file("target.txt"), "utf8")).toBe("external");
  expect((await fs.readdir(allowed)).sort()).toEqual([
    "source.txt",
    "target.txt",
  ]);
});

it("extracts modern Office text in the backend", async () => {
  const docx = new JSZip();
  docx.file(
    "[Content_Types].xml",
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
  );
  docx.file(
    "_rels/.rels",
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
  );
  docx.file(
    "word/document.xml",
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Office document</w:t></w:r></w:p></w:body></w:document>'
  );
  const pptx = new JSZip();
  pptx.file(
    "ppt/slides/slide1.xml",
    "<p:sld><a:t>Office presentation</a:t></p:sld>"
  );
  const xlsx = new JSZip();
  xlsx.file(
    "xl/sharedStrings.xml",
    "<sst><si><t>Office spreadsheet</t></si></sst>"
  );
  xlsx.file(
    "xl/worksheets/sheet1.xml",
    '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c></row></sheetData></worksheet>'
  );
  for (const [extension, zip, expected] of [
    ["docx", docx, "Office document"],
    ["pptx", pptx, "Office presentation"],
    ["xlsx", xlsx, "Office spreadsheet"],
  ] as const) {
    const target = file("document." + extension);
    await fs.writeFile(target, await zip.generateAsync({ type: "nodebuffer" }));
    const read = await invoke("read_file", { path: target });
    expect(read.data.content).toContain(expected);
    expect(read.content[0].text).toContain(expected);
  }
});

it("reads images by default and attaches audio-only MP4 segments on request", async () => {
  await fs.writeFile(file("image.png"), Buffer.from([137, 80, 78, 71]));
  const media = await invoke("read_file", { path: file("image.png") });
  expect(media.localMedia).toMatchObject([
    { path: file("image.png"), type: "image", mimeType: "image/png", size: 4 },
  ]);
  const path = file("recording.m4s");
  await fs.writeFile(
    path,
    Buffer.from(
      "000000106674797069736f6d00000000" + // ftyp isom
        "0000002c6d6f6f76000000247472616b0000001c6d646961" + // moov/trak/mdia
        "0000001468646c720000000000000000736f756e",
      "hex" // hdlr soun
    )
  );
  const audio = await invoke("read_file", { path, includeMedia: true });
  expect(audio.localMedia).toMatchObject([
    { path, type: "audio", mimeType: "audio/mp4" },
  ]);
});

it("preserves a concurrently replaced published destination and keeps the move source", async () => {
  await fs.writeFile(file("source.txt"), "original");
  const link = fs.link.bind(fs);
  vi.spyOn(fs, "link").mockImplementation(async (from, to) => {
    await link(from, to);
    if (String(to) === file("target.txt")) {
      await fs.unlink(to);
      await fs.writeFile(to, "external replacement");
    }
  });
  await expect(
    invoke("transfer", {
      mode: "move",
      sourcePath: file("source.txt"),
      targetPath: file("target.txt"),
    })
  ).rejects.toMatchObject({ code: "FILE_CHANGED" });
  expect(await fs.readFile(file("source.txt"), "utf8")).toBe("original");
  expect(await fs.readFile(file("target.txt"), "utf8")).toBe(
    "external replacement"
  );
  expect((await fs.readdir(allowed)).sort()).toEqual([
    "source.txt",
    "target.txt",
  ]);
});

it("recycles a selected directory link itself instead of its canonical destination", async () => {
  await fs.mkdir(file("original-directory"));
  await fs.writeFile(file("original-directory/note.txt"), "keep destination");
  await fs.symlink(
    file("original-directory"),
    file("selected-link"),
    process.platform === "win32" ? "junction" : "dir"
  );
  const recycled = await invoke("delete_file", { path: file("selected-link") });
  expect(ports.recycle).toHaveBeenCalledExactlyOnceWith(
    {
      path: file("selected-link"),
      security: {
        ...policy,
        approvalGranted: false,
        sessionWorkspaces: { base: path.join(root, "chat-workspaces") },
      },
    },
    expect.any(AbortSignal)
  );
  expect(recycled.data.path).toBe(file("selected-link"));
  expect(await fs.readFile(file("original-directory/note.txt"), "utf8")).toBe(
    "keep destination"
  );
});

it("ends a page at the last complete line within the byte limit", async () => {
  const target = file("lines.txt");
  const completeLines = "first\n" + "字".repeat(220) + "\r\n";
  const nextLine = "下一行".repeat(50) + "\n";
  policy.maxReadTextBytes = 1024;
  await fs.writeFile(target, completeLines + nextLine);
  const first = await invoke("read_file", { path: target });
  expect(first.data.content).toBe(completeLines);
  expect(first.data.lineRange).toMatchObject({
    startLine: 1,
    endLine: 2,
    totalLines: 3,
  });
  expect(first.data.nextOffset).toBe(completeLines.length);
  const second = await invoke("read_file", {
    path: target,
    offset: first.data.nextOffset,
  });
  expect(second.data.content).toBe(nextLine);
  expect(second.data.lineRange).toMatchObject({
    startLine: 3,
    endLine: 3,
    totalLines: 3,
  });
  expect(second.data.nextOffset).toBeUndefined();
});

it("keeps CRLF together when splitting an oversized line", async () => {
  const target = file("crlf.txt");
  const longLine = "x".repeat(1023);
  policy.maxReadTextBytes = 1024;
  await fs.writeFile(target, longLine + "\r\nnext\r\n");
  const first = await invoke("read_file", { path: target });
  expect(first.data.content).toBe(longLine);
  const second = await invoke("read_file", {
    path: target,
    offset: first.data.nextOffset,
  });
  expect(second.data.content).toBe("\r\nnext\r\n");
});

it("paginates a single large UTF-8 line without losing text", async () => {
  const target = file("large.json");
  const body = "a".repeat(1023) + "🐈" + "末尾";
  policy.maxReadTextBytes = 1024;
  await fs.writeFile(target, body);
  const args = { path: target, startLine: 1, endLine: 1 };
  const first = await invoke("read_file", args);
  expect(Buffer.byteLength(first.data.content, "utf8")).toBe(1023);
  expect(first.data.nextOffset).toBe(1023);
  const second = await invoke("read_file", {
    ...args,
    offset: first.data.nextOffset,
  });
  expect(first.data.content + second.data.content).toBe(body);
  expect(second.data.nextOffset).toBeUndefined();
});

it("exposes the PDF page count separately from the extracted text", async () => {
  const target = file("notes.pdf");
  const body = "page 1\n--- 分页 ---\npage 2\n";
  await fs.writeFile(target, "%PDF fixture");
  ports.extractPdfText = async () => ({ text: body, pageCount: 2 });
  const reply = stringifyToolResult(
    await invoke("read_file", { path: target })
  );
  const [header, text] = reply.split("\n\n", 2);
  expect(header).toContain("总页数：2");
  expect(text).toBe(body);
});
it("reads legacy document snapshots with original content versions and rechecks saved policy after conversion", async () => {
  const target = file("legacy.doc");
  await fs.writeFile(target, "authorized snapshot");
  const extracted = "first line\nsecond line\nthird line";
  ports.extractLegacyText = vi.fn(async (name, bytes, maxBytes, signal) => {
    expect(name).toBe("legacy.doc");
    expect(Buffer.from(bytes).toString()).toBe("authorized snapshot");
    expect(maxBytes).toBe(policy.maxFileSize);
    expect(signal.aborted).toBe(false);
    await fs.writeFile(target, "new external version");
    return extracted;
  });
  const original = await invoke("read_file", {
    path: target,
    startLine: 2,
    endLine: 2,
  });
  expect(original.data).toMatchObject({
    content: "second line\n",
    size: 19,
    lineRange: { startLine: 2, endLine: 2, totalLines: 3 },
  });
  const { createHash } = await import("node:crypto");
  expect(original.data.contentHash).toBe(
    createHash("sha256").update("authorized snapshot").digest("hex")
  );
  ports.extractLegacyText = async () => {
    policy.blackListRules = [{ path: target, type: "block" }];
    return extracted;
  };
  await expect(invoke("read_file", { path: target })).rejects.toThrow();
  expect(await fs.readFile(target, "utf8")).toBe("new external version");
});

it("checks every version again before a planned patch, then reports a mid-write failure separately", async () => {
  const service = createFileOperatorTool(root, ports);
  const createPlan = () =>
    createNativeToolPlan("openai-responses", [
      {
        toolId: service.id,
        toolName: service.name,
        methods: service.methods.map((m) => m.metadata),
      },
    ]);
  const plan = createPlan();
  const targets = ["a.txt", "b.txt", "c.txt"].map(file);
  const files = targets.map((path) => ({
    path,
    action: "update",
    edits: [{ search: "before", replace: "after" }],
  }));
  const contents = () =>
    Promise.all(targets.map((t) => fs.readFile(t, "utf8")));
  for (const target of targets) await fs.writeFile(target, "before\r\n");
  const run = async (args: ToolArguments, current = plan) => {
    const [request] = await current.parseCalls([
      {
        type: "function",
        id: crypto.randomUUID(),
        function: { name: "apply_patch", arguments: JSON.stringify(args) },
      },
    ]);
    return runNativeBatch(
      request,
      current,
      async (child) => {
        const input = child.nativeArgs!;
        const structuredResult = await invoke(child.methodName, input);
        return {
          requestId: child.requestId,
          toolName: child.toolName,
          result: stringifyToolResult(structuredResult),
          structuredResult,
          status: "success",
          durationMs: 0,
        };
      },
      new AbortController().signal,
      {}
    );
  };
  try {
    const preview = await run({ preflight: true, files });
    const { planId, files: checked } = JSON.parse(preview.result);
    expect(checked[1]).toMatchObject({
      status: "checked",
      preview: [{ matchRange: [1, 1], replace: "after" }],
    });
    expect(await contents()).toEqual(Array(3).fill("before\r\n"));
    expect((await run({ planId }, createPlan())).status).toBe("error");
    await fs.writeFile(targets[1], "before changed");
    const conflict = await run({ planId });
    expect(JSON.parse(conflict.result)).toMatchObject([
      { status: "checked" },
      { status: "error" },
      { status: "skipped" },
    ]);
    expect(await contents()).toEqual([
      "before\r\n",
      "before changed",
      "before\r\n",
    ]);
    const next = JSON.parse((await run({ preflight: true, files })).result);
    const rename = fs.rename.bind(fs);
    vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      if (to === targets[1])
        throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
      return rename(from, to);
    });
    const failed = await run({ planId: next.planId });
    expect(JSON.parse(failed.result)).toMatchObject([
      { status: "applied" },
      { status: "error" },
      { status: "skipped" },
    ]);
    expect(await contents()).toEqual([
      "after\r\n",
      "before changed",
      "before\r\n",
    ]);
    expect((await run({ planId: next.planId })).status).toBe("error");
  } finally {
    await service.dispose?.();
  }
});
it("reports committed, failed and skipped files when a patch encounters an existing add target", async () => {
  const service = createFileOperatorTool(root, ports);
  const plan = createNativeToolPlan("openai-responses", [
    {
      toolId: service.id,
      toolName: service.name,
      methods: service.methods.map((m) => m.metadata),
    },
  ]);
  await fs.writeFile(file("one.txt"), "green and blue");
  await fs.writeFile(file("two.txt"), "keep");
  const [request] = await plan.parseCalls([
    {
      type: "function",
      id: "batch",
      function: {
        name: "apply_patch",
        arguments: JSON.stringify({
          files: [
            {
              action: "update",
              path: file("one.txt"),
              edits: [
                { search: "green", replace: "blue" },
                { search: "blue", replace: "red" },
              ],
            },
            { action: "add", path: file("two.txt"), content: "conflict" },
            {
              action: "move",
              path: file("one.txt"),
              targetPath: file("later.txt"),
            },
          ],
        }),
      },
    },
  ]);
  const response = await runNativeBatch(
    request,
    plan,
    async (child) => {
      const structuredResult = await invoke(
        child.methodName,
        child.nativeArgs!
      );
      return {
        requestId: child.requestId,
        toolName: child.toolName,
        result: stringifyToolResult(structuredResult),
        structuredResult,
        status: "success",
        durationMs: 0,
      };
    },
    new AbortController().signal,
    {}
  );
  expect(response.status).toBe("error");
  expect(JSON.parse(response.result)).toMatchObject([
    { status: "applied", path: file("one.txt") },
    { status: "error", path: file("two.txt") },
    { status: "skipped", targetPath: file("later.txt") },
  ]);
  expect(await fs.readFile(file("one.txt"), "utf8")).toBe("blue and red");
  expect(await fs.readFile(file("two.txt"), "utf8")).toBe("keep");
  expect((await fs.readdir(allowed)).sort()).toEqual(["one.txt", "two.txt"]);
  await service.dispose?.();
});
