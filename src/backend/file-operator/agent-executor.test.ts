// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ContextFilePolicy } from "../../background-runtime/host/context-file-policy";
import { DEFAULT_TOOL_CALL_CONFIG } from "../../shared/agents/types";
import {
  createToolRequestExecutor,
  type ExecutorOptions,
} from "../tool-calling/request-executor";
import { createToolFixture } from "../tools/__tests__/fixture";
import { createFileOperatorTool } from "./runtime";

let root: string;
let temp: string;
let shutdown: (() => Promise<void>) | undefined;
const file = (name: string) => path.join(root, name);

beforeEach(async () => {
  temp = await fs.realpath(os.tmpdir());
  root = await fs.mkdtemp(path.join(temp, "aio-agent-files-"));
});
afterEach(async () => {
  try {
    await shutdown?.();
  } finally {
    shutdown = undefined;
    if (
      path.dirname(root) === temp &&
      path.basename(root).startsWith("aio-agent-files-")
    )
      await fs.rm(root, { recursive: true, force: true });
  }
});

function setup(
  policy: Partial<ContextFilePolicy> = {},
  mode: "manual" | "auto" | "skip" = "auto"
) {
  const tool = createFileOperatorTool(file("app"), {
    loadPolicy: async () => ({
      sandboxMode: "whitelist",
      allowedDirectories: [root],
      blackListRules: [],
      maxFileSize: 1024 * 1024,
      ...policy,
    }),
  });
  const fixture = createToolFixture(tool);
  shutdown = async () => {
    await fixture.ready;
    await fixture.runtime.shutdown();
  };
  const config = {
    ...DEFAULT_TOOL_CALL_CONFIG,
    enabled: true,
    mode: mode === "skip" ? ("auto" as const) : mode,
    approveAll: mode === "skip",
    toolToggles: { [tool.id]: true },
    autoApproveTools: { [tool.id]: true },
  };
  const agent = fixture.saveAgent({ toolCallConfig: config });
  const execute = createToolRequestExecutor(fixture.client);
  return async function call(
    methodName: string,
    args: Record<string, string>,
    onBeforeExecute?: ExecutorOptions["onBeforeExecute"]
  ) {
    const [reply] = await execute(
      [
        {
          requestId: crypto.randomUUID(),
          toolId: tool.id,
          toolName: tool.name,
          methodName,
          rawBlock: "",
          args,
        },
      ],
      { agent: { id: agent.id }, config, onBeforeExecute }
    );
    return reply;
  };
}

it("returns literal text from a whitelisted file to the saved Agent", async () => {
  const target = file("note.txt");
  const text = '  # saved text\r\npath="C:\\sample"\r\n';
  await fs.writeFile(target, text);
  const call = setup();
  const reply = await call("read_file", { path: target });
  expect(reply.status).toBe("success");
  expect(reply.result.endsWith("\n\n" + text)).toBe(true);
});

it("creates the advertised workspace and finds its saved content through the Agent executor", async () => {
  const workspace = file("app/workspace");
  const target = path.join(workspace, "notes.txt");
  const call = setup();
  const directory = await call("get_working_directory", {});
  expect(directory.status).toBe("success");
  expect(directory.result).toContain(workspace);
  expect((await fs.stat(workspace)).isDirectory()).toBe(true);

  const write = await call("write", {
    mode: "write",
    path: target,
    content: "heading\nfixture needle\n",
  });
  expect(write.status).toBe("success");
  expect(await fs.readFile(target, "utf8")).toBe("heading\nfixture needle\n");
  const search = await call("search_content", {
    directoryPath: workspace,
    query: "needle",
  });
  expect(search.status).toBe("success");
  expect(search.result).toContain("notes.txt");
  expect(search.result).toContain("fixture needle");
});

it.each([
  {
    extension: "png",
    type: "image",
    mimeType: "image/png",
    attachByDefault: true,
  },
  {
    extension: "mp3",
    type: "audio",
    mimeType: "audio/mpeg",
    attachByDefault: false,
  },
  {
    extension: "mp4",
    type: "video",
    mimeType: "video/mp4",
    attachByDefault: false,
  },
])(
  "returns $type info with the correct attachment default and explicit override",
  async ({ extension, type, mimeType, attachByDefault }) => {
    const target = file(`media.${extension}`);
    await fs.writeFile(target, Buffer.from([1, 2, 3, 4]));
    const call = setup();
    const reference = [
      expect.objectContaining({ path: target, type, mimeType, size: 4 }),
    ];

    const defaultReply = await call("read_file", { path: target });
    expect(defaultReply.status).toBe("success");
    expect(defaultReply.result).toContain(mimeType);
    expect(defaultReply.result).toContain("4 B");
    expect(defaultReply.localMedia).toEqual(
      attachByDefault ? reference : undefined
    );

    const override = await call("read_file", {
      path: target,
      includeMedia: String(!attachByDefault),
    });
    expect(override.status).toBe("success");
    expect(override.localMedia).toEqual(
      attachByDefault ? undefined : reference
    );
  }
);

it.each(["白名单", "死区"] as const)(
  "rejects a saved Agent read blocked by the %s file policy",
  async (rule) => {
    const target = file("blocked.txt");
    await fs.writeFile(target, "protected fixture contents");
    const call = setup(
      rule === "白名单"
        ? { allowedDirectories: [file("allowed")] }
        : {
            sandboxMode: "blacklist",
            blackListRules: [{ path: target, type: "block" }],
          }
    );
    const approve = vi.fn(async () => true);
    const reply = await call("read_file", { path: target }, approve);
    expect(reply).toMatchObject({
      status: "error",
      result: expect.stringContaining(rule),
    });
    expect(reply.result).not.toContain("protected fixture contents");
    expect(approve).not.toHaveBeenCalled();
  }
);

it.each(["manual", "auto", "skip"] as const)(
  "rejects blocked paths before either approval in %s mode",
  async (mode) => {
    const target = file("blocked.txt");
    await fs.writeFile(target, "protected");
    const call = setup(
      {
        sandboxMode: "blacklist",
        blackListRules: [{ path: target, type: "block" }],
      },
      mode
    );
    const approve = vi.fn(async () => true);
    const reply = await call(
      "write",
      { path: target, mode: "append", content: "changed" },
      approve
    );
    expect(reply.status).toBe("error");
    expect(reply.result).toContain("死区");
    expect(approve).not.toHaveBeenCalled();
    expect(await fs.readFile(target, "utf8")).toBe("protected");
  }
);

it("does not read an approval-zone file if the user denies permission", async () => {
  const target = file("requires-approval.txt");
  await fs.writeFile(target, "protected fixture contents");
  const call = setup({
    sandboxMode: "blacklist",
    blackListRules: [{ path: target, type: "approve" }],
  });
  const deny = vi.fn(async () => false);
  const reply = await call("read_file", { path: target }, deny);
  expect(deny).toHaveBeenCalledOnce();
  expect(deny).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ forceApproval: true })
  );
  expect(reply).toMatchObject({
    status: "denied",
    metadata: { failureType: "APPROVAL_DENIED" },
  });
  expect(reply.result).not.toContain("protected fixture contents");
});

it("does not publish a directory copy if permission to copy a nested file is denied", async () => {
  const sourcePath = file("source");
  const targetPath = file("destination");
  const nested = path.join(sourcePath, "requires-approval.txt");
  await fs.mkdir(sourcePath);
  await fs.writeFile(nested, "keep source");
  const call = setup({ blackListRules: [{ path: nested, type: "approve" }] });
  const deny = vi.fn(async () => false);
  const reply = await call(
    "transfer",
    { mode: "copy", sourcePath, targetPath },
    deny
  );
  expect(deny).toHaveBeenCalledOnce();
  expect(deny).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ forceApproval: true })
  );
  expect(reply).toMatchObject({
    status: "denied",
    metadata: { failureType: "APPROVAL_DENIED" },
  });
  await expect(fs.stat(targetPath)).rejects.toMatchObject({ code: "ENOENT" });
  expect(await fs.readFile(nested, "utf8")).toBe("keep source");
});
