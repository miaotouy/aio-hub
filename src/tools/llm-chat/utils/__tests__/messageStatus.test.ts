import { describe, expect, it } from "vitest";
import type { ChatMessageNode } from "../../../../shared/chat/types/message";
import {
  getMessageStatusPresentation,
  resolveMessageDisplayStatus,
} from "../../../../shared/chat/message-status";

function createMessage(
  overrides: Partial<ChatMessageNode> = {}
): ChatMessageNode {
  return {
    id: "message-1",
    parentId: null,
    childrenIds: [],
    content: [],
    role: "assistant",
    status: "complete",
    ...overrides,
  };
}

describe("messageStatus", () => {
  it.each([
    ["generating", "生成中"],
    ["waiting", "等待中"],
    ["queued", "排队"],
    ["error", "错误"],
  ] as const)("maps %s to the expected label", (status, label) => {
    const presentation = getMessageStatusPresentation(
      createMessage({ status })
    );

    expect(presentation).toMatchObject({ status, label });
  });

  it("distinguishes internal preparation from waiting for the model response", () => {
    expect(
      getMessageStatusPresentation(
        createMessage({
          status: "waiting",
          metadata: { waitingPhase: "preparing" },
        })
      )
    ).toMatchObject({ status: "waiting", label: "等待中" });

    expect(
      getMessageStatusPresentation(
        createMessage({
          status: "waiting",
          metadata: { waitingPhase: "requesting" },
        })
      )
    ).toMatchObject({ status: "waiting", label: "请求中" });
  });

  it("shows stopped messages with a stopped label instead of a generic error", () => {
    expect(
      getMessageStatusPresentation(
        createMessage({
          status: "error",
          metadata: { error: "队列已停止" },
        })
      )
    ).toMatchObject({ status: "error", label: "已停止", detail: "队列已停止" });

    expect(
      getMessageStatusPresentation(
        createMessage({
          status: "error",
          metadata: { error: "已取消" },
        })
      )
    ).toMatchObject({ status: "error", label: "已取消", detail: "已取消" });
  });

  it("shows preparation only while pending and preserves the message outcome", () => {
    const input = createMessage({ role: "user" });
    const progress = "正在加载 VCP 上下文…";
    expect(getMessageStatusPresentation(input, progress)).toMatchObject({
      status: "waiting",
      detail: progress,
    });
    expect(getMessageStatusPresentation(input)).toBeNull();
    const failed = createMessage({ role: "user", status: "error" });
    expect(getMessageStatusPresentation(failed, progress)).toEqual(
      getMessageStatusPresentation(failed)
    );
  });

  it("keeps normal completed messages without a display status", () => {
    expect(resolveMessageDisplayStatus(createMessage())).toBeNull();
  });

  it("recognizes legacy pending and isQueued messages as queued", () => {
    expect(
      resolveMessageDisplayStatus(
        createMessage({ status: "complete", metadata: { isQueued: true } })
      )
    ).toBe("queued");

    expect(
      resolveMessageDisplayStatus(
        createMessage({ status: "pending" as ChatMessageNode["status"] })
      )
    ).toBe("queued");
  });

  it("recognizes pending tool approval as waiting", () => {
    expect(
      resolveMessageDisplayStatus(
        createMessage({
          role: "tool",
          status: "generating",
          metadata: {
            toolCalls: [
              {
                requestId: "request-1",
                toolName: "demo",
                status: "awaiting_approval",
              },
            ],
          },
        })
      )
    ).toBe("waiting");
  });

  it("preserves the terminal status when an older loop kept an unfinished approval", () => {
    const metadata = {
      toolCallsRequested: [
        {
          requestId: "r",
          toolName: "tool",
          args: {},
          status: "awaiting_approval" as const,
        },
      ],
    };
    expect(resolveMessageDisplayStatus(createMessage({ metadata }))).toBeNull();
    expect(
      getMessageStatusPresentation(
        createMessage({
          status: "error",
          metadata: { ...metadata, isQueued: true, error: "已取消" },
        })
      )?.label
    ).toBe("已取消");
  });

  it("recognizes an empty-response diagnostic as abnormal", () => {
    const presentation = getMessageStatusPresentation(
      createMessage({
        metadata: {
          emptyResponseDiagnostic: "没有检测到可展示的正文",
        },
      })
    );

    expect(presentation).toMatchObject({
      status: "abnormal",
      label: "异常回复",
      detail: "没有检测到可展示的正文",
    });
  });
});
