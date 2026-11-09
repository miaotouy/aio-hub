// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

/**
 * 管道入口 (Transformer)
 * 职责：按阶段编排清洗任务
 */
import { Preprocessor } from "./stages/preprocessor";
import { MetadataScraper } from "./stages/metadata-scraper";
import { Denoiser } from "./stages/denoiser";
import { Extractor } from "./stages/extractor";
import { Converter } from "./stages/converter";
import { Postprocessor } from "./stages/postprocessor";
import type {
  FetchResult,
  QuickFetchOptions,
  FetchFormat,
  SiteRecipe,
  DistillMode,
} from "./types";
import type { ExtractionPorts, ExtractionLogger } from "./ports";
import {
  inferMimeTypeFromHint,
  isTextMimeType,
} from "../../utils/fileTypeMetadata";
import { mapMimeToLanguage } from "../../utils/mimeToLanguage";

export class Transformer {
  private preprocessor: Preprocessor;
  private metadataScraper: MetadataScraper;
  private denoiser: Denoiser;
  private extractor: Extractor;
  private converter: Converter;
  private postprocessor = new Postprocessor();
  private logger: ExtractionLogger;
  constructor(private ports: ExtractionPorts) {
    this.preprocessor = new Preprocessor(ports.parse);
    this.metadataScraper = new MetadataScraper(
      ports.createModuleLogger("web-distillery/metadata-scraper")
    );
    this.denoiser = new Denoiser(
      ports.createModuleLogger("web-distillery/denoiser")
    );
    this.extractor = new Extractor(
      ports.createModuleLogger("web-distillery/extractor")
    );
    this.converter = new Converter(ports.sanitize);
    this.logger = ports.createModuleLogger("web-distillery/transformer");
  }

  /**
   * 执行完整的蒸馏过程
   */
  public async transform(
    html: string,
    options: QuickFetchOptions,
    recipe?: SiteRecipe,
    mode: DistillMode = "fast"
  ): Promise<FetchResult> {
    const format: FetchFormat = options.format || "markdown";
    const url = options.url;
    const startTime = performance.now();

    this.logger.info("Starting transformation pipeline", {
      url,
      htmlLength: html.length,
    });

    // 检测是否为 RSS/XML 格式
    const trimmedHtml = html.trim();
    if (
      trimmedHtml.startsWith("<?xml") ||
      trimmedHtml.startsWith("<rss") ||
      trimmedHtml.startsWith("<feed")
    ) {
      this.logger.info("Detected RSS/Atom feed, using native XML parser");
      return await this.processRss(trimmedHtml, url, format);
    }

    // 检测是否为已知的文件类型链接 (如 .md, .txt, .json, .js 等)
    // 必须先提取文件名再推断 MIME，否则 inferMimeTypeFromHint 会把带 "/" 的完整 URL 直接当成 MIME 类型返回
    let urlFileName = "";
    try {
      const urlObj = new URL(url);
      const pathname = urlObj.pathname;
      urlFileName = pathname.substring(pathname.lastIndexOf("/") + 1);
    } catch {
      urlFileName = url;
    }
    const mimeType = urlFileName ? inferMimeTypeFromHint(urlFileName) : null;
    if (mimeType && isTextMimeType(mimeType) && mimeType !== "text/html") {
      this.logger.info("Detected file URL, skipping HTML extraction pipeline", {
        url,
        mimeType,
        urlFileName,
      });
      return await this.processFile(html, url, mimeType, format);
    }

    // 预处理 (Preprocessor)
    const preStart = performance.now();
    const { doc, scriptContents, rawHtml } = this.preprocessor.process(
      html,
      url
    );
    const preEnd = performance.now();
    this.logger.info(`Preprocessor finished`, {
      duration: `${(preEnd - preStart).toFixed(2)}ms`,
    });

    // 让出主线程
    await new Promise((resolve) => setTimeout(resolve, 0));

    // 元数据提取 (MetadataScraper)
    const metaStart = performance.now();
    const scrapedMetadata = this.metadataScraper.process(
      scriptContents,
      recipe?.metadataScrapers,
      doc,
      rawHtml
    );
    const metaEnd = performance.now();
    this.logger.info(`MetadataScraper finished`, {
      duration: `${(metaEnd - metaStart).toFixed(2)}ms`,
    });

    // 让出主线程
    await new Promise((resolve) => setTimeout(resolve, 0));

    // 去噪 (Denoiser)
    const denoiseStart = performance.now();
    // 排除选择器优先级：options.excludeSelectors (如果有) > recipe.excludeSelectors
    const excludeSelectors =
      (options as any).excludeSelectors || recipe?.excludeSelectors || [];
    this.denoiser.process(doc, excludeSelectors, recipe?.protectedSelectors);
    const denoiseEnd = performance.now();
    this.logger.info(`Denoiser finished`, {
      duration: `${(denoiseEnd - denoiseStart).toFixed(2)}ms`,
    });

    // 让出主线程
    await new Promise((resolve) => setTimeout(resolve, 0));

    // 提取 (Extractor)
    const extractStart = performance.now();
    const extractSelectors =
      options.extractSelectors || recipe?.extractSelectors || [];
    const { title, mainElement, metadata } = this.extractor.process(
      doc,
      extractSelectors,
      scrapedMetadata,
      recipe
    );
    const extractEnd = performance.now();
    this.logger.info(`Extractor finished`, {
      duration: `${(extractEnd - extractStart).toFixed(2)}ms`,
    });

    // 让出主线程
    await new Promise((resolve) => setTimeout(resolve, 0));

    // 转换 (Converter)
    const convertStart = performance.now();
    // 设置纯净模式
    this.converter.setCleanMode(options.cleanMode || false);
    const convertedContent = this.converter.process(mainElement, format);
    const convertEnd = performance.now();
    this.logger.info(`Converter finished`, {
      duration: `${(convertEnd - convertStart).toFixed(2)}ms`,
    });

    // 后处理 (Postprocessor)
    const postStart = performance.now();
    const result = await this.postprocessor.process(
      convertedContent,
      title,
      url,
      format,
      metadata,
      mode
    );

    // 注入配方信息
    if (recipe) {
      result.recipeId = recipe.id;
      result.recipeName = recipe.name;
    }

    const postEnd = performance.now();
    this.logger.info(`Postprocessor finished`, {
      duration: `${(postEnd - postStart).toFixed(2)}ms`,
    });

    const totalDuration = performance.now() - startTime;
    this.logger.info("Transformation pipeline completed", {
      totalDuration: `${totalDuration.toFixed(2)}ms`,
    });

    return result;
  }

  /**
   * 专门处理 RSS / Atom feed
   */
  private async processRss(
    xml: string,
    url: string,
    format: FetchFormat
  ): Promise<FetchResult> {
    const doc = this.ports.parse(xml, "application/xml");

    const isAtom = !!doc.querySelector("feed");

    let title = "";
    let content = "";
    let metadata: any = {};

    if (isAtom) {
      title =
        doc.querySelector("feed > title")?.textContent?.trim() || "Atom Feed";
      metadata.description =
        doc.querySelector("feed > subtitle")?.textContent?.trim() || "";
      const entries = Array.from(doc.querySelectorAll("entry"));
      for (const entry of entries) {
        const itemTitle =
          entry.querySelector("title")?.textContent?.trim() || "Untitled";
        const itemLink =
          entry.querySelector("link")?.getAttribute("href") || "";
        const itemSummary =
          entry.querySelector("summary")?.textContent?.trim() ||
          entry.querySelector("content")?.textContent?.trim() ||
          "";
        const pubDate =
          entry.querySelector("published")?.textContent?.trim() ||
          entry.querySelector("updated")?.textContent?.trim() ||
          "";

        content += `### [${itemTitle}](${itemLink})\n\n`;
        if (pubDate) content += `*发布时间: ${pubDate}*\n\n`;
        if (itemSummary) {
          content += `${this.htmlToMarkdown(itemSummary)}\n\n`;
        }
        content += `---\n\n`;
      }
    } else {
      title =
        doc.querySelector("channel > title")?.textContent?.trim() || "RSS Feed";
      metadata.description =
        doc.querySelector("channel > description")?.textContent?.trim() || "";
      const items = Array.from(doc.querySelectorAll("item"));
      for (const item of items) {
        const itemTitle =
          item.querySelector("title")?.textContent?.trim() || "Untitled";
        const itemLink = item.querySelector("link")?.textContent?.trim() || "";
        const itemDesc =
          item.querySelector("description")?.textContent?.trim() || "";
        const pubDate =
          item.querySelector("pubDate")?.textContent?.trim() || "";

        content += `### [${itemTitle}](${itemLink})\n\n`;
        if (pubDate) content += `*发布时间: ${pubDate}*\n\n`;
        if (itemDesc) {
          content += `${this.htmlToMarkdown(itemDesc)}\n\n`;
        }
        content += `---\n\n`;
      }
    }

    if (format === "html") {
      // 退化处理：如果是 HTML 输出需求，给一个简单的包装
      content =
        `<h1>${title}</h1>\n<p>${metadata.description}</p>\n` +
        content
          .replace(/\n### \[(.*?)\]\((.*?)\)/g, '<h3><a href="$2">$1</a></h3>')
          .replace(/\n\n/g, "<br>");
    } else if (format === "json") {
      content = JSON.stringify({ text: content });
    }

    // 交给后处理器进行空白清理与组装
    const result = await this.postprocessor.process(
      content,
      title,
      url,
      format,
      metadata,
      "fast"
    );
    // RSS 结构极为明确，将提取质量设定为最高
    result.quality = 1.0;
    return result;
  }

  private htmlToMarkdown(htmlString: string): string {
    const doc = this.ports.parse(htmlString, "text/html");
    // 复用 Converter 的 HTML 到 Markdown 的转换逻辑
    return this.converter.process(doc.body, "markdown");
  }

  /**
   * 处理文件内容
   */
  private async processFile(
    content: string,
    url: string,
    mimeType: string,
    format: FetchFormat
  ): Promise<FetchResult> {
    let fileName = "unnamed_file";
    try {
      const urlObj = new URL(url);
      const pathname = urlObj.pathname;
      fileName =
        pathname.substring(pathname.lastIndexOf("/") + 1) || "unnamed_file";
    } catch {
      // 忽略 URL 解析错误
    }

    let processedContent = content;
    const title = fileName;

    const lang = mapMimeToLanguage(mimeType);

    // 根据输出格式决定是否包装
    if (format === "text") {
      // text 格式：直接返回原始内容，不做任何包装
      processedContent = content;
    } else if (format === "html") {
      // html 格式：包裹在 <pre> 中
      processedContent = `<pre>${content}</pre>`;
    } else if (format === "json") {
      // json 格式：由后处理器统一处理
      processedContent = content;
    } else {
      // markdown 格式（默认）：根据语言类型进行包装
      if (lang === "md" || lang === "markdown") {
        // Markdown 文件直接输出
        processedContent = content;
      } else if (lang !== "plaintext") {
        // 已知的代码语言，包裹在代码块中
        processedContent = `\`\`\`${lang}\n${content}\n\`\`\``;
      } else {
        // 纯文本直接输出
        processedContent = content;
      }
    }

    // 交给后处理器进行组装
    const result = await this.postprocessor.process(
      processedContent,
      title,
      url,
      format,
      {},
      "fast"
    );
    // 文件内容是原始的，质量设为最高
    result.quality = 1.0;
    return result;
  }
}
