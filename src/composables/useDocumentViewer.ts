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

import { ref, watch, computed } from "vue";
import { invoke } from "@/platform/native/core";
import { useAssetManager } from "@/composables/useAssetManager";
import { detectMimeTypeFromBuffer } from "@/utils/fileTypeDetector";
import {
  DOC_MIME,
  DOCX_MIME,
  isDocMime,
  isDocxMime,
  inferOpenDocumentTextMime,
  isOpenDocumentTextMime,
} from "@/utils/document-types";
import { isWpsAssetLike, isWpsDocxContainer, WPS_MIME } from "@/utils/wps";
import { smartDecode } from "@/utils/encoding";
import { mapMimeToLanguage } from "@/utils/mimeToLanguage";
import { createModuleLogger } from "@/utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";

const logger = createModuleLogger("useDocumentViewer");
const errorHandler = createModuleErrorHandler("useDocumentViewer");

async function docxToHtml(buffer: Uint8Array) {
  const parser = await import("@/utils/docxParser");
  return parser.docxToHtml(buffer);
}

function isAbsolutePath(filePath: string): boolean {
  return (
    /^[a-zA-Z]:[\\/]/.test(filePath) ||
    filePath.startsWith("\\\\") ||
    filePath.startsWith("/")
  );
}

export interface UseDocumentViewerOptions {
  content?: string | Uint8Array;
  filePath?: string;
  fileName?: string;
  fileTypeHint?: string;
}

export function useDocumentViewer(options: UseDocumentViewerOptions) {
  const isLoading = ref(false);
  const error = ref<string | null>(null);
  const rawContent = ref<Uint8Array | null>(null);
  const decodedContent = ref<string | null>(null);
  const mimeType = ref<string | null>(null);
  const language = ref<string | null>(null);
  const isConvertedWordDocument = ref(false);

  const { getAssetBinary } = useAssetManager();

  const isTextContent = computed(() => {
    if (!mimeType.value) return false;
    // 对基于文本的内容进行更健壮的检查
    return (
      mimeType.value.startsWith("text/") ||
      mimeType.value.includes("json") ||
      mimeType.value.includes("xml") ||
      mimeType.value.includes("javascript") ||
      mimeType.value.includes("typescript") ||
      mimeType.value.includes("x-vue") ||
      mimeType.value.includes("x-yaml")
    );
  });

  const isMarkdown = computed(() => mimeType.value === "text/markdown");

  const isHtml = computed(() => mimeType.value === "text/html");

  const isPdf = computed(() => mimeType.value === "application/pdf");

  const isDocx = computed(() => isDocxMime(mimeType.value));

  const isOpenDocument = computed(() => isOpenDocumentTextMime(mimeType.value));
  const isRichDocument = computed(
    () => isDocx.value || isOpenDocument.value || isConvertedWordDocument.value
  );

  /**
   * 检查 HTML 内容是否可能是一个简单的、可渲染的 HTML 文件，
   * 而不是需要编译的 Vue 组件或其他模板。
   */
  const isRenderableHtml = computed(() => {
    if (!isHtml.value || !decodedContent.value) {
      return false;
    }
    // 使用更保守的正则表达式来检测明确的、需要编译的模板语法。
    // 这避免了因规则过于宽泛而导致对纯 HTML（如生成的报告）的错误拦截。
    const nonRenderablePattern = new RegExp(
      [
        "<script\\s+setup", // 明确的 Vue 3 <script setup>
        "\\s(v-[\\w-]+|@[\\w-]+)=", // 明确的 Vue 指令 (v-if, @click)，确保是作为属性
        "\\{\\{", // Vue 插值语法的起始部分
        "<script[^>]*src\\s*=\\s*[\"'][^\"']+\\.tsx?", // 加载 TypeScript 的脚本
      ].join("|")
    );
    return !nonRenderablePattern.test(decodedContent.value);
  });

  let loadRevision = 0;
  async function loadDocument() {
    const revision = ++loadRevision;
    const source = { ...options };
    isLoading.value = true;
    error.value = null;
    rawContent.value = null;
    decodedContent.value = null;
    mimeType.value = null;
    language.value = null;
    isConvertedWordDocument.value = false;

    try {
      const hint =
        source.fileTypeHint ||
        source.fileName ||
        source.filePath?.split(/[\\/]/).pop();
      let buffer: Uint8Array | null = null;

      if (typeof source.content === "string") {
        // 如果内容是字符串，直接使用，并编码以获取原始数据和MIME类型
        // 规范化换行符：Windows CRLF → LF，避免 \r 残留破坏 Markdown 解析器
        decodedContent.value = source.content
          .replace(/\r\n/g, "\n")
          .replace(/\r/g, "\n");
        buffer = new TextEncoder().encode(source.content);
        rawContent.value = buffer;

        const textMime = await detectMimeTypeFromBuffer(buffer, hint);
        if (revision !== loadRevision) return;
        mimeType.value = textMime;
        language.value = mapMimeToLanguage(mimeType.value) || "plaintext";

        if (buffer.length === 0) {
          error.value = null;
          return;
        }
      } else if (source.content instanceof Uint8Array) {
        // 如果内容是二进制数组
        buffer = source.content;
      } else if (source.filePath) {
        // 如果提供的是待导入附件的绝对路径，直接读取原始文件；
        // 已入库资产仍使用资产管理器的相对路径读取。
        if (isAbsolutePath(source.filePath)) {
          const bytes = await invoke<number[]>("read_file_binary", {
            path: source.filePath,
          });
          buffer = new Uint8Array(bytes);
        } else {
          const arrayBuffer = await getAssetBinary(source.filePath);
          buffer = new Uint8Array(arrayBuffer);
        }
      }

      if (!buffer) {
        // 检查是否在字符串路径中已处理
        if (typeof source.content !== "string") {
          decodedContent.value = "";
        }
        return;
      }

      if (revision !== loadRevision) return;
      rawContent.value = buffer;

      // 优雅地处理空文件
      if (buffer.length === 0) {
        mimeType.value = "text/plain";
        language.value = "plaintext";
        decodedContent.value = "";
        error.value = null;
        return;
      }

      if (
        isWpsAssetLike({
          name: source.fileName,
          mimeType: source.fileTypeHint,
        }) ||
        isWpsAssetLike({ name: source.filePath })
      ) {
        mimeType.value = WPS_MIME;
        let previewBuffer = buffer;
        const directDocx = await isWpsDocxContainer(buffer);
        if (revision !== loadRevision) return;
        if (directDocx) {
          mimeType.value = DOCX_MIME;
        } else {
          if (!source.filePath) {
            throw new Error(
              "WPS 二进制文档需要本机转换，请从本地文件导入，并在资产管理器的文档转换设置中配置转换程序。"
            );
          }
          const convertedPath = await invoke<string | null>(
            "convert_legacy_document",
            { path: source.filePath }
          );
          if (!convertedPath) {
            throw new Error(
              "当前 WPS 格式暂时无法转换，请用 WPS 另存为 DOCX 后打开。"
            );
          }
          const bytes = await invoke<number[]>("read_file_binary", {
            path: convertedPath,
          });
          previewBuffer = new Uint8Array(bytes);
        }
        const html = await docxToHtml(previewBuffer);
        if (revision !== loadRevision) return;
        decodedContent.value = html;
        isConvertedWordDocument.value = true;
        language.value = "html";
        return;
      }

      let detectedMime: string;
      // 优先基于文件扩展名 / MIME 提示判断特殊文档，避免 OOXML 被嗅探成 zip。
      const openDocumentMime =
        inferOpenDocumentTextMime(source.fileTypeHint) ||
        inferOpenDocumentTextMime(source.fileName) ||
        inferOpenDocumentTextMime(source.filePath);
      if (openDocumentMime) {
        detectedMime = openDocumentMime;
      } else if (
        isDocxMime(source.fileTypeHint) ||
        source.fileName?.toLowerCase().endsWith(".docx")
      ) {
        detectedMime = DOCX_MIME;
        logger.debug("Forced docx mode", { fileName: source.fileName });
      } else if (
        isDocMime(source.fileTypeHint) ||
        source.fileName?.toLowerCase().endsWith(".doc")
      ) {
        detectedMime = DOC_MIME;
        logger.debug("Forced doc mode", { fileName: source.fileName });
      } else if (
        source.fileName?.toLowerCase().endsWith(".md") ||
        source.fileName?.toLowerCase().endsWith(".markdown")
      ) {
        detectedMime = "text/markdown";
        logger.debug("Forced markdown mode", { fileName: source.fileName });
      } else {
        detectedMime = await detectMimeTypeFromBuffer(buffer, hint);
      }
      if (revision !== loadRevision) return;
      mimeType.value = detectedMime;

      const detectedLanguage =
        isDocxMime(detectedMime) || isOpenDocumentTextMime(detectedMime)
          ? "html"
          : mapMimeToLanguage(detectedMime) || "plaintext";
      language.value = detectedLanguage;

      logger.debug("Document details", {
        mime: detectedMime,
        lang: detectedLanguage,
        hint,
      });

      if (isDocxMime(detectedMime)) {
        const html = await docxToHtml(buffer);
        if (revision !== loadRevision) return;
        decodedContent.value = html;
        mimeType.value = DOCX_MIME;
        language.value = "html";
        return;
      }

      if (isOpenDocumentTextMime(detectedMime)) {
        const { openDocumentToHtml } =
          await import("@/utils/openDocumentParser");
        const html = await openDocumentToHtml(buffer);
        if (revision !== loadRevision) return;
        decodedContent.value = html;
        return;
      }

      // 只有在 decodedContent 尚未被设置时才解码
      if (
        decodedContent.value === null &&
        (isTextContent.value || detectedMime === "application/octet-stream")
      ) {
        // 规范化换行符：Windows CRLF → LF，避免 \r 残留破坏 Markdown 解析器
        const decoded = smartDecode(buffer);
        decodedContent.value = decoded
          .replace(/\r\n/g, "\n")
          .replace(/\r/g, "\n");
      }
    } catch (e: any) {
      if (revision !== loadRevision) return;
      logger.debug("Error details", {
        type: typeof e,
        isError: e instanceof Error,
        raw: e,
      });
      // --- 错误信息提取 ---
      let errorMessage: string;
      if (e instanceof Error) {
        // 对于标准的 Error 对象，优先使用 message
        // 对于 EndOfStreamError 这类自定义错误，e.message 可能是 "End-Of-Stream"，这是有用的信息
        errorMessage = e.message || "发生未知错误。";
      } else if (typeof e === "string" && e) {
        errorMessage = e;
      } else if (e && typeof e === "object" && "message" in e) {
        // 捕获一些非标准 Error 对象，但包含 message 属性的情况
        errorMessage = String(e.message);
      } else {
        // 对于其他未知类型，尝试转换为字符串
        const rawString = String(e);
        // 避免显示无意义的 "[object Object]"
        errorMessage =
          rawString === "[object Object]" ? "发生未知错误。" : rawString;
      }

      // 避免显示空的 "{}", "[]" 或 "null"
      if (!errorMessage || ["{}", "[]", "null"].includes(errorMessage.trim())) {
        errorMessage = "发生未知错误。";
      }

      error.value = errorMessage;
      // 由于已经手动设置了 error.value，这里可以选择静默处理
      errorHandler.handle(e, {
        userMessage: "加载文档失败",
        showToUser: false,
      });
    } finally {
      if (revision === loadRevision) isLoading.value = false;
    }
  }

  watch(
    () => [
      options.content,
      options.filePath,
      options.fileName,
      options.fileTypeHint,
    ],
    loadDocument,
    { immediate: true, deep: true }
  );

  return {
    isLoading,
    error,
    rawContent,
    decodedContent,
    mimeType,
    language,
    isTextContent,
    isMarkdown,
    isHtml,
    isPdf,
    isDocx,
    isOpenDocument,
    isRichDocument,
    isRenderableHtml,
    loadDocument,
  };
}
