// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs";
import path from "node:path";
import { createModuleLogger } from "../logging";
import type { PipelineContext } from "../../shared/chat/pipeline/types";

const logger = createModuleLogger("backend/chat/diagnostics");
const MAX_BYTES = 2 * 1024 * 1024;

function diagnosticText(value: string, limit: number) {
  return value
    .slice(0, limit)
    .replace(
      /data:[\w.+/-]+(?:;[\w=.+-]+)*;base64,[A-Za-z0-9+/=_-]*/gi,
      "[media omitted]"
    )
    .replace(/Bearer\s+[^\s"',;]+/gi, "Bearer [redacted]")
    .replace(
      /((?:api[-_]?key|token|password|secret)\s*[=:]\s*)[^\s"',;]+/gi,
      "$1[redacted]"
    );
}

function diagnosticError(error: unknown, depth = 0): unknown {
  if (depth >= 4) return "[cause truncated]";
  if (!(error instanceof Error)) return diagnosticText(String(error), 2000);
  const cause = (error as Error & { cause?: unknown }).cause;
  return {
    name: error.name,
    message: diagnosticText(error.message, 2000),
    stack: error.stack ? diagnosticText(error.stack, 6000) : undefined,
    code: "code" in error ? String(error.code) : undefined,
    cause: cause === undefined ? undefined : diagnosticError(cause, depth + 1),
  };
}

/** Small, synchronous failure records survive both desktop hosts dropping stderr. */
export class ChatContextDiagnostics {
  private readonly file: string;
  constructor(root: string) {
    this.file = path.join(root, "logs/chat-context.log");
  }
  record(
    context: PipelineContext,
    event: PipelineContext["logs"][number],
    error?: unknown
  ) {
    try {
      const line =
        JSON.stringify(
          {
            timestamp: new Date().toISOString(),
            sessionId: context.index.id,
            agentId: context.agentConfig.id,
            profileId: context.agentConfig.profileId,
            modelId: context.agentConfig.modelId,
            processorId: event.processorId,
            level: event.level,
            message: diagnosticText(event.message, 2000),
            details: event.details,
            error: error === undefined ? undefined : diagnosticError(error),
          },
          (_key, value) =>
            typeof value === "string" ? diagnosticText(value, 8000) : value
        ) + "\n";
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const size = fs.existsSync(this.file) ? fs.statSync(this.file).size : 0;
      if (size + Buffer.byteLength(line) > MAX_BYTES) {
        fs.rmSync(this.file + ".1", { force: true });
        if (size) fs.renameSync(this.file, this.file + ".1");
      }
      fs.appendFileSync(this.file, line, "utf8");
    } catch (error) {
      // A diagnostic write never changes whether the user's request succeeds.
      logger.warn("上下文诊断日志写入失败", error);
    }
  }
}
