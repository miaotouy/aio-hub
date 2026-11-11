// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  buildUrl,
  buildBody,
  buildHeaders,
  getValueByPath,
} from "../../utils/apiRequestCore";
import type { OcrProfile } from "../../tools/smart-ocr/platform/cloud/types";
type Fetch = (url: string, init: RequestInit) => Promise<Response>;
/** Shared Baidu/custom protocols. The owner supplies networking and cancellation; credentials stay in memory. */
export function createCloudOcrRecognizer(fetch: Fetch) {
  const tokens = new Map<string, { token: string; expiresAt: number }>();
  async function json(url: string, init: RequestInit, signal?: AbortSignal) {
    signal?.throwIfAborted();
    let response: Response;
    try {
      response = await fetch(url, { ...init, signal });
    } catch {
      signal?.throwIfAborted();
      throw new Error("OCR 服务连接失败，请检查服务地址、网络和代理设置");
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(
        `OCR 服务请求失败（HTTP ${response.status}），请检查服务配置`
      );
    }
    const reader = response.body?.getReader();
    if (!reader) throw new Error("OCR 服务返回空响应");
    const decoder = new TextDecoder();
    let content = "",
      bytes = 0;
    const cancel = () => {
      void reader.cancel().catch(() => {});
    };
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      for (;;) {
        signal?.throwIfAborted();
        const part = await reader.read();
        if (part.done) break;
        bytes += part.value.byteLength;
        if (bytes > 8 * 1024 * 1024) throw new Error("OCR 服务响应超过 8 MiB");
        content += decoder.decode(part.value, { stream: true });
      }
      content += decoder.decode();
      signal?.throwIfAborted();
      try {
        return JSON.parse(content);
      } catch {
        throw new Error("OCR 服务响应格式无效，请检查服务配置");
      }
    } finally {
      signal?.removeEventListener("abort", cancel);
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }
  return {
    clear: () => tokens.clear(),
    async recognize(
      imageBase64: string,
      profile: OcrProfile,
      signal?: AbortSignal
    ): Promise<string> {
      if (profile.provider === "baidu") {
        const { apiKey, apiSecret } = profile.credentials;
        if (!apiKey || !apiSecret)
          throw new Error("百度云 OCR 需要 API Key 和 API Secret");
        const key = JSON.stringify([apiKey, apiSecret]);
        let cached = tokens.get(key);
        if (!cached || cached.expiresAt <= Date.now()) {
          const query = new URLSearchParams({
            grant_type: "client_credentials",
            client_id: apiKey,
            client_secret: apiSecret,
          });
          const data = await json(
            "https://aip.baidubce.com/oauth/2.0/token?" + query,
            { method: "POST" },
            signal
          );
          if (
            !data ||
            data.error ||
            typeof data.access_token !== "string" ||
            !data.access_token
          )
            throw new Error(
              "百度云 OCR 认证失败，请检查 API Key 和 API Secret"
            );
          cached = {
            token: data.access_token,
            expiresAt:
              Date.now() + (Number(data.expires_in) || 2592000) * 1000 - 300000,
          };
          tokens.set(key, cached);
        }
        let url: URL;
        try {
          url = new URL(profile.endpoint);
        } catch {
          throw new Error("百度云 OCR 服务地址无效，请检查服务配置");
        }
        url.searchParams.set("access_token", cached.token);
        const data = await json(
          url.href,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/x-www-form-urlencoded",
              Accept: "application/json",
            },
            body: new URLSearchParams({
              image: imageBase64,
              detect_direction: "true",
              paragraph: "false",
              probability: "false",
              multidirectional_recognize: "false",
            }).toString(),
          },
          signal
        );
        if (!data || data.error_code || !Array.isArray(data.words_result))
          throw new Error("百度云 OCR 识别失败，请检查服务权限和输入图片");
        return data.words_result
          .map((item: { words?: string }) => item.words)
          .filter(Boolean)
          .join("\n");
      }
      if (profile.provider !== "custom")
        throw new Error(
          "该 OCR 服务商尚待接入，请选择已配置的百度云或自定义 OCR 服务"
        );
      if (!profile.apiRequest)
        throw new Error("请先配置自定义 OCR 的 API 请求结构");
      const {
        urlTemplate,
        method,
        headers,
        bodyTemplate,
        variables,
        resultPath,
      } = profile.apiRequest;
      const values: Record<string, unknown> = Object.create(null);
      for (const variable of variables) values[variable.key] = variable.value;
      values.imageBase64 = imageBase64;
      const data = await json(
        buildUrl(urlTemplate, values),
        {
          method,
          headers: buildHeaders(headers, values),
          body: method === "GET" ? undefined : buildBody(bodyTemplate, values),
        },
        signal
      );
      const text = getValueByPath(data, resultPath);
      if (typeof text !== "string")
        throw new Error("自定义 OCR 响应未包含文本，请检查结果提取路径");
      return text;
    },
  };
}
