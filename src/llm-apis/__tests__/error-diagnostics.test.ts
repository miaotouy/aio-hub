// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import {
  describeLlmError,
  formatLlmErrorMessage,
  redactLlmErrorMessage,
} from "../error-diagnostics";
import { LlmApiError, LlmProxyError } from "../errors";

describe("model error presentation", () => {
  it("preserves nested socket causes through stream and channel wrappers", () => {
    const socket = Object.assign(new Error("read ECONNRESET"), {
      code: "ECONNRESET",
    });
    const stream = Object.assign(new Error("模型响应连接中断"), {
      code: "STREAM_INTERRUPTED",
      cause: socket,
    });
    const error = Object.assign(new Error("渠道执行中断"), {
      cause: stream,
      name: "ChannelExecutionError",
    });
    const result = describeLlmError(error, { responseStarted: true });
    expect(result).toMatchObject({ code: "NETWORK", reasonCode: "ECONNRESET" });
    expect(result.detail).toContain("read ECONNRESET");
    expect(result.detail).toContain("STREAM_INTERRUPTED");
    expect(error.cause).toBe(stream);
    expect(error.message).toBe("渠道执行中断");
  });

  it("separates HTTP failures from words about cancellation or timeout in upstream messages", () => {
    for (const status of [400, 401, 403, 404, 413, 429, 500, 502, 503, 504]) {
      const error = new LlmApiError(
        "upstream request aborted after timeout",
        status,
        "Error",
        JSON.stringify({ error: { message: "account quota exhausted" } })
      );
      const result = describeLlmError(error);
      expect(result.code).toBe(`HTTP_${status}`);
      expect(result.httpStatus).toBe(status);
      expect(result.detail).toContain("account quota exhausted");
    }
    expect(
      describeLlmError(
        new LlmProxyError("connection failed", 502, "Bad Gateway")
      ).summary
    ).toContain("AIO 本地代理");
  });

  it("finds DNS, connection and TLS codes in aggregate errors without looping on cyclic causes", () => {
    for (const code of [
      "ENOTFOUND",
      "ECONNREFUSED",
      "CERT_HAS_EXPIRED",
      "UND_ERR_SOCKET",
    ]) {
      const cause = Object.assign(new Error("socket failure"), { code });
      const error = Object.assign(new TypeError("fetch failed"), {
        cause: Object.assign(new Error("connections failed"), {
          name: "AggregateError",
          errors: [cause],
        }),
      });
      Object.assign(cause, { cause: error });
      expect(describeLlmError(error)).toMatchObject({
        code: "NETWORK",
        reasonCode: code,
      });
    }
  });

  it("prefers a nested upstream message and handles plain text and HTML error responses", () => {
    for (const body of [
      JSON.stringify({ error: { message: "余额不足" } }),
      "余额不足",
    ]) {
      expect(
        describeLlmError(
          Object.assign(new Error("渠道执行失败"), {
            cause: new LlmApiError(
              "API request failed",
              403,
              "Forbidden",
              body
            ),
          })
        ).summary
      ).toBe("余额不足（HTTP 403）");
    }
    expect(
      describeLlmError(
        new LlmApiError(
          "API request failed",
          502,
          "Bad Gateway",
          "<html>gateway</html>"
        )
      ).summary
    ).toContain("上游网关连接失败");
  });

  it("preserves an HTTP reason after the task client reconstructs the exception", () => {
    const message = "预扣额度失败，余额不足（HTTP 403）";
    expect(describeLlmError(new LlmApiError(message, 403, "")).summary).toBe(
      message
    );
    expect(redactLlmErrorMessage("余额不足", ["Bearer "])).toBe("余额不足");
    expect(
      redactLlmErrorMessage("账户 private-credential", [
        "Bearer private-credential",
      ])
    ).toBe("账户 [已隐藏]");
  });

  it("keeps actionable network guidance and redacts credentials in workbench messages", () => {
    const error = Object.assign(new Error("channel failed"), {
      cause: Object.assign(new Error("connect failed"), {
        code: "ECONNREFUSED",
      }),
    });
    expect(formatLlmErrorMessage(error)).toBe(describeLlmError(error).summary);
    const credential = "sk-example-private-credential";
    expect(
      formatLlmErrorMessage(
        new LlmApiError(
          "API request failed",
          403,
          "Forbidden",
          JSON.stringify({ error: { message: `Invalid Bearer ${credential}` } })
        )
      )
    ).toBe("Invalid Bearer [已隐藏]（HTTP 403）");
  });

  it("keeps timeout phases and treats a bare AbortError as a failure until cancellation is confirmed", () => {
    const precise = Object.assign(new Error("等待响应头超时（30 秒）"), {
      name: "TimeoutError",
    });
    expect(describeLlmError(precise)).toMatchObject({
      code: "TIMEOUT",
      summary: precise.message,
    });
    const wrapped = Object.assign(new TypeError("fetch failed"), {
      cause: Object.assign(new Error("headers timeout"), {
        code: "UND_ERR_HEADERS_TIMEOUT",
      }),
    });
    expect(describeLlmError(wrapped)).toMatchObject({
      code: "TIMEOUT",
      reasonCode: "UND_ERR_HEADERS_TIMEOUT",
    });
    const aborted = new DOMException(
      "The operation was aborted.",
      "AbortError"
    );
    expect(describeLlmError(aborted).code).toBe("NETWORK");
    expect(describeLlmError(aborted, { cancelled: true }).code).toBe(
      "CANCELLED"
    );
  });

  it("retains domain errors and structured upstream errors, and distinguishes invalid responses", () => {
    const attachment = Object.assign(new Error("附件 photo.png 解码失败"), {
      cause: new Error("unsupported image format"),
    });
    expect(describeLlmError(attachment).summary).toBe(attachment.message);
    expect(
      describeLlmError({ error: { message: "model is unavailable" } }).summary
    ).toBe("model is unavailable");
    expect(describeLlmError(new SyntaxError("Unexpected token <")).code).toBe(
      "INVALID_RESPONSE"
    );
    expect(describeLlmError(undefined).summary).toContain("未提供错误原因");
  });
});
