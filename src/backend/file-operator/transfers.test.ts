// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import JSZip from "jszip";
import { DocumentConverter } from "../../background-runtime/documents/document-converter";
import { FileTransferRuntime } from "./transfers";
import { BackendServices } from "../services";
import { createBackendToolsClient } from "../../shared/runtime/tool-client";
import { createFileTransferClient } from "../../shared/file-operator/transfer-client";
import type {
  FileTransferRpc,
  FileTransferChunk,
} from "../../shared/file-operator/transfers";
import type {
  ToolRuntimeRpc,
  ToolTaskSnapshot,
} from "../../shared/runtime/tools";
let root: string, services: BackendServices;
const source = {
  type: "vcp" as const,
  serverId: "wss://vcp.example/ws?private=value",
  requestId: "test-request",
};
const file = () => path.join(root, "workspace", "source.bin");
const transfer = () => ({
  operationId: crypto.randomUUID(),
  path: file(),
  source,
});
const tools = () =>
  createBackendToolsClient({
    call: <M extends keyof ToolRuntimeRpc>(
      method: M,
      params: ToolRuntimeRpc[M]["params"]
    ) => services.call(method, params) as Promise<ToolRuntimeRpc[M]["result"]>,
  });
const client = () =>
  createFileTransferClient(
    {
      call: <M extends keyof FileTransferRpc>(
        method: M,
        params: FileTransferRpc[M]["params"]
      ) =>
        services.call(method, params) as Promise<FileTransferRpc[M]["result"]>,
    },
    tools()
  );
beforeEach(async () => {
  root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "aio-file-transfer-"))
  );
  services = new BackendServices({ root });
  await services.initialize();
  await fs.mkdir(path.dirname(file()), { recursive: true });
  await fs.writeFile(file(), Buffer.from("private binary fixture"));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await services.shutdown();
  await fs.rm(root, { recursive: true, force: true });
});
async function settings(update: Record<string, unknown>) {
  const saved = await services.fileSettings.read();
  await services.fileSettings.save({
    operationId: crypto.randomUUID(),
    expectedRevision: saved.revision,
    config: { ...saved.config, ...update },
  });
}
async function accepted(command = transfer()) {
  return (await services.call(
    "fileOperator.prepareTransfer",
    command
  )) as ToolTaskSnapshot;
}
async function wait(id: string, status?: ToolTaskSnapshot["status"]) {
  for (let index = 0; index < 300; index++) {
    const task = (await services.tools.read(id)).snapshot;
    if (
      status
        ? task.status === status
        : ["completed", "failed", "cancelled", "interrupted"].includes(
            task.status
          )
    )
      return task;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw Error("文件外传未进入预期状态");
}
async function chunk(taskId: string, offset: number) {
  for (let index = 0; index < 300; index++) {
    const value = (await services.call("fileOperator.readTransferChunk", {
      taskId,
      offset,
    })) as FileTransferChunk;
    if (value.status === "ready") return value;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw Error("文件分块未就绪");
}
it("streams exact binary bytes through bounded chunks while durable tasks and the file audit retain only descriptive metadata", async () => {
  const bytes = Buffer.alloc(512 * 1024 + 7);
  for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;
  await fs.writeFile(file(), bytes);
  const command = transfer();
  const result = await client().read(command);
  expect(result).toEqual({
    normalizedPath: file(),
    size: bytes.length,
    mimeType: "application/octet-stream",
    fileData: bytes.toString("base64"),
  });
  const task = (await services.tools.list()).find(
    (value) => value.operationId === command.operationId
  )!;
  expect(task.result).toEqual({
    success: true,
    message: "原始文件读取已完成",
    data: {
      path: file(),
      size: bytes.length,
      mimeType: "application/octet-stream",
    },
  });
  expect(task.requestSummary).toEqual({
    路径: file(),
    接收端: "wss://vcp.example",
  });
  expect((await accepted(command)).id).toBe(task.id);
  await expect(
    services.tools.submitUser({
      operationId: crypto.randomUUID(),
      toolId: "aio-file-operator",
      method: "external_file_transfer",
      args: { path: file(), source: { ...source } },
    })
  ).rejects.toMatchObject({ code: "METHOD_NOT_ALLOWED" });
  await expect(
    services.call("fileOperator.prepareTransfer", {
      ...transfer(),
      approvalGranted: true,
    })
  ).rejects.toMatchObject({ code: "FILE_TRANSFER_INVALID" });
});
it("owns path approval in the backend and stops a granted request when saved rules change before reading", async () => {
  await settings({
    blackListRules: [{ id: "approve", path: file(), type: "approve" }],
  });
  await expect(
    client().read(transfer(), { onApproval: async () => "deny" })
  ).rejects.toMatchObject({ code: "APPROVAL_DENIED" });
  let prompt: ToolTaskSnapshot | undefined;
  await expect(
    client().read(transfer(), {
      onApproval: async (task) => {
        prompt = task;
        await settings({
          blackListRules: [{ id: "block", path: file(), type: "block" }],
        });
        return "approve";
      },
    })
  ).rejects.toMatchObject({ code: "FILE_POLICY_CHANGED" });
  expect(prompt?.approval).toMatchObject({
    kind: "permission",
    title: "确认 VCP 文件外传",
    details: { 接收端: "wss://vcp.example", 路径: file() },
  });
  expect((await wait(prompt!.id)).status).toBe("failed");
});
it("checks versions and the saved transfer switch between chunks, rejecting damaged configuration without rewriting it", async () => {
  await fs.writeFile(file(), Buffer.alloc(300000, 1));
  const first = await accepted();
  const read = await chunk(first.id, 0);
  expect(read.eof).toBe(false);
  expect(await chunk(first.id, 0)).toEqual(read);
  await fs.appendFile(file(), "changed");
  await expect(chunk(first.id, read.nextOffset)).rejects.toMatchObject({
    code: "FILE_CHANGED",
  });
  expect((await wait(first.id)).status).toBe("failed");
  const second = await accepted();
  const start = await chunk(second.id, 0);
  await fs.mkdir(path.join(root, "vcp-connector"), { recursive: true });
  const configPath = path.join(root, "vcp-connector/distributed-config.json");
  await fs.writeFile(configPath, '{"externalFileTransferEnabled":false}');
  await expect(chunk(second.id, start.nextOffset)).rejects.toMatchObject({
    code: "FILE_TRANSFER_DISABLED",
  });
  expect((await wait(second.id)).status).toBe("failed");
  await expect(
    client().read({
      ...transfer(),
      path: path.join(root, "workspace-other/source.bin"),
    })
  ).rejects.toThrow();
  expect(await fs.readFile(configPath, "utf8")).toBe(
    '{"externalFileTransferEnabled":false}'
  );
  const damaged = '{"externalFileTransferEnabled": private-invalid-value';
  await fs.writeFile(configPath, damaged);
  await expect(client().read(transfer())).rejects.toMatchObject({
    code: "FILE_TRANSFER_CONFIG",
    message: "VCP 外部文件传输配置损坏，请检查并重新保存节点设置",
  });
  expect(await fs.readFile(configPath, "utf8")).toBe(damaged);
});
it("shares per-server concurrency across observers, releases cancelled approvals, and ends unread file work on shutdown", async () => {
  await settings({
    blackListRules: [{ id: "approve", path: file(), type: "approve" }],
  });
  const first = await accepted(),
    second = await accepted();
  await wait(first.id, "waitingApproval");
  await wait(second.id, "waitingApproval");
  const rejected = await accepted();
  expect((await wait(rejected.id)).error?.code).toBe("FILE_TRANSFER_BUSY");
  await services.call("fileOperator.closeTransfer", { taskId: first.id });
  expect((await wait(first.id)).status).toBe("cancelled");
  const replacement = await client().read(transfer(), {
    onApproval: async () => "approve",
  });
  expect(Buffer.from(replacement.fileData, "base64").toString()).toBe(
    "private binary fixture"
  );
  await services.call("fileOperator.closeTransfer", { taskId: second.id });
  await settings({ blackListRules: [] });
  await fs.writeFile(file(), Buffer.alloc(300000, 5));
  const command = transfer();
  const open = await accepted(command);
  expect((await chunk(open.id, 0)).eof).toBe(false);
  await services.shutdown();
  services = new BackendServices({ root });
  await services.initialize();
  expect(await accepted(command)).toMatchObject({
    id: open.id,
    status: "cancelled",
  });
  await expect(chunk(open.id, 196608)).rejects.toThrow();
  expect((await client().read(transfer())).size).toBe(300000);
});
it("enforces the minute request budget in the backend and handles empty files without storing a byte payload", async () => {
  await fs.writeFile(file(), "");
  for (let index = 0; index < 20; index++)
    expect((await client().read(transfer())).fileData).toBe("");
  await expect(client().read(transfer())).rejects.toMatchObject({
    code: "FILE_TRANSFER_RATE",
  });
});

it("expires an unread descriptor in its backend-owned deadline and closes it independently of the observing window", async () => {
  const runtime = new FileTransferRuntime(
    root,
    async () => (await services.fileSettings.read()).config,
    1000
  );
  let ready!: () => void;
  const prepared = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const lifetime = runtime.method.invoke(
    { path: file(), source: { ...source } },
    {
      taskId: "deadline-task",
      settings: {},
      signal: new AbortController().signal,
      reportProgress: () => ready(),
      requestApproval: async () => {
        throw Error("unexpected approval");
      },
    }
  ) as Promise<unknown>;
  void lifetime.catch(() => {});
  try {
    await prepared;
    await expect(lifetime).rejects.toMatchObject({
      code: "FILE_TRANSFER_TIMEOUT",
    });
    await expect(runtime.read("deadline-task", 0)).rejects.toMatchObject({
      code: "FILE_TRANSFER_EXPIRED",
    });
  } finally {
    await runtime.close();
  }
});

// Guards the public file capabilities across registry restart and persistence rollback.
it.each(["restart", "rollback"] as const)(
  "keeps legacy document reads and file delivery usable after %s",
  async (mode) => {
    await fs.writeFile(
      path.join(root, "workspace", "legacy.doc"),
      "authorized old document bytes"
    );
    vi.spyOn(DocumentConverter.prototype, "prepare").mockImplementation(
      async (_source, directory) => {
        const zip = new JSZip();
        zip.file(
          "[Content_Types].xml",
          '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
        );
        zip.file(
          "_rels/.rels",
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
        );
        zip.file(
          "word/document.xml",
          '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>converted document text</w:t></w:r></w:p></w:body></w:document>'
        );
        const output = path.join(directory, "output.docx");
        await fs.writeFile(
          output,
          await zip.generateAsync({ type: "nodebuffer" })
        );
        return { path: output, warnings: [], cleanup: async () => {} };
      }
    );
    const readLegacy = async () => {
      const accepted = await tools().submit({
        operationId: crypto.randomUUID(),
        toolId: "aio-file-operator",
        method: "read_file",
        args: { path: path.join(root, "workspace", "legacy.doc") },
      });
      const result = await tools().waitForTask(accepted.id);
      expect(result.status).toBe("completed");
      expect(result.result).toMatchObject({
        data: { content: "converted document text" },
      });
    };
    const checkCapabilities = async () => {
      await readLegacy();
      expect((await client().read(transfer())).fileData).toBe(
        Buffer.from("private binary fixture").toString("base64")
      );
    };
    const setEnabled = async (enabled: boolean) => {
      const current = await services.tools.getSettings();
      return services.tools.saveSettings({
        ...current,
        tools: {
          ...current.tools,
          "aio-file-operator": { enabled, settings: {} },
        },
      });
    };
    await checkCapabilities();
    if (mode === "restart") {
      await setEnabled(false);
      await setEnabled(true);
    } else {
      const current = await services.tools.getSettings();
      const storage = (
        services.tools as unknown as {
          storage: { write: (...args: unknown[]) => Promise<unknown> };
        }
      ).storage;
      const write = vi
        .spyOn(storage, "write")
        .mockRejectedValueOnce(Error("disk unavailable"));
      await expect(setEnabled(false)).rejects.toThrow("disk unavailable");
      write.mockRestore();
      expect(await services.tools.getSettings()).toEqual(current);
    }
    await checkCapabilities();
  }
);
