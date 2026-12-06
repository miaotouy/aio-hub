// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

export interface LlmErrorDiagnostic {
  code: string;
  summary: string;
  detail: string;
  httpStatus?: number;
  reasonCode?: string;
}

type ErrorRecord = Record<string, unknown>;
export const llmResultErrorMessages = {
  LLM_RESULT_INVALID:
    "模型返回的结果格式无法读取，请重试；若持续失败，请更换支持工具调用或结构化输出的模型",
  LLM_RESULT_EMPTY:
    "模型未返回正文，请重试或调整任务要求；若启用了思考，请检查输出预算是否足够",
  LLM_RESULT_TRUNCATED:
    "模型输出已达到长度上限，结果未完成。请提高该功能的最大输出 Token，或减少单次处理内容后重试",
  LLM_RESULT_REFUSED: "模型拒绝处理本次内容，请调整任务要求或更换模型后重试",
  LLM_RESULT_FILTERED:
    "模型服务的内容审核拦截了本次结果，请检查输入内容和任务要求后重试",
  LLM_RESULT_INCOMPLETE:
    "模型响应未完整结束，请重试；若持续发生，请检查渠道服务或更换模型",
  LLM_RESULT_INCONSISTENT:
    "模型最终结果与已接收内容不一致，请重新生成；若持续发生，请更换渠道或模型",
  LLM_RESULT_CONFIGURATION:
    "此功能的结果格式配置异常，请更新应用后重试；若仍失败，请反馈问题",
} as const;
const record = (value: unknown): ErrorRecord | undefined =>
  value !== null && typeof value === "object"
    ? (value as ErrorRecord)
    : undefined;
const text = (value: unknown): string =>
  typeof value === "string" ? value.trim() : "";

/** Read Error.cause as well as errors from Bun/Node's AggregateError. */
function errorChain(error: unknown): unknown[] {
  const seen = new Set<unknown>();
  const pending = [error];
  const chain: unknown[] = [];
  while (pending.length && chain.length < 12) {
    const item = pending.shift();
    if (item == null || seen.has(item)) continue;
    seen.add(item);
    chain.push(item);
    const value = record(item);
    if (value?.cause != null) pending.push(value.cause);
    if (Array.isArray(value?.errors)) pending.push(...value.errors);
  }
  return chain;
}

const networkReasons: Record<string, string> = {
  ECONNREFUSED: "连接被拒绝，请检查渠道地址、端口及服务是否启动",
  ENOTFOUND: "无法解析服务器域名，请检查渠道地址和 DNS",
  EAI_AGAIN: "域名解析暂时失败，请检查 DNS 或稍后重试",
  EHOSTUNREACH: "无法到达服务器，请检查网络、代理或穿透连接",
  ENETUNREACH: "网络不可达，请检查网络和代理连接",
  ECONNRESET: "连接被对端重置，请重试并检查网络或中转服务",
  EPIPE: "连接已关闭，请重试并检查网络或中转服务",
  ERR_STREAM_PREMATURE_CLOSE: "响应流提前关闭，请重试并检查上游或中转服务",
  UND_ERR_SOCKET: "响应连接意外关闭，请重试并检查网络或中转服务",
  CERT_HAS_EXPIRED: "服务器证书已过期，请联系服务提供方",
  DEPTH_ZERO_SELF_SIGNED_CERT: "服务器证书无法验证，请检查渠道证书配置",
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: "服务器证书链无法验证，请检查服务端证书配置",
  ERR_TLS_CERT_ALTNAME_INVALID: "服务器证书与域名不匹配，请检查渠道地址和证书",
};
const timeoutCodes = new Set([
  "ETIMEDOUT",
  "ESOCKETTIMEDOUT",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
]);
const httpReasons: Record<number, string> = {
  400: "上游拒绝了请求，请检查模型、参数或工具调用格式",
  401: "上游鉴权失败，请检查渠道密钥是否有效",
  403: "上游拒绝访问，请检查账号权限及模型访问权限",
  404: "上游找不到请求的接口或模型，请检查渠道地址和模型名称",
  408: "上游等待请求超时，请稍后重试",
  413: "请求内容过大，请减少上下文或附件大小",
  422: "上游无法处理请求参数，请检查参数及工具调用格式",
  429: "上游限制了请求，请查看额度、并发或频率限制",
  500: "上游服务内部错误，请稍后重试",
  502: "上游网关连接失败，请稍后重试或检查中转服务",
  503: "上游服务暂时不可用，请稍后重试",
  504: "上游网关等待模型响应超时，请稍后重试",
};

function upstreamMessage(value: ErrorRecord | undefined): string {
  let body = value?.body;
  if (typeof body === "string") {
    const bodyText = body;
    try {
      body = JSON.parse(bodyText);
    } catch {
      return /^\s*</.test(bodyText) ? "" : text(bodyText);
    }
  }
  const envelope = record(body) ?? value;
  const error = envelope?.error;
  return text(record(error)?.message) || text(error) || text(envelope?.message);
}

/** Presentation only: leave the original exception and retry/cancellation policy intact. */
export function describeLlmError(
  error: unknown,
  options: { cancelled?: boolean; responseStarted?: boolean } = {}
): LlmErrorDiagnostic {
  const chain = errorChain(error);
  const values = chain.map(record);
  const messages = chain.map(
    (item) =>
      text(record(item)?.message) || upstreamMessage(record(item)) || text(item)
  );
  const codes = values.map((item) => text(item?.code)).filter(Boolean);
  const status = values
    .flatMap((item) => [item?.status, item?.statusCode, item?.code])
    .find(
      (item): item is number =>
        typeof item === "number" &&
        Number.isInteger(item) &&
        item >= 400 &&
        item <= 599
    );
  const reasonCode = codes.find(
    (code) =>
      networkReasons[code] || timeoutCodes.has(code) || code === "ABORT_ERR"
  );
  const lines = chain
    .map((item, index) => {
      const value = record(item);
      const label = [text(value?.name), text(value?.code)]
        .filter(Boolean)
        .join(" / ");
      return [label, messages[index]].filter(Boolean).join(": ");
    })
    .filter(Boolean);
  for (const value of values) {
    const message = upstreamMessage(value);
    if (message && !lines.some((line) => line.includes(message)))
      lines.push(message);
  }
  if (status !== undefined) lines.unshift(`HTTP ${status}`);
  const detail = [...new Set(lines)].join("\n") || "未提供错误原因";
  const result = (code: string, summary: string): LlmErrorDiagnostic => ({
    code,
    summary,
    detail,
    ...(status === undefined ? {} : { httpStatus: status }),
    ...(reasonCode ? { reasonCode } : {}),
  });

  if (options.cancelled) return result("CANCELLED", "已取消");
  const resultCode = codes.find((code) =>
    Object.prototype.hasOwnProperty.call(llmResultErrorMessages, code)
  ) as keyof typeof llmResultErrorMessages | undefined;
  if (resultCode) return result(resultCode, llmResultErrorMessages[resultCode]);
  // An HTTP error body can mention timeout/aborted without being a local cancellation.
  if (status !== undefined) {
    const proxyGenerated = values.some(
      (value) => value?.proxyGenerated === true
    );
    const prefix = proxyGenerated
      ? "AIO 本地代理请求失败"
      : (httpReasons[status] ?? "上游请求失败");
    const upstream =
      values
        .filter(
          (value) => value?.body !== undefined || value?.error !== undefined
        )
        .map(upstreamMessage)
        .find(Boolean) ||
      values
        .filter(
          (value) => value?.body === undefined && value?.status === status
        )
        .map((value) => text(value?.message))
        .find(
          (message) =>
            message && !/^API (?:request failed|请求失败)/i.test(message)
        );
    const summary =
      proxyGenerated && upstream && !upstream.includes("AIO 本地代理")
        ? `${prefix}：${upstream}`
        : upstream || prefix;
    return result(
      `HTTP_${status}`,
      summary.endsWith(`（HTTP ${status}）`)
        ? summary
        : `${summary}（HTTP ${status}）`
    );
  }
  const timeout =
    values.some((value) => value?.name === "TimeoutError") ||
    codes.some((code) => timeoutCodes.has(code)) ||
    messages.some((message) =>
      /^(?:\[[^\]\n]+\]\s*)?(?:request (?:timed out|timeout)|operation timed out|timeout(?: of \d+ms exceeded)?)\.?$/i.test(
        message
      )
    );
  if (timeout) {
    const precise = messages.find((message) =>
      /(?:等待响应头超时|模型请求超时)（[\d.]+ 秒）/.test(message)
    );
    return result(
      "TIMEOUT",
      precise ||
        (reasonCode === "UND_ERR_CONNECT_TIMEOUT"
          ? "连接服务器超时，请检查网络或代理"
          : reasonCode === "UND_ERR_HEADERS_TIMEOUT"
            ? "等待服务器响应超时，请重试或检查上游服务"
            : reasonCode === "UND_ERR_BODY_TIMEOUT"
              ? "等待后续响应内容超时，请重试或检查上游服务"
              : "模型请求超时，请重试或调整请求超时时间")
    );
  }
  if (reasonCode && networkReasons[reasonCode])
    return result("NETWORK", networkReasons[reasonCode]);
  if (codes.includes("UPSTREAM_INCOMPLETE"))
    return result(
      "UPSTREAM_INCOMPLETE",
      "上游响应未完整结束，请重试并检查上游或中转服务"
    );
  if (
    codes.includes("STREAM_INTERRUPTED") ||
    codes.includes("ABORT_ERR") ||
    values.some((value) => value?.name === "AbortError") ||
    messages.some((message) =>
      /^(?:request (?:canceled|cancelled)|the operation was aborted\.?)$/i.test(
        message
      )
    )
  )
    return result(
      "NETWORK",
      options.responseStarted
        ? "响应传输中断，请重试并检查网络或中转服务"
        : "模型请求被异常终止，请重试并查看错误详情"
    );
  if (
    messages.some((message) =>
      /^(?:fetch failed|failed to fetch|network request failed)$/i.test(message)
    )
  )
    return result("NETWORK", "无法连接模型服务，请检查渠道地址、网络和代理");
  if (values.some((value) => value?.name === "SyntaxError"))
    return result("INVALID_RESPONSE", "响应或工具参数解析失败，请查看错误详情");
  if (values.some((value) => value?.name === "ChannelConfigurationError"))
    return result(
      "CHANNEL_CONFIGURATION",
      messages.find(Boolean) || "渠道或模型配置无效，请检查渠道设置"
    );
  if (
    values.some((value) =>
      ["ApiKeyUnavailableError", "KeyUnavailableError"].includes(
        text(value?.name)
      )
    )
  )
    return result(
      "KEY_UNAVAILABLE",
      messages.find(Boolean) || "渠道没有可用密钥，请检查密钥状态"
    );
  // Unclassified business/attachment/tool errors already carry useful domain-specific text.
  return result(
    "REQUEST_FAILED",
    messages.find(Boolean) || "请求失败，未提供错误原因"
  );
}

/** Retain the actionable message, with request credentials removed before storage or IPC. */
export function redactLlmErrorMessage(
  message: string,
  secrets: Iterable<string> = []
): string {
  const values = [
    ...new Set(
      [...secrets]
        .filter(Boolean)
        .flatMap((value) => [
          value,
          value.replace(/^(Bearer|Basic)\s+/i, ""),
          encodeURIComponent(value),
        ])
        .filter(Boolean)
    ),
  ].sort((a, b) => b.length - a.length);
  for (const value of values) message = message.split(value).join("[已隐藏]");
  return message
    .replace(/\b(Bearer|Basic)\s+[^\s,"'<>（），。；：)]+/gi, "$1 [已隐藏]")
    .replace(
      /([?&](?:key|api[_-]?key|access[_-]?token|token|signature)=)[^\s&#"'<>]+/gi,
      "$1[已隐藏]"
    )
    .replace(/\bsk-[a-zA-Z0-9_-]{8,}/g, "[已隐藏]")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, " ")
    .trim()
    .slice(0, 2000);
}

/** Short, actionable text for workbench errors; diagnostics retain the exception. */
export function formatLlmErrorMessage(error: unknown): string {
  return redactLlmErrorMessage(describeLlmError(error).summary);
}
