import { presentFileOperationResult } from "@/tools/aio-file-operator/utils/agentResult";
import { beforeEach, describe, expect, it, vi } from "vitest";
const {
  readTransfer,
  executeTool,
  requestApproval,
  cancelExternalRequests,
  distributedConfig,
} = vi.hoisted(() => ({
  readTransfer: vi.fn(),
  executeTool: vi.fn(),
  requestApproval: vi.fn(),
  cancelExternalRequests: vi.fn(),
  distributedConfig: { externalFileTransferEnabled: true },
}));
vi.mock("@/utils/logger", () => ({
  createModuleLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ error: vi.fn() }),
}));
vi.mock("../services/VcpBridgeFactory", () => ({
  vcpBridgeFactory: {
    handleManifestsResponse: vi.fn(),
    handleToolResult: vi.fn(),
    handleToolStatus: vi.fn(),
  },
}));
vi.mock("@/services/file-operator-transfer-client", () => ({
  fileTransferClient: { read: readTransfer },
}));
vi.mock("@/services/vcp-tool-client", () => ({
  vcpToolClient: { execute: executeTool },
}));
vi.mock("../stores/vcpDistributedStore", () => ({
  useVcpDistributedStore: () => ({ savedConfig: distributedConfig }),
}));
vi.mock("@/tools/llm-chat/stores/toolCallingStore", () => ({
  useToolCallingStore: () => ({ requestApproval, cancelExternalRequests }),
}));
import { VcpNodeProtocol } from "../services/vcpNodeProtocol";
describe("VcpNodeProtocol internal_request_file", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    distributedConfig.externalFileTransferEnabled = true;
  });

  it("只接受本机 file URL", () => {
    const protocol = new VcpNodeProtocol(vi.fn(), "wss://vcp.example/ws");
    const parse = (protocol as any).parseLocalFileUrl.bind(protocol);

    expect(() => parse("https://example.com/file.txt")).toThrow("file://");
    expect(() => parse("file://server/share/file.txt")).toThrow("UNC");
    expect(() => parse("C:/Users/test/file.txt")).toThrow("file://");
    expect(parse("file:///C:/Users/test/file.txt")).toBe(
      "C:/Users/test/file.txt"
    );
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
        onApproval: expect.any(Function),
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

  it("VCP 断线时清理所有外部审批请求", () => {
    const protocol = new VcpNodeProtocol(vi.fn());

    protocol.abortAllInFlight();

    expect(cancelExternalRequests).toHaveBeenCalledWith("VCP 连接已断开");
  });

  it("关闭能力后默认拒绝", async () => {
    distributedConfig.externalFileTransferEnabled = false;
    const sendJson = vi.fn();
    const protocol = new VcpNodeProtocol(sendJson);

    await protocol.handleExecuteTool({
      requestId: "req-disabled",
      toolName: "internal_request_file",
      toolArgs: { fileUrl: "file:///C:/Users/test/file.txt" },
    });

    expect(readTransfer).not.toHaveBeenCalled();
    expect(sendJson).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "error",
          error: expect.stringContaining("关闭"),
        }),
      })
    );
  });
});

describe("VcpNodeProtocol backend tool execution", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    executeTool.mockReset().mockResolvedValue({ success: true });
    distributedConfig.externalFileTransferEnabled = true;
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
        onApproval: expect.any(Function),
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
  it.each(["approve", "deny"] as const)(
    "presents the backend approval identity and forwards its %s decision",
    async (decision) => {
      requestApproval.mockResolvedValueOnce(
        decision === "approve" ? "approved" : "rejected"
      );
      let selected;
      executeTool.mockImplementationOnce(async (_command, observer) => {
        selected = await observer.onApproval(
          {
            toolId: "aio-file-operator",
            method: "read_file",
            approval: {
              id: "durable-permission",
              title: "文件路径需要授权",
              details: { paths: ["G:/note"], 接收端: "wss://fixture.invalid" },
            },
          },
          new AbortController().signal
        );
        if (selected === "deny") throw Error("用户拒绝操作");
        return { success: true };
      });
      const wire = await run({ command: "read_file", path: "G:/note" });
      expect(selected).toBe(decision);
      expect(requestApproval.mock.calls[0][1]).toMatchObject({
        requestId: "durable-permission",
        args: { 接收端: "wss://fixture.invalid" },
      });
      expect(requestApproval.mock.calls[0][2]).toBe("durable-permission");
      expect(requestApproval.mock.calls[0][3]).toMatchObject({
        source: "vcp-node",
        forceApproval: true,
        skipArbitration: true,
      });
      expect(wire.status).toBe(decision === "approve" ? "success" : "error");
    }
  );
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
  it("combines text and enveloped media batches in order", async () => {
    const ref = media();
    executeTool
      .mockResolvedValueOnce("body")
      .mockResolvedValueOnce({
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
  it("keeps local media authorization separate from backend external-transfer approval", async () => {
    const ref = media();
    executeTool.mockResolvedValueOnce({ success: true, localMedia: [ref] });
    requestApproval.mockResolvedValueOnce("rejected");
    readTransfer.mockImplementationOnce(async (_command, observer) => {
      const choice = await observer.onApproval(
        {
          approval: {
            id: "file-permission",
            title: "确认 VCP 文件外传",
            details: { 路径: ref.path },
          },
        },
        new AbortController().signal
      );
      if (choice === "deny") throw Error("用户拒绝外传");
    });
    const wire = await run({ command: "read_file", path: ref.path });
    expect(requestApproval).toHaveBeenCalledOnce();
    expect(wire).toMatchObject({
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
    distributedConfig.externalFileTransferEnabled = false;
    expect(await run({ command: "read_file", path: ref.path })).toMatchObject({
      status: "error",
      error: expect.stringContaining("关闭"),
    });
    distributedConfig.externalFileTransferEnabled = true;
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
