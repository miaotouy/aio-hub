import { describe, expect, it, vi } from "vitest";
import {
  buildDeepSeekToolUrl,
  deepSeekToolHttpError,
  fetchDeepSeekTool,
  searchDeepSeekTool,
  type DeepSeekToolRequest,
} from "../tool-protocol";

const item = {
  title: "发布说明",
  url: "https://example.com/news",
  snippet: "短摘要",
  summary: "长摘要",
  content: "",
  site_name: null,
  site_icon: null,
  date: null,
  rerank_score: 2.1,
  authority: 3,
};

describe("DeepSeek Search/Fetch protocol", () => {
  it.each([
    ["https://api.deepseek.com", "https://api.deepseek.com/v1/tools"],
    ["https://api.deepseek.com/v1/", "https://api.deepseek.com/v1/tools"],
    ["https://api.deepseek.com/beta", "https://api.deepseek.com/v1/tools"],
    ["https://api.deepseek.com/beta/", "https://api.deepseek.com/v1/tools"],
    [
      "https://proxy.example/service/v1",
      "https://proxy.example/service/v1/tools",
    ],
    [
      "https://proxy.example/service/beta",
      "https://proxy.example/service/v1/tools",
    ],
    [
      "https://proxy.example/service/v1/beta",
      "https://proxy.example/service/v1/tools",
    ],
  ])("uses stable Search and Fetch endpoints for %s", (baseUrl, toolBase) => {
    expect(buildDeepSeekToolUrl(baseUrl, "search")).toBe(toolBase + "/search");
    expect(buildDeepSeekToolUrl(baseUrl, "fetch")).toBe(toolBase + "/fetch");
  });

  it("encodes search options and maps results, including empty searches", async () => {
    const request = vi
      .fn<DeepSeekToolRequest>()
      .mockResolvedValueOnce({ results: [item] })
      .mockResolvedValueOnce({ results: [] });
    const options = {
      query: "更新",
      count: 5,
      originalQuestion: "有什么更新",
      localization: "127.0.0.1",
      needContent: true,
    };

    await expect(searchDeepSeekTool(request, options)).resolves.toEqual({
      results: [
        {
          title: "发布说明",
          url: "https://example.com/news",
          snippet: "短摘要",
          summary: "长摘要",
          content: "",
          siteName: null,
          siteIcon: null,
          date: null,
          rerankScore: 2.1,
          authority: 3,
        },
      ],
    });
    expect(request).toHaveBeenCalledWith(
      "search",
      {
        query: "更新",
        count: 5,
        ori_question: "有什么更新",
        localization: "127.0.0.1",
        need_content: true,
      },
      options
    );
    await expect(
      searchDeepSeekTool(request, { query: "无匹配" })
    ).resolves.toEqual({ results: [] });
  });

  it("counts Unicode code points independently for query and original question", async () => {
    const request = vi
      .fn<DeepSeekToolRequest>()
      .mockResolvedValue({ results: [] });
    const text = "🌏".repeat(10_000);
    await searchDeepSeekTool(request, { query: text, originalQuestion: text });
    expect(request.mock.calls[0][1]).toMatchObject({
      query: text,
      ori_question: text,
    });
    for (const options of [
      { query: text + "a" },
      { query: "更新", originalQuestion: text + "a" },
      { query: " \t " },
    ]) {
      await expect(searchDeepSeekTool(request, options)).rejects.toMatchObject({
        code: "INVALID_QUERY",
      });
    }
    expect(request).toHaveBeenCalledTimes(1);
  });

  it.each([0, 51, 1.5])("rejects count %s before sending", async (count) => {
    const request = vi.fn<DeepSeekToolRequest>();
    await expect(
      searchDeepSeekTool(request, { query: "更新", count })
    ).rejects.toMatchObject({ code: "INVALID_COUNT" });
    expect(request).not.toHaveBeenCalled();
  });

  it.each([
    [401, false],
    [402, false],
    [404, false],
    [429, true],
    [503, true],
  ] as const)("classifies HTTP %s retryability", (status, retryable) => {
    expect(deepSeekToolHttpError("search", status)).toMatchObject({
      code: `HTTP_${status}`,
      status,
      retryable,
    });
  });

  it("sends one Fetch URL and returns the Markdown verbatim", async () => {
    const page = { title: "Article", content: "# Article\n\n正文" };
    const request = vi.fn<DeepSeekToolRequest>().mockResolvedValue(page);
    const options = { url: "https://example.com/article" };
    await expect(fetchDeepSeekTool(request, options)).resolves.toEqual(page);
    expect(request).toHaveBeenCalledExactlyOnceWith(
      "fetch",
      {
        url: "https://example.com/article",
      },
      options
    );
  });

  it("rejects blank Fetch content and non-HTTP search sources", async () => {
    const request = vi
      .fn<DeepSeekToolRequest>()
      .mockResolvedValueOnce({ content: " " })
      .mockResolvedValueOnce({
        results: [{ ...item, url: "javascript:alert(1)" }],
      });
    await expect(
      fetchDeepSeekTool(request, { url: "https://example.com" })
    ).rejects.toMatchObject({ code: "EMPTY_CONTENT" });
    await expect(
      searchDeepSeekTool(request, { query: "更新" })
    ).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
  });
});
