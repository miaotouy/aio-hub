// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import type { Stats } from "node:fs";
import { randomUUID } from "node:crypto";
import JSZip from "jszip";
import {
  absoluteFilePath,
  canonicalPath,
} from "../../background-runtime/host/application-files";
import {
  FileSecurity,
  withinPath,
} from "../../background-runtime/host/file-security";
import { isEntityId } from "../../shared/runtime/entity-id";
import {
  QUICK_ACTION_TRANSFER_TOOL,
  QUICK_ACTION_IMPORT_MAX_BYTES,
  type QuickActionExportCommand,
} from "../../shared/runtime/quick-action-transfers";
import type { QuickActionSet } from "../../shared/quick-actions/types";
import { quickActionExportName } from "../../shared/runtime/quick-action-transfers";
import { publishFile } from "../file-operator/transfer";
import type { FileReplacementJournals } from "../file-operator/transfer-journal";
import {
  ToolRuntimeError,
  ToolRecoveryError,
  assertArguments,
  type ToolCallContext,
  type ToolService,
  type ToolMethod,
} from "../tools/types";
import type { QuickActionRepository } from "./repository";
const MAX_EXPORT = 64 * 1024 * 1024;
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const version = (s: Stats) =>
  JSON.stringify([s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs]);
const identity = (s: Stats) => JSON.stringify([s.dev, s.ino]);
function invalid(message: string): never {
  throw new ToolRuntimeError("QUICK_ACTION_TRANSFER_INVALID", message);
}
function parseImport(
  text: string,
  filename: string,
  id: string
): QuickActionSet {
  if (Buffer.byteLength(text) > QUICK_ACTION_IMPORT_MAX_BYTES)
    invalid("快捷操作导入文件需在 8 MiB 以内，请整理后重试");
  let value: unknown;
  try {
    value = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    invalid("快捷操作 JSON 无法解析，请检查文件内容");
  }
  if (!record(value)) invalid("请选择有效的快捷操作组 JSON 文件");
  const fallback =
    filename
      .replace(/\\/g, "/")
      .split("/")
      .pop()!
      .replace(/\.[^/.]+$/, "") || "未命名快捷操作组";
  const name = value.name || fallback;
  if (typeof name !== "string" || !name.trim())
    invalid("快捷操作组名称需要文本");
  const base = { id, name, updatedAt: new Date().toISOString() };
  if (Array.isArray(value.qrList)) {
    if (value.qrList.length > 10000)
      invalid("单个快捷操作组最多支持 10000 个操作");
    const actions = value.qrList.map((qr: unknown) => {
      if (!record(qr)) invalid("酒馆快捷回复条目无效，请检查原文件");
      return {
        id: "qa-item-" + randomUUID(),
        label: qr.label || qr.title || "未命名操作",
        content: qr.message || "",
        autoSend: !qr.preventAutoExecute,
        description: qr.title || "",
      };
    });
    return {
      ...base,
      actions,
      isEnabled: true,
      description: "从酒馆导入: " + name,
    } as unknown as QuickActionSet;
  }
  if (!Array.isArray(value.actions))
    invalid("快捷操作文件缺少操作列表，请选择 AIO 或酒馆快捷回复文件");
  const imported: Record<string, unknown> = {
    ...value,
    ...base,
    actions: value.actions,
    isEnabled: value.isEnabled ?? true,
  };
  delete imported.repositoryRevision;
  return imported as unknown as QuickActionSet;
}
function exportCommand(value: unknown): QuickActionExportCommand {
  assertArguments(value);
  if (
    Object.keys(value).some(
      (k) => !["sets", "destination", "format"].includes(k)
    ) ||
    !Array.isArray(value.sets) ||
    !value.sets.length ||
    value.sets.length > 4096 ||
    !["json", "zip"].includes(String(value.format)) ||
    (value.format === "json" && value.sets.length !== 1) ||
    typeof value.destination !== "string" ||
    value.destination.length > 4096
  )
    invalid("请选择有效的快捷操作组和导出路径");
  const ids = new Set<string>();
  for (const set of value.sets) {
    if (
      !record(set) ||
      Object.keys(set).some((k) => !["id", "expectedRevision"].includes(k)) ||
      !isEntityId(set.id) ||
      ids.has(set.id) ||
      typeof set.expectedRevision !== "string" ||
      !/^[a-f0-9-]{36}$/.test(set.expectedRevision)
    )
      invalid("快捷操作组版本无效，请重新加载后导出");
    ids.add(set.id);
  }
  absoluteFilePath(value.destination);
  return value as unknown as QuickActionExportCommand;
}
/** Accepted transfers outlive their observing window and share the ordinary repository and file journals. */
export class QuickActionTransfers {
  private active = 0;
  private closing = false;
  constructor(
    private root: string,
    private repository: QuickActionRepository,
    private journals: FileReplacementJournals,
    private importReader: ToolService
  ) {}
  private async import(value: unknown, context: ToolCallContext) {
    assertArguments(value);
    let text: string, filename: string;
    if (typeof value.path === "string" && Object.keys(value).length === 1) {
      absoluteFilePath(value.path);
      const reader = this.importReader.methods.find(
        (m) => m.metadata.name === "read_file"
      )!;
      const response = await reader.invoke({ path: value.path }, context);
      if (
        !record(response) ||
        !record(response.data) ||
        typeof response.data.content !== "string"
      )
        invalid("请选择快捷操作 JSON 文本文件");
      text = response.data.content;
      filename = value.path;
    } else {
      if (
        Object.keys(value).some((k) => !["text", "filename"].includes(k)) ||
        typeof value.text !== "string" ||
        typeof value.filename !== "string" ||
        value.filename.length > 4096
      )
        invalid("请选择快捷操作 JSON 文件后重试");
      text = value.text;
      filename = value.filename;
    }
    context.signal.throwIfAborted();
    context.reportProgress("正在解析快捷操作组", 0.2);
    const document = parseImport(text, filename, "qa-" + context.taskId);
    context.signal.throwIfAborted();
    context.reportProgress("正在保存快捷操作组", 0.6);
    const receipt = await this.repository.mutate({
      operationId: context.taskId,
      upserts: [{ expectedRevision: null, set: document }],
      deletes: [],
    });
    const result = {
      id: document.id,
      name: document.name,
      revision: receipt.sets[0].revision!,
    };
    if (context.signal.aborted)
      throw new ToolRecoveryError(
        "QUICK_ACTION_IMPORT_SAVED",
        "快捷操作组已保存，请重新加载列表查看导入结果",
        result
      );
    return result;
  }
  private async export(
    command: QuickActionExportCommand,
    context: ToolCallContext
  ) {
    const destination = absoluteFilePath(command.destination),
      directory = path.dirname(destination);
    const appRoot = await canonicalPath(this.root);
    const direct = async (name: string) => {
      if (path.relative(name, await canonicalPath(name)))
        invalid("导出路径包含重定向链接，请重新选择路径");
      if (withinPath(name, appRoot))
        invalid("请选择应用数据目录以外的导出路径");
    };
    await direct(directory);
    await direct(destination);
    const parent = await fs.lstat(directory);
    if (!parent.isDirectory() || parent.isSymbolicLink())
      invalid("请选择已有的导出目录");
    const guard = async (paths: string[] = []) => {
      context.signal.throwIfAborted();
      await direct(directory);
      const current = await fs.lstat(directory);
      if (!current.isDirectory() || identity(current) !== identity(parent))
        invalid("导出目录已变化，请重新选择目录");
      for (const name of paths) {
        if (!withinPath(name, directory)) invalid("导出路径超出选择目录");
        await direct(name);
      }
    };
    const initial = await fs
      .lstat(destination)
      .catch((e: NodeJS.ErrnoException) => {
        if (e.code !== "ENOENT") throw e;
        return undefined;
      });
    if (initial && !initial.isFile()) invalid("请选择普通文件作为导出目标");
    const saved = await this.repository.read();
    const byId = new Map(saved.sets.map((set) => [set.id, set]));
    const sets = command.sets.map((selected) => {
      const set = byId.get(selected.id);
      if (!set || set.repositoryRevision !== selected.expectedRevision)
        throw new ToolRuntimeError(
          "QUICK_ACTION_CONFLICT",
          "快捷操作组已更新，请重新加载后导出"
        );
      return set;
    });
    const zip = new JSZip(),
      names = new Set<string>();
    let total = 0,
      body = "";
    for (const [index, set] of sets.entries()) {
      context.signal.throwIfAborted();
      const { repositoryRevision: _revision, ...portable } = set;
      body = JSON.stringify(portable, null, 2);
      total += Buffer.byteLength(body);
      if (total > MAX_EXPORT)
        invalid("导出内容超过 64 MiB，请分批导出或整理操作组");
      const base = quickActionExportName(set.name);
      let name = base + ".json",
        suffix = 1;
      while (names.has(name.toLowerCase()))
        name = base + " (" + ++suffix + ").json";
      names.add(name.toLowerCase());
      if (command.format === "zip") zip.file(name, body);
      context.reportProgress(
        "正在整理快捷操作组",
        ((index + 1) / sets.length) * 0.5
      );
      if (index % 32 === 0)
        await new Promise((resolve) => setTimeout(resolve, 0));
    }
    const bytes =
      command.format === "json"
        ? Buffer.from(body)
        : await zip.generateAsync(
            { type: "uint8array", compression: "DEFLATE" },
            (progress) => {
              context.signal.throwIfAborted();
              context.reportProgress(
                "正在打包快捷操作组",
                0.5 + (progress.percent / 100) * 0.4
              );
            }
          );
    if (bytes.byteLength > MAX_EXPORT)
      invalid("导出文件超过 64 MiB，请分批导出");
    await publishFile(
      "write_file",
      destination,
      bytes,
      initial ? version(initial) : null,
      {
        guard,
        security: new FileSecurity({
          sandboxMode: "whitelist",
          allowedDirectories: [directory],
          blackListRules: [],
          maxFileSize: MAX_EXPORT,
        }),
      },
      context,
      this.journals
    );
    return { count: sets.length, path: destination };
  }
  tool(): ToolService {
    return {
      id: QUICK_ACTION_TRANSFER_TOOL,
      name: "快捷操作导入导出",
      initialize: () => {
        this.closing = false;
      },
      dispose: async () => {
        this.closing = true;
        await this.importReader.dispose?.();
      },
      methods: (["import", "export"] as const).map<ToolMethod>((method) => ({
        timeoutMs: null,
        completionBound: true,
        summarizeRequest: () => null,
        metadata: {
          name: method,
          displayName:
            method === "import" ? "导入快捷操作组" : "导出快捷操作组",
          parameters: [],
          returnType: "object",
          agentCallable: false,
        },
        invoke: async (value, context) => {
          if (this.closing || this.active >= 2)
            throw new ToolRuntimeError(
              "QUICK_ACTION_TRANSFER_BUSY",
              "正在处理的快捷操作文件较多，请稍后重试"
            );
          this.active++;
          try {
            return method === "import"
              ? await this.import(value, context)
              : await this.export(exportCommand(value), context);
          } finally {
            this.active--;
          }
        },
      })),
    };
  }
}
