// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { formatBytes } from "../../utils/fileUtils";
import { formatDateTime } from "../../utils/time";
import type {
  FileContentMatch,
  FileEntry,
  FileOperationResult,
  FileSearchHit,
} from "./types";

const cell = (value: string) =>
  value.replace(/\|/g, "\\|").replace(/\r\n|\r|\n/g, " ↵ ");
const size = (bytes: unknown) =>
  typeof bytes === "number" && Number.isFinite(bytes) && bytes >= 0
    ? formatBytes(bytes)
    : "未知";
const date = (seconds: unknown) =>
  typeof seconds === "number" &&
  Number.isFinite(seconds) &&
  Number.isFinite(new Date(seconds * 1000).getTime())
    ? formatDateTime(seconds * 1000, "yyyy-MM-dd HH:mm:ss")
    : "未知";

/** Preserve the domain result and add the text consumed by local and distributed agents. */
export function presentFileOperationResult(
  result: FileOperationResult,
  context: { directoryPath?: string } = {}
): FileOperationResult {
  const data = result.data;
  const lines = [
    result.success ? result.message : "操作失败：" + result.message,
  ];
  if (result.success && data) {
    if (typeof data.contentHash === "string")
      lines.push("文件版本（contentHash）：" + data.contentHash);
    if (typeof data.content === "string") {
      if (typeof data.size === "number")
        lines.push("文件大小：" + size(data.size));
      if (typeof data.pageCount === "number")
        lines.push("总页数：" + data.pageCount);
      if (data.lineRange) {
        const range = data.lineRange;
        lines.push(
          range.returnedLines
            ? "行范围：" +
                range.startLine +
                "–" +
                range.endLine +
                " / 共 " +
                range.totalLines +
                " 行"
            : "所选行范围为空 / 共 " + range.totalLines + " 行"
        );
      }
      if (typeof data.nextOffset === "number")
        lines.push(
          `正文已分段。续读时保留原行范围，传入 offset: ${data.nextOffset}。`
        );
      // File text stays literal, including whitespace, quotes and its original line endings.
      return {
        ...result,
        content: [
          { type: "text", text: lines.join("\n") + "\n\n" + data.content },
        ],
      };
    }
    if (Array.isArray(data.entries)) {
      if (!data.entries.length) lines.push("目录为空。");
      else
        lines.push(
          "",
          "| 名称 | 类型 | 大小 | 修改时间 |",
          "| --- | --- | --- | --- |",
          ...data.entries.map(
            (entry: FileEntry) =>
              "| " +
              cell(entry.name) +
              " | " +
              (entry.isDirectory ? "目录" : "文件") +
              " | " +
              (entry.isDirectory ? "—" : size(entry.size)) +
              " | " +
              date(entry.modified) +
              " |"
          )
        );
    } else if (Array.isArray(data.matches)) {
      lines.push("搜索目录：" + data.directoryPath);
      if (!data.matches.length) lines.push("未找到匹配行。");
      else
        lines.push(
          "",
          "| 路径 | 行号 | 匹配片段 |",
          "| --- | --- | --- |",
          ...data.matches.map(
            (hit: FileContentMatch) =>
              `| ${cell(hit.relativePath)} | ${hit.lineNumber} | ${cell(hit.snippet)} |`
          )
        );
    } else if (Array.isArray(data.hits)) {
      const directoryPath =
        typeof data.directoryPath === "string"
          ? data.directoryPath
          : context.directoryPath;
      if (directoryPath) lines.push("搜索目录：" + directoryPath);
      if (!data.hits.length) lines.push("未找到匹配项。");
      else
        lines.push(
          "",
          "| 路径 | 类型 | 大小 |",
          "| --- | --- | --- |",
          ...data.hits.map(
            (hit: FileSearchHit) =>
              "| " +
              cell(hit.relativePath) +
              " | " +
              (hit.isDir ? "目录" : "文件") +
              " | " +
              (hit.isDir ? "—" : size(hit.size)) +
              " |"
          )
        );
      if (data.truncated === true)
        lines.push(
          "",
          `已返回前 ${data.hits.length} 项，还有更多匹配。可缩小搜索范围，或提高 maxResults。`
        );
    } else if (data.metadata) {
      const metadata = data.metadata;
      lines.push("类型：" + (metadata.isDir ? "目录" : "文件"));
      if (!metadata.isDir) lines.push("大小：" + size(metadata.size));
      lines.push(
        "修改时间：" + date(metadata.modified),
        "创建时间：" + date(metadata.created)
      );
    } else if (typeof data.exists === "boolean") {
      lines.push(data.exists ? "路径存在。" : "路径不存在。");
    } else if (data.mimeType) {
      lines.push("媒体类型：" + data.mimeType, "大小：" + size(data.size));
      if (typeof data.path === "string") lines.push("路径：" + data.path);
    } else if (
      typeof data.sourcePath === "string" &&
      typeof data.targetPath === "string"
    ) {
      if (
        !result.message.includes(data.sourcePath) ||
        !result.message.includes(data.targetPath)
      )
        lines.push(
          "源路径：" + data.sourcePath,
          "目标路径：" + data.targetPath
        );
    } else if (
      typeof data.path === "string" &&
      !result.message.includes(data.path)
    ) {
      lines.push("路径：" + data.path);
    }
    if (
      Array.isArray(data.matchRange) &&
      typeof data.matchRange[0] === "number" &&
      typeof data.matchRange[1] === "number"
    ) {
      const [start, end] = data.matchRange;
      lines.push(
        `修改前的匹配行：${start === end ? start : `${start}–${end}`}`
      );
    }
    if (Array.isArray(data.warnings) && data.warnings.length) {
      lines.push(
        "",
        "注意：",
        ...data.warnings.map((warning: string) => "- " + warning)
      );
    }
  }
  return { ...result, content: [{ type: "text", text: lines.join("\n") }] };
}
