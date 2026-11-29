import { presentFileOperationResult } from "@/shared/file-operator/agent-result";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { VcpNodeProtocol as Protocol } from "@/shared/vcp/node-protocol";
const readTransfer = vi.fn(),
  executeTool = vi.fn(),
  approve = vi.fn();
class VcpNodeProtocol extends Protocol {
  constructor(send: (data: any) => void, server = "wss://fixture.invalid/ws") {
    super(send, server, {
      logger: { info() {}, debug() {}, warn() {}, error() {} },
      execute: executeTool,
      readFile: readTransfer,
      approve,
    });
  }
}
describe("VcpNodeProtocol internal_request_file", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    readTransfer.mockReset();
  });
  it("rejects remote/UNC/non-file locations before requesting a transfer", async () => {
    for (const fileUrl of [
      "https://example.com/file.txt",
      "file://server/share/file.txt",
      "C:/Users/test/file.txt",
    ]) {
      const send = vi.fn();
      await new VcpNodeProtocol(send).handleExecuteTool({
        requestId: crypto.randomUUID(),
        toolName: "internal_request_file",
        toolArgs: { fileUrl },
      });
      expect(send.mock.calls[0][0].data.status).toBe("error");
    }
    expect(readTransfer).not.toHaveBeenCalled();
  });
  it("通过安全文件服务读取并返回大小", async () => {
    readTransfer.mockResolvedValue({
      normalizedPath: "C:/Users/test/file.txt",
      size: 2,
      mimeType: "text/plain",
      fileData: "b2s=",
    });
    const sendJson = vi.fn();
    const protocol = new VcpNodeProtocol(sendJson, "wss://vcp.example/ws");

    await protocol.handleExecuteTool({
      requestId: "req-1",
      toolName: "internal_request_file",
      toolArgs: { fileUrl: "file:///C:/Users/test/file.txt" },
    });

    expect(readTransfer).toHaveBeenCalledWith(
      {
        operationId: expect.any(String),
        path: "C:/Users/test/file.txt",
        source: {
          type: "vcp",
          serverId: "wss://vcp.example/ws",
          requestId: "req-1",
        },
      },
      expect.objectContaining({
        signal: expect.any(AbortSignal),
      })
    );
    expect(sendJson).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "tool_result",
        data: expect.objectContaining({
          status: "success",
          result: expect.objectContaining({ size: 2, fileData: "b2s=" }),
        }),
      })
    );
  });

  it("propagates backend transfer refusal", async () => {
    readTransfer.mockRejectedValueOnce(
      Error("当前节点已关闭 VCP 外部文件传输能力")
    );
    const send = vi.fn();
    await new VcpNodeProtocol(send).handleExecuteTool({
      requestId: "closed",
      toolName: "internal_request_file",
      toolArgs: { fileUrl: "file:///C:/sample.txt" },
    });
    expect(send.mock.calls[0][0].data).toMatchObject({
      status: "error",
      error: expect.stringContaining("关闭"),
    });
  });
});

describe("VcpNodeProtocol backend tool execution", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    executeTool.mockReset().mockResolvedValue({ success: true });
  });
  async function run(
    toolArgs: any,
    requestId = "request",
    toolName = "aio_file_operator"
  ) {
    const send = vi.fn();
    const protocol = new VcpNodeProtocol(send, "wss://fixture.invalid/ws");
    await protocol.handleExecuteTool({ requestId, toolName, toolArgs });
    return send.mock.calls[0][0].data;
  }
  it("forwards textual arguments and aliases to the backend with separate ordered batch request identities", async () => {
    executeTool.mockResolvedValueOnce("first").mockResolvedValueOnce("second");
    const wire = await run(
      {
        command1: "ReadFile",
        path1: "G:/one",
        startLine1: "2",
        command2: "append_file",
        path2: "G:/two",
        content2: "body",
      },
      "batch"
    );
    expect(executeTool).toHaveBeenNthCalledWith(
      1,
      {
        toolId: "aio_file_operator",
        method: "ReadFile",
        args: { path: "G:/one", startLine: "2" },
        source: { serverId: "wss://fixture.invalid/ws", requestId: "batch_1" },
      },
      expect.objectContaining({
        signal: expect.any(AbortSignal),
      })
    );
    expect(executeTool.mock.calls[1][0]).toEqual({
      toolId: "aio_file_operator",
      method: "append_file",
      args: { path: "G:/two", content: "body" },
      source: { serverId: "wss://fixture.invalid/ws", requestId: "batch_2" },
    });
    expect(wire.result.content).toEqual([
      { type: "text", text: "first" },
      { type: "text", text: "second" },
    ]);
  });
  it("preserves authored file content and ordered directory results in the VCP content field", async () => {
    const body = '  # body\r\npath="G:\\work"\r\n';
    const directory = presentFileOperationResult({
      success: true,
      message: "directory",
      data: {
        entries: [
          {
            name: "notes.md",
            path: "G:/notes.md",
            size: 2048,
            isDirectory: false,
            modified: null,
            created: null,
          },
        ],
      },
    });
    const file = presentFileOperationResult({
      success: true,
      message: "read",
      data: { content: body, size: 32 },
    });
    executeTool.mockResolvedValueOnce(directory).mockResolvedValueOnce(file);
    const wire = await run({
      command1: "list_directory",
      path1: "G:/",
      command2: "read_file",
      path2: "G:/notes.md",
    });
    expect(wire.result.content).toEqual([
      ...directory.content!,
      ...file.content!,
    ]);
    expect(wire.result.content[1].text.endsWith(body)).toBe(true);
    executeTool.mockResolvedValueOnce(file);
    const single = await run({ command: "read_file", path: "G:/notes.md" });
    expect(single.result.data?.content || single.result.content).toEqual(
      file.content
    );
  });
  it("unwraps result envelopes and carries business failure into batch status", async () => {
    executeTool
      .mockResolvedValueOnce({
        result: "line one\nline two",
        executionMetadata: { auditId: "local" },
      })
      .mockResolvedValueOnce(
        presentFileOperationResult({ success: false, message: "file missing" })
      );
    const wire = await run({
      command1: "read_file",
      path1: "G:/one",
      command2: "read_file",
      path2: "G:/two",
    });
    expect(wire.result).toEqual({
      success: false,
      content: [
        { type: "text", text: "line one\nline two" },
        { type: "text", text: "操作失败：file missing" },
      ],
    });
  });
  function media(type = "image", mimeType = "image/png") {
    const ref = {
      id: "media",
      name: "sample",
      path: "G:/sample",
      type,
      mimeType,
      size: 2,
      approvalGranted: true,
    };
    readTransfer.mockResolvedValue({
      normalizedPath: ref.path,
      size: 2,
      mimeType,
      fileData: "b2s=",
    });
    return ref;
  }
  it.each([
    ["image", "image/png"],
    ["audio", "audio/wav"],
    ["video", "video/mp4"],
  ])(
    "transports backend %s references through the independent file-transfer task",
    async (type, mimeType) => {
      const ref = media(type, mimeType);
      const value = presentFileOperationResult({
        success: true,
        message: "media ready",
        data: { mimeType, size: 2 },
        localMedia: [ref as any],
      });
      executeTool.mockResolvedValueOnce(value);
      const wire = await run({ command: "read_file", path: ref.path });
      expect(wire.result.content).toEqual([
        ...value.content!,
        {
          type: "image_url",
          image_url: { url: `data:${mimeType};base64,b2s=` },
        },
      ]);
      expect(readTransfer).toHaveBeenCalledOnce();
      expect(wire.result.localMedia).toBeUndefined();
    }
  );
  it("returns generated image receipts without reading or uploading the image", async () => {
    const ref = { ...media(), agentImageResult: "receipt" };
    executeTool.mockResolvedValueOnce({
      success: true,
      count: 1,
      assetIds: [ref.id],
      localMedia: [ref],
    });
    const wire = await run({ command: "read_file", path: ref.path });
    expect(readTransfer).not.toHaveBeenCalled();
    expect(wire.result.content).toEqual([
      {
        type: "text",
        text: JSON.stringify({ success: true, count: 1, assetIds: [ref.id] }),
      },
    ]);
  });
  it("returns the generated asset receipt when its video exceeds the inline limit", async () => {
    const ref = {
      ...media("video", "video/mp4"),
      assetPath: "generated.mp4",
      size: 10 * 1024 * 1024,
    };
    const receipt = { success: true, task_id: "task", assetIds: [ref.id] };
    executeTool.mockResolvedValueOnce({ ...receipt, localMedia: [ref] });
    const wire = await run({ command: "generate_video", prompt: "A turning cube" });
    expect(readTransfer).not.toHaveBeenCalled();
    expect(wire).toMatchObject({
      status: "success",
      result: {
        ...receipt,
        content: [
          { type: "text", text: JSON.stringify(receipt) },
          { type: "text", text: expect.stringContaining("超出本轮内联媒体大小限制") },
        ],
      },
    });
  });
  it("combines text and enveloped media batches in order", async () => {
    const ref = media();
    executeTool.mockResolvedValueOnce("body").mockResolvedValueOnce({
      result: { success: true, message: "image" },
      executionMetadata: {},
      localMedia: [ref],
    });
    const wire = await run({
      command1: "read_file",
      path1: "G:/note",
      command2: "read_file",
      path2: ref.path,
    });
    expect(wire.result.content.map((x: any) => x.type)).toEqual([
      "text",
      "text",
      "image_url",
    ]);
    expect(wire.result.content[0].text).toBe("body");
  });
  it("keeps local media references subject to backend external-transfer permission", async () => {
    const ref = media();
    executeTool.mockResolvedValueOnce({ success: true, localMedia: [ref] });
    readTransfer.mockRejectedValueOnce(Error("用户拒绝外传"));
    expect(await run({ command: "read_file", path: ref.path })).toMatchObject({
      status: "error",
      error: expect.stringContaining("拒绝"),
    });
  });
  it("returns saved-policy and file-transfer failures without a metadata-only success", async () => {
    executeTool.mockRejectedValueOnce(Error("工具未暴露"));
    expect(await run({ command: "read_file", path: "G:/note" })).toMatchObject({
      status: "error",
      error: "工具未暴露",
    });
    const ref = media();
    executeTool.mockResolvedValueOnce({ localMedia: [ref] });
    readTransfer.mockRejectedValueOnce(
      Error("当前节点已关闭 VCP 外部文件传输能力")
    );
    expect(await run({ command: "read_file", path: ref.path })).toMatchObject({
      status: "error",
      error: expect.stringContaining("关闭"),
    });
    executeTool.mockResolvedValueOnce({ localMedia: [ref] });
    readTransfer.mockRejectedValueOnce(Error("文件已删除"));
    expect(await run({ command: "read_file", path: ref.path })).toMatchObject({
      status: "error",
      error: "文件已删除",
    });
  });
  it("propagates remote cancellation to the backend observer and stops result delivery", async () => {
    let ready!: () => void;
    const started = new Promise<void>((resolve) => (ready = resolve));
    executeTool.mockImplementationOnce(
      (_command, observer) =>
        new Promise((_resolve, reject) => {
          ready();
          observer.signal.addEventListener(
            "abort",
            () => reject(Error("已取消")),
            { once: true }
          );
        })
    );
    const send = vi.fn(),
      protocol = new VcpNodeProtocol(send);
    const work = protocol.handleExecuteTool({
      requestId: "cancel",
      toolName: "aio-file-operator",
      toolArgs: { command: "read_file", path: "G:/note" },
    });
    await started;
    expect(protocol.handleCancelTool("cancel")).toBe(true);
    await work;
    expect(send.mock.calls[0][0].data).toMatchObject({
      status: "error",
      error: "已取消",
    });
  });
});
