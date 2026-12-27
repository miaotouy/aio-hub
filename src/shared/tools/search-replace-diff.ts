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

import {
  type DiffResult,
  type DiffOptions,
  DiffFuzzyMatchError,
} from "../canvas/diff";

export type SearchReplaceEdit =
  | {
      search: string;
      replace: string;
      startLine?: number;
      replaceAll?: boolean;
      occurrence?: number;
    }
  | { startLine: number; endLine: number; replace: string };

type Candidate = {
  line: number;
  context: string;
  candidate?: number;
  column?: number;
};
type MatchIssue = {
  editIndex: number;
  matchCount: number;
  candidates: Candidate[];
};

export class SearchReplaceError extends Error {
  constructor(
    readonly code:
      | "INVALID_ARGUMENTS"
      | "DIFF_RANGE"
      | "DIFF_NOT_FOUND"
      | "DIFF_AMBIGUOUS"
      | "DIFF_OVERLAP",
    message: string,
    readonly details: MatchIssue & {
      ambiguities?: MatchIssue[];
      conflictingEditIndex?: number;
    }
  ) {
    const { editIndex, matchCount, candidates } = details;
    super(
      [
        `第 ${editIndex} 组：${message}（${matchCount} 处精确命中）`,
        ...(details.ambiguities ?? [{ editIndex, candidates }]).flatMap(
          (group) =>
            group.candidates.map(({ context, candidate, line, column }) =>
              candidate
                ? `第 ${group.editIndex} 组候选 ${candidate}（原文第 ${line} 行，第 ${column} 列）\n${context}`
                : context
            )
        ),
      ].join("\n")
    );
    this.name = "SearchReplaceError";
  }
}

function lowerBound(offsets: number[], target: number): number {
  let low = 0,
    high = offsets.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (offsets[middle] < target) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** Locate all edits in the same snapshot, then splice the original text at those offsets. */
export function applyExactSearchReplaceEdits(
  original: string,
  edits: readonly SearchReplaceEdit[]
) {
  const lineStarts = [0];
  const crlfOffsets: number[] = [];
  const normalized = original.replace(
    /\r\n|\r|\n/g,
    (ending, offset: number) => {
      const normalizedOffset = offset - crlfOffsets.length;
      lineStarts.push(normalizedOffset + 1);
      if (ending === "\r\n") crlfOffsets.push(normalizedOffset);
      return "\n";
    }
  );
  const originalOffset = (offset: number) =>
    offset + lowerBound(crlfOffsets, offset);
  const lineAt = (offset: number) => lowerBound(lineStarts, offset + 1);
  const lineText = (line: number, maxLength: number) => {
    const start = lineStarts[line - 1];
    const end = (lineStarts[line] ?? normalized.length + 1) - 1;
    return normalized.slice(start, Math.min(end, start + maxLength));
  };
  const candidate = (line: number) => ({
    line,
    context: [line - 1, line, line + 1]
      .filter((number) => number >= 1 && number <= lineStarts.length)
      .map((number) => `${number} | ${lineText(number, 180)}`)
      .join("\n"),
  });
  const nearbyLine = (search: string) => {
    const prefix = search.trimStart().split("\n", 1)[0].slice(0, 80);
    let bestLine = 1,
      bestLength = 0;
    for (let line = 1; line <= lineStarts.length; line++) {
      const text = lineText(line, 180).trimStart();
      let length = 0;
      while (length < prefix.length && prefix[length] === text[length])
        length++;
      if (length > bestLength) {
        bestLine = line;
        bestLength = length;
        if (length === prefix.length) break;
      }
    }
    return bestLine;
  };
  const ranges: { start: number; end: number; editIndex: number }[] = [];
  const ambiguities: MatchIssue[] = [];
  const lineCount =
    normalized.length && !normalized.endsWith("\n")
      ? lineStarts.length
      : lineStarts.length - 1;
  const groups = edits.map((edit, index) => {
    const editIndex = index + 1;
    if ("endLine" in edit) {
      const { startLine, endLine, replace } = edit;
      if (
        !Number.isSafeInteger(startLine) ||
        !Number.isSafeInteger(endLine) ||
        startLine < 1 ||
        endLine < startLine ||
        endLine > lineCount
      )
        throw new SearchReplaceError(
          "DIFF_RANGE",
          `原文件共 ${lineCount} 行，请核对第 ${startLine}–${endLine} 行的范围`,
          { editIndex, matchCount: 0, candidates: [] }
        );
      // A line range covers the text, leaving the final delimiter and UTF-8 BOM intact.
      const start =
        startLine === 1 && normalized.startsWith("\uFEFF")
          ? 1
          : lineStarts[startLine - 1];
      const next = lineStarts[endLine];
      const end =
        next === undefined ? normalized.length : next - (replace ? 1 : 0);
      ranges.push({ start, end, editIndex });
      const matchRange: [number, number] = [startLine, endLine];
      return { editIndex, matchCount: 1, duplicateCount: 1, matchRange };
    }
    const { search, startLine, replaceAll, occurrence } = edit;
    const needle = search.replace(/\r\n?/g, "\n");
    if (!needle)
      throw new SearchReplaceError("INVALID_ARGUMENTS", "请填写原文 search", {
        editIndex,
        matchCount: 0,
        candidates: [],
      });
    let duplicateCount = 0,
      matchCount = 0,
      first = -1;
    const candidates: Candidate[] = [];
    const otherLines = new Set<number>();
    for (
      let offset = normalized.indexOf(needle);
      offset !== -1;
      offset = normalized.indexOf(needle, offset + 1)
    ) {
      duplicateCount++;
      const line = lineAt(offset);
      if (startLine !== undefined && line !== startLine) {
        if (otherLines.size < 5) otherLines.add(line);
        continue;
      }
      matchCount++;
      if (occurrence !== undefined && occurrence !== matchCount) continue;
      if (first < 0) first = offset;
      if (!replaceAll && candidates.length < 5)
        candidates.push({
          ...candidate(line),
          candidate: matchCount,
          column: offset - lineStarts[line - 1] + 1,
        });
      if (replaceAll || matchCount === 1 || occurrence !== undefined)
        ranges.push({ start: offset, end: offset + needle.length, editIndex });
    }
    if (first < 0) {
      const fallback = startLine ?? nearbyLine(needle);
      const candidates = otherLines.size
        ? [...otherLines].map(candidate)
        : [candidate(Math.min(fallback, lineStarts.length))];
      throw new SearchReplaceError(
        "DIFF_NOT_FOUND",
        startLine === undefined
          ? "找不到与 search 完全一致的原文，请根据候选行更新 search"
          : `第 ${startLine} 行找不到从该行开始的精确匹配，请核对行号和原文`,
        { editIndex, matchCount, candidates }
      );
    }
    if (matchCount > 1 && !replaceAll && occurrence === undefined)
      ambiguities.push({ editIndex, matchCount, candidates });
    const matchRange: [number, number] = [
      lineAt(first),
      lineAt(first + needle.length),
    ];
    return {
      editIndex,
      matchCount: occurrence === undefined ? matchCount : 1,
      duplicateCount,
      matchRange,
    };
  });
  if (ambiguities.length)
    throw new SearchReplaceError(
      "DIFF_AMBIGUOUS",
      "每组展示前 5 处。可按组选择候选，或指定起始行、补充唯一上下文、用 replaceAll: true 替换全部命中",
      { ...ambiguities[0], ambiguities }
    );
  ranges.sort((a, b) => a.start - b.start);
  for (let index = 1; index < ranges.length; index++) {
    const current = ranges[index];
    const previous = ranges[index - 1];
    if (current.start < previous.end || current.start === previous.start) {
      const failedGroup = Math.max(current.editIndex, previous.editIndex);
      const conflictingEditIndex = Math.min(
        current.editIndex,
        previous.editIndex
      );
      throw new SearchReplaceError(
        "DIFF_OVERLAP",
        failedGroup === conflictingEditIndex
          ? "本组命中范围重叠，请扩大或调整 search"
          : `与第 ${conflictingEditIndex} 组的替换范围重叠，请重读原文第 ${lineAt(current.start)}–${lineAt(Math.min(previous.end, current.end))} 行`,
        {
          editIndex: failedGroup,
          conflictingEditIndex,
          matchCount: groups[failedGroup - 1].matchCount,
          candidates: [candidate(lineAt(current.start))],
        }
      );
    }
  }
  const chunks: string[] = [];
  let cursor = 0;
  for (const { start, end, editIndex } of ranges) {
    const originalStart = originalOffset(start);
    const line = lineAt(start);
    const lineBreak = lineStarts[line] ?? lineStarts[line - 1];
    const ending = lineBreak
      ? original.slice(originalOffset(lineBreak - 1), originalOffset(lineBreak))
      : undefined;
    const replacement = edits[editIndex - 1].replace;
    chunks.push(
      original.slice(cursor, originalStart),
      ending ? replacement.replace(/\r\n|\r|\n/g, ending) : replacement
    );
    cursor = originalOffset(end);
  }
  chunks.push(original.slice(cursor));
  return {
    content: chunks.join(""),
    groups,
    matchCount: ranges.length,
  };
}

/**
 * Bigram Dice Coefficient 实现（纯函数，零依赖）
 * 用于计算两个字符串的相似度
 */
function bigramDice(a: string, b: string): number {
  const s1 = a.trim();
  const s2 = b.trim();
  if (s1 === s2) return 1;
  if (s1.length < 2 || s2.length < 2) {
    return s1 === s2 ? 1 : 0;
  }

  const bigrams1 = new Map<string, number>();
  for (let i = 0; i < s1.length - 1; i++) {
    const bg = s1.substring(i, i + 2);
    bigrams1.set(bg, (bigrams1.get(bg) || 0) + 1);
  }

  let intersection = 0;
  for (let i = 0; i < s2.length - 1; i++) {
    const bg = s2.substring(i, i + 2);
    const count = bigrams1.get(bg);
    if (count && count > 0) {
      intersection++;
      bigrams1.set(bg, count - 1);
    }
  }

  return (2 * intersection) / (s1.length - 1 + s2.length - 1);
}

/**
 * 移除内容中的行号前缀
 */
function stripLineNumbers(content: string): string {
  return content
    .split(/\r?\n/)
    .map((line) => {
      const match = line.match(/^\s*\d+\s*\|\s?(.*)$/);
      return match ? match[1] : line;
    })
    .join("\n");
}

/**
 * 核心 Diff 应用逻辑：应用 Search/Replace 变更
 */
export function applySearchReplaceDiff(
  originalContent: string,
  search: string,
  replace: string,
  options: DiffOptions = {}
): DiffResult {
  const searchStr = stripLineNumbers(search);
  const replaceStr = stripLineNumbers(replace);

  if (searchStr === "") {
    const content =
      originalContent +
      (originalContent.endsWith("\n") ? "" : "\n") +
      replaceStr;
    return {
      content,
      strategy: "exact",
      confidence: 1.0,
      matchRange: [
        originalContent.split(/\r?\n/).length + 1,
        content.split(/\r?\n/).length,
      ],
      duplicateCount: 1,
      warnings: [],
    };
  }

  const resultLines = originalContent.split(/\r?\n/);
  const searchLines = searchStr.split(/\r?\n/);
  const replaceLines = replaceStr.split(/\r?\n/);

  const findBestMatchIndex = (
    indices: number[],
    startLineHint?: number
  ): number => {
    if (indices.length === 0) return -1;
    if (!startLineHint || indices.length === 1) return indices[0];

    const targetIndex = startLineHint - 1;
    return indices.reduce((prev, curr) => {
      return Math.abs(curr - targetIndex) < Math.abs(prev - targetIndex)
        ? curr
        : prev;
    });
  };

  // 1. 尝试简单精确匹配
  const exactIndices: number[] = [];
  const exactOffsets: number[] = [];
  let lastExactIndex = originalContent.indexOf(searchStr);
  while (lastExactIndex !== -1) {
    const lineIndex =
      originalContent.substring(0, lastExactIndex).split(/\r?\n/).length - 1;
    exactIndices.push(lineIndex);
    exactOffsets.push(lastExactIndex);
    lastExactIndex = originalContent.indexOf(searchStr, lastExactIndex + 1);
  }

  if (exactIndices.length > 0) {
    const matchedIndex = findBestMatchIndex(exactIndices, options.startLine);
    const offset = exactOffsets[exactIndices.indexOf(matchedIndex)];
    const before = originalContent.slice(0, offset);
    const after = originalContent.slice(offset + searchStr.length);
    const warnings: string[] = [];

    if (exactIndices.length > 1) {
      if (options.startLine) {
        warnings.push(
          `匹配到 ${exactIndices.length} 处，已根据行号提示选择第 ${matchedIndex + 1} 行的匹配`
        );
      } else {
        warnings.push(
          `匹配到 ${exactIndices.length} 处，已替换第一处。建议提供 startLine 参数或更精确的上下文以消歧义`
        );
      }
    }

    return {
      content: before + replaceStr + after,
      strategy: "exact",
      confidence: 1.0,
      matchRange: [matchedIndex + 1, matchedIndex + searchLines.length],
      duplicateCount: exactIndices.length,
      warnings,
    };
  }

  // 2. 尝试行匹配（处理缩进和末尾空格）
  const tryLineMatch = (strategy: "trimEnd" | "trim"): DiffResult | null => {
    const indices: number[] = [];
    const processLine = (l: string) =>
      strategy === "trim" ? l.trim() : l.trimEnd();
    const processedSearchLines = searchLines.map(processLine);

    for (
      let j = 0;
      j <= resultLines.length - processedSearchLines.length;
      j++
    ) {
      let match = true;
      for (let k = 0; k < processedSearchLines.length; k++) {
        if (processLine(resultLines[j + k]) !== processedSearchLines[k]) {
          match = false;
          break;
        }
      }
      if (match) {
        indices.push(j);
      }
    }

    if (indices.length > 0) {
      const matchedIndex = findBestMatchIndex(indices, options.startLine);
      const before = resultLines.slice(0, matchedIndex);
      const after = resultLines.slice(matchedIndex + searchLines.length);

      // 尝试保持原始缩进
      const originalIndentation =
        resultLines[matchedIndex].match(/^\s*/)?.[0] || "";
      const searchFirstLineIndentation =
        searchLines[0].match(/^\s*/)?.[0] || "";

      const fixedReplaceLines = replaceLines.map((line) => {
        if (line.startsWith(searchFirstLineIndentation)) {
          return (
            originalIndentation +
            line.substring(searchFirstLineIndentation.length)
          );
        }
        return line;
      });

      const warnings: string[] = [];
      if (indices.length > 1) {
        if (options.startLine) {
          warnings.push(
            `匹配到 ${indices.length} 处，已根据行号提示选择第 ${matchedIndex + 1} 行的匹配`
          );
        } else {
          warnings.push(
            `匹配到 ${indices.length} 处，已替换第一处。建议提供 startLine 参数或更精确的上下文以消歧义`
          );
        }
      }

      return {
        content: [...before, ...fixedReplaceLines, ...after].join("\n"),
        strategy,
        confidence: 1.0,
        matchRange: [matchedIndex + 1, matchedIndex + searchLines.length],
        duplicateCount: indices.length,
        warnings,
      };
    }
    return null;
  };

  const trimEndResult = tryLineMatch("trimEnd");
  if (trimEndResult) return trimEndResult;

  const trimResult = tryLineMatch("trim");
  if (trimResult) return trimResult;

  // 3. 尝试模糊匹配 (Fuzzy Match)
  const fuzzyThreshold = 0.85;
  const candidateThreshold = 0.75;
  let bestScore = -1;
  let bestIndex = -1;
  const candidateMatches: Array<{ index: number; score: number }> = [];

  for (let j = 0; j <= resultLines.length - searchLines.length; j++) {
    let totalScore = 0;
    for (let k = 0; k < searchLines.length; k++) {
      const score = bigramDice(resultLines[j + k], searchLines[k]);
      // 首尾行加权
      const weight = k === 0 || k === searchLines.length - 1 ? 1.2 : 1.0;
      totalScore += score * weight;
    }
    const averageScore =
      totalScore / (searchLines.length + (searchLines.length > 1 ? 0.4 : 0));

    if (averageScore >= candidateThreshold) {
      candidateMatches.push({ index: j, score: averageScore });
    }

    if (averageScore > bestScore) {
      bestScore = averageScore;
      bestIndex = j;
    }
  }

  if (bestScore >= fuzzyThreshold) {
    const matchedIndex = findBestMatchIndex(
      candidateMatches
        .filter((m) => m.score >= fuzzyThreshold)
        .map((m) => m.index),
      options.startLine
    );
    const actualBestIndex = matchedIndex !== -1 ? matchedIndex : bestIndex;
    const actualBestScore =
      matchedIndex !== -1
        ? candidateMatches.find((m) => m.index === matchedIndex)!.score
        : bestScore;

    const before = resultLines.slice(0, actualBestIndex);
    const after = resultLines.slice(actualBestIndex + searchLines.length);

    const warnings: string[] = [
      `模糊匹配成功 (置信度: ${(actualBestScore * 100).toFixed(0)}%)`,
    ];

    const duplicateCount = candidateMatches.filter(
      (m) => m.score >= fuzzyThreshold
    ).length;
    if (duplicateCount > 1) {
      warnings.push(`检测到 ${duplicateCount} 处相似片段，已根据策略选择其一`);
    }

    return {
      content: [...before, ...replaceLines, ...after].join("\n"),
      strategy: "fuzzy",
      confidence: actualBestScore,
      matchRange: [actualBestIndex + 1, actualBestIndex + searchLines.length],
      duplicateCount,
      warnings,
    };
  }

  // 4. 匹配失败，处理候选提示
  if (bestScore >= candidateThreshold) {
    const preview = resultLines
      .slice(bestIndex, bestIndex + 5)
      .map((line, i) => `${bestIndex + i + 1} | ${line}`)
      .join("\n");

    throw new DiffFuzzyMatchError({
      confidence: bestScore,
      lineRange: [bestIndex + 1, bestIndex + searchLines.length],
      preview,
    });
  }

  // 完全匹配失败
  const context = searchLines.slice(0, 3).join("\n");
  throw new Error(
    `无法匹配代码块。未找到以下内容（前几行）：\n${context}\n请确保 search 部分与文件内容逻辑一致。`
  );
}
