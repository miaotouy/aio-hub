// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import {
  applicationPath,
  containedApplicationPath,
  absoluteFilePath,
} from "../../background-runtime/host/application-files";
import {
  CHAT_OUTPUT_TOOL,
  CHAT_OUTPUT_INPUT_DIRECTORY,
  CHAT_OUTPUT_MAX_BYTES,
} from "../../shared/runtime/chat-outputs";
import { prepareSelectedFile } from "../file-operator/selected-output";
import { outputVersion } from "../storage/generated-output";
import { createModuleLogger } from "../logging";
import {
  ToolRuntimeError,
  type ToolService,
  type ToolCallContext,
} from "../tools/types";
import type { ToolArguments } from "../../shared/runtime/tools";
import type { SessionRepository } from "./repository";
const logger = createModuleLogger("backend/chat/outputs");
const INPUT_NAME = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.bin$/;
function invalid(message = "保存参数无效，请重新发起保存"): never {
  throw new ToolRuntimeError("CHAT_OUTPUT_INVALID", message);
}
function command(args: ToolArguments, staged: boolean) {
  const keys = staged ? ["source", "destination"] : ["destination"];
  if (
    Object.keys(args).length !== keys.length ||
    Object.keys(args).some((key) => !keys.includes(key))
  )
    invalid();
  return {
    destination: absoluteFilePath(args.destination),
    ...(staged ? { source: absoluteFilePath(args.source) } : {}),
  };
}
/** The window renders and edits; accepted tasks own private input and selected-file publication. */
export class ChatOutputFiles {
  private inputs = new Map<string, { taskId: string; version?: string }>();
  constructor(
    private root: string,
    private sessions: Pick<SessionRepository, "diagnostics">
  ) {}
  private async input(source: string) {
    const directory = applicationPath(this.root, CHAT_OUTPUT_INPUT_DIRECTORY);
    if (
      path.relative(directory, path.dirname(source)) ||
      !INPUT_NAME.test(path.basename(source))
    )
      invalid("保存输入已失效，请重新发起保存");
    const target = await containedApplicationPath(
      directory,
      path.basename(source)
    );
    const info = await fs.lstat(target);
    if (!info.isFile() || info.isSymbolicLink())
      invalid("请选择普通文件作为保存输入");
    if (info.size > CHAT_OUTPUT_MAX_BYTES)
      throw new ToolRuntimeError(
        "EXPORT_TOO_LARGE",
        "保存内容需在 64 MiB 以内"
      );
    return { target, info };
  }
  async initializeInputs() {
    const directory = await containedApplicationPath(
      this.root,
      CHAT_OUTPUT_INPUT_DIRECTORY
    );
    await fs.mkdir(directory, { recursive: true });
    for (const name of await fs.readdir(directory)) {
      if (!INPUT_NAME.test(name)) continue;
      const filename = path.join(directory, name);
      if ((await fs.lstat(filename)).isFile()) await fs.unlink(filename);
    }
  }
  private async reserve(source: string, taskId: string) {
    const key = process.platform === "win32" ? source.toLowerCase() : source;
    if (this.inputs.has(key)) invalid("此内容正在保存，请等待任务完成");
    const reservation: { taskId: string; version?: string } = { taskId };
    this.inputs.set(key, reservation);
    try {
      reservation.version = outputVersion((await this.input(source)).info);
    } catch (error) {
      this.inputs.delete(key);
      throw error;
    }
    return async () => {
      try {
        const filename = await containedApplicationPath(
          this.root,
          CHAT_OUTPUT_INPUT_DIRECTORY + "/" + path.basename(source)
        );
        await fs.unlink(filename).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
        });
      } catch (error) {
        logger.warn("清理保存暂存失败，将在下次启动时重试", error);
      } finally {
        if (this.inputs.get(key) === reservation) this.inputs.delete(key);
      }
    };
  }
  private async read(source: string, context: ToolCallContext) {
    const key = process.platform === "win32" ? source.toLowerCase() : source;
    if (this.inputs.get(key)?.taskId !== context.taskId)
      invalid("保存输入尚未受理，请重新保存");
    const { target, info } = await this.input(source);
    if (outputVersion(info) !== this.inputs.get(key)?.version)
      invalid("保存输入已变化，请重新保存");
    const file = await fs.open(target, "r");
    try {
      if (outputVersion(await file.stat()) !== outputVersion(info))
        invalid("保存输入已变化，请重新保存");
      const bytes = Buffer.alloc(info.size + 1);
      let size = 0;
      while (size < bytes.length) {
        context.signal.throwIfAborted();
        const part = await file.read(bytes, size, bytes.length - size, null);
        if (!part.bytesRead) break;
        size += part.bytesRead;
      }
      if (
        size !== info.size ||
        outputVersion(await file.stat()) !== outputVersion(info) ||
        outputVersion((await this.input(source)).info) !== outputVersion(info)
      )
        invalid("保存输入已变化，请重新保存");
      return bytes.subarray(0, size);
    } finally {
      await file.close();
    }
  }
  tool(): ToolService {
    return {
      id: CHAT_OUTPUT_TOOL,
      name: "聊天文件保存",
      methods: (["save", "diagnostics"] as const).map((method) => ({
        completionBound: true,
        defaultTimeoutMs: 30000,
        summarizeRequest: () => null,
        ...(method === "save"
          ? {
              reserveRequest: (args: Readonly<ToolArguments>, taskId: string) =>
                this.reserve(command(args, true).source!, taskId),
            }
          : {}),
        metadata: {
          name: method,
          displayName: method === "save" ? "保存聊天内容" : "导出会话损坏诊断",
          parameters: [],
          returnType: "object",
          agentCallable: false,
        },
        invoke: async (args, context) => {
          const input = command(args, method === "save");
          const output = await prepareSelectedFile(
            this.root,
            input.destination,
            CHAT_OUTPUT_MAX_BYTES,
            context
          );
          const bytes =
            method === "save"
              ? await this.read(input.source!, context)
              : Buffer.from(
                  JSON.stringify(
                    { version: 1, entries: await this.sessions.diagnostics() },
                    null,
                    2
                  ),
                  "utf8"
                );
          context.signal.throwIfAborted();
          await output.publish(bytes);
          return { path: output.destination, bytes: bytes.byteLength };
        },
      })),
    };
  }
}
