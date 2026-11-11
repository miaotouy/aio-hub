// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type {
  ToolRegistry,
  ServiceMetadata,
  ToolContext,
} from "@/services/types";
import * as actions from "./actions";
import { fileOperatorMethods } from "@/shared/tools/file-operator-methods";
import { parseAgentBoolean } from "@/utils/agentArgs";
import { presentFileOperationResult } from "../../shared/file-operator/agent-result";

export class AioFileOperatorRegistry implements ToolRegistry {
  public readonly id = "aio-file-operator";
  public readonly name = "本地文件操作器";
  public readonly description =
    "本地文本、多媒体文件安全读取、文件写入、目录管理与差异修改工具";
  public readonly defaultSettings = {
    allowedDirectories: "",
    maxFileSize: 10,
    enableAuditLog: true,
    overwritePolicy: "follow",
  };

  public initialize(): void {
    // 初始化时，从本地存储或配置中加载设置并应用到 actions
    // 实际的配置同步会由 settings-renderer 自动处理
  }

  public getMetadata(): ServiceMetadata {
    return {
      methods: fileOperatorMethods,
    };
  }

  public async getExtraPromptContext(): Promise<string> {
    const path = await actions.getWorkingDirectory();
    if (!path) return "";
    const config = await actions.getConfig();
    const policy = await this.checkSecurityPolicy("workspace", { path });
    if (policy.status === "block") return "";
    return `任务工作目录：${path}。可在此创建草稿、转换产物和任务中间文件，文件跨次启动保留。${policy.status === "approve" ? "访问需要人工审批。" : ""} 当前单文件大小上限：${config.maxFileSize} 字节。`;
  }

  // ==================== Security Policy Hook ====================

  public async checkSecurityPolicy(
    methodName: string,
    args: Record<string, any>
  ) {
    const { getConfig } = await import("./actions");
    const { checkSecurityPolicy } = await import("./utils/security");
    const config = await getConfig();
    return await checkSecurityPolicy(methodName, args, config);
  }

  // ==================== Agent Callable Methods ====================

  public async get_working_directory() {
    const path = await actions.getWorkingDirectory();
    return presentFileOperationResult(
      path
        ? { success: true, message: "已获取任务工作目录", data: { path } }
        : {
            success: false,
            message: "工作目录暂不可用，请检查应用数据目录的写入权限。",
          }
    );
  }

  public async read_file(args: {
    path: string;
    startLine?: number;
    endLine?: number;
  }) {
    return presentFileOperationResult(
      await actions.readFile(args.path, args.startLine, args.endLine)
    );
  }

  public async write_file(
    args: {
      path: string;
      content: string;
      allowOverwrite?: unknown;
    },
    context?: ToolContext
  ) {
    const allowOverwrite = parseAgentBoolean(args.allowOverwrite);
    return presentFileOperationResult(
      await actions.writeFile(
        args.path,
        args.content,
        allowOverwrite,
        context?.signal,
        context?.securityApprovalGranted
      )
    );
  }

  public async append_file(
    args: { path: string; content: string },
    context?: ToolContext
  ) {
    return presentFileOperationResult(
      await actions.appendFile(
        args.path,
        args.content,
        context?.signal,
        context?.securityApprovalGranted
      )
    );
  }

  public async delete_file(args: { path: string }, context?: ToolContext) {
    return presentFileOperationResult(
      await actions.deleteFile(
        args.path,
        context?.signal,
        context?.securityApprovalGranted
      )
    );
  }

  public async list_directory(args: { path: string }) {
    return presentFileOperationResult(await actions.listDirectory(args.path));
  }

  public async apply_diff(
    args: {
      path: string;
      search: string;
      replace: string;
      startLine?: number;
    },
    context?: ToolContext
  ) {
    return presentFileOperationResult(
      await actions.applyDiff(
        args.path,
        args.search,
        args.replace,
        args.startLine,
        context?.signal,
        context?.securityApprovalGranted
      )
    );
  }

  public async create_directory(args: { path: string }, context?: ToolContext) {
    return presentFileOperationResult(
      await actions.createDirectory(
        args.path,
        context?.signal,
        context?.securityApprovalGranted
      )
    );
  }

  public async path_exists(args: { path: string }) {
    return presentFileOperationResult(await actions.pathExists(args.path));
  }

  public async copy_file(
    args: {
      sourcePath: string;
      targetPath: string;
      allowOverwrite?: unknown;
    },
    context?: ToolContext
  ) {
    const allowOverwrite = parseAgentBoolean(args.allowOverwrite);
    return presentFileOperationResult(
      await actions.copyFile(
        args.sourcePath,
        args.targetPath,
        allowOverwrite,
        context?.signal,
        context?.securityApprovalGranted
      )
    );
  }

  public async move_file(
    args: {
      sourcePath: string;
      targetPath: string;
      allowOverwrite?: unknown;
    },
    context?: ToolContext
  ) {
    const allowOverwrite = parseAgentBoolean(args.allowOverwrite);
    return presentFileOperationResult(
      await actions.moveFile(
        args.sourcePath,
        args.targetPath,
        allowOverwrite,
        context?.signal,
        context?.securityApprovalGranted
      )
    );
  }

  public async get_file_info(args: { path: string }) {
    return presentFileOperationResult(await actions.getFileInfo(args.path));
  }

  public async search_files(args: {
    directoryPath: string;
    pattern: string;
    recursive?: unknown;
    maxResults?: number;
  }) {
    const recursive = parseAgentBoolean(args.recursive);
    return presentFileOperationResult(
      await actions.searchFiles(
        args.directoryPath,
        args.pattern,
        recursive,
        args.maxResults
      ),
      { directoryPath: args.directoryPath }
    );
  }
}

export default AioFileOperatorRegistry;
