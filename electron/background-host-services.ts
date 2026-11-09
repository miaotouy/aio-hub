// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { nativeRecallBackupRequest } from "../src/background-runtime/host/recall-backup";
import {
  generatedAssetRequest,
  generatedAssetOptions,
} from "../src/background-runtime/host/generated-assets";
import {
  transcriptionPublication,
  transcriptionResultPath,
} from "../src/background-runtime/host/transcription-result";
import {
  assetManagementRequest,
  type AssetManagementPort,
} from "../src/background-runtime/host/asset-management";
import { contextKnowledgeRequest } from "../src/background-runtime/host/context-knowledge";

import { absoluteFilePath } from "../src/background-runtime/host/application-files";
import type { AssetInspection } from "../src/background-runtime/assets/types";
import { fileRecycleRequest } from "../src/background-runtime/host/file-recycle";
import { FileSecurity } from "../src/background-runtime/host/file-security";
import { contextRecallRequest } from "../src/background-runtime/host/context-recall";
import type { ContextFilePolicyReader } from "./context-file-policy";
import type { LlmConfiguration } from "./llm-configuration";
import type { LlmKeyState } from "./llm-key-state";
import type {
  BackgroundHostServices,
  HostServiceHandler,
} from "./background-host-protocol";

/** Host capabilities and compatibility forwarding to Worker-owned configuration and key state. */
export function createBackgroundHostServices(owners: {
  environment: BackgroundHostServices["host.initialize"]["result"];
  resolveProxy?: (url: string) => Promise<string>;
  configuration: Pick<LlmConfiguration, "load">;
  files?: Pick<ContextFilePolicyReader, "load"> & {
    getDefaultDirectories?(): Promise<string[]>;
  };
  assets?: {
    manage?: AssetManagementPort;
    getRoot(): Promise<string>;
    importGenerated?(
      bytes: Uint8Array,
      name: string,
      options: import("../src/types/asset-management").AssetImportOptions
    ): Promise<import("../src/types/asset-management").Asset>;
    publishTranscription?(
      reference: import("../src/background-runtime/host/transcription-result").TranscriptionPublication
    ): Promise<import("../src/types/asset-management").Asset>;
    getById?(
      id: string
    ): Promise<import("../src/types/asset-management").Asset | null>;
  };
  assetStorage?: {
    inspectMedia(
      path: string,
      type: import("../src/types/asset-management").AssetType,
      thumbnail: boolean
    ): Promise<AssetInspection>;
    trashItem(path: string): Promise<void>;
  };
  browser?: Pick<
    import("./managed-browser").ManagedBrowser,
    "capture" | "cancel"
  >;
  builtinSkillRoot?: string;
  trashItem?: (filename: string) => Promise<void>;
  keys: Pick<LlmKeyState, "run">;
  knowledge?: {
    archive?(
      request: import("../src/shared/runtime/knowledge-archive").KnowledgeArchiveRequest
    ): Promise<
      import("../src/shared/runtime/knowledge-archive").KnowledgeArchiveStatus
    >;
    run(command: string, args?: Record<string, unknown>): Promise<unknown>;
  };
  recall?: {
    archive?(
      request: import("../src/shared/runtime/native-database-archive").NativeDatabaseArchiveRequest
    ): Promise<
      import("../src/shared/runtime/native-database-archive").NativeDatabaseArchiveStatus
    >;
    run(command: string, args: Record<string, unknown>): Promise<unknown>;
  };
}): HostServiceHandler {
  return async (request) => {
    switch (request.method) {
      case "host.initialize":
        return { ...owners.environment };
      case "context.browser.capture":
        if (!owners.browser) throw Error("网页浏览服务尚未连接");
        return owners.browser.capture(request.params);
      case "context.browser.cancel":
        if (!owners.browser) return null;
        await owners.browser.cancel(request.params);
        return null;
      case "context.knowledge.archive": {
        if (!owners.knowledge?.archive) throw Error("知识库归档服务尚未连接");
        return owners.knowledge.archive(request.params);
      }
      case "context.knowledge.run": {
        if (!owners.knowledge) throw new Error("知识库服务尚未连接");
        const { command, args } = contextKnowledgeRequest(request.params);
        return owners.knowledge.run(command, args);
      }
      case "context.knowledge.listLibraries": {
        if (!owners.knowledge || request.params != null)
          throw new Error("知识库目录请求无效");
        return owners.knowledge.run("knowledge_list_libraries", {});
      }
      case "context.recall.archive": {
        if (!owners.recall?.archive) throw Error("思绪集归档服务尚未连接");
        return owners.recall.archive(request.params);
      }
      case "context.recall.backup": {
        if (!owners.recall) throw Error("召回服务尚未连接");
        const { command, args } = nativeRecallBackupRequest(request.params);
        return owners.recall.run(command, args);
      }
      case "context.recall.run": {
        if (!owners.recall) throw new Error("召回服务尚未连接");
        const { command, args } = contextRecallRequest(request.params);
        return owners.recall.run(command, args);
      }
      case "context.files.recycle": {
        if (!owners.trashItem) throw Error("回收站服务尚未连接");
        const input = fileRecycleRequest(request.params);
        await new FileSecurity(input.security).ensureDeletion(input.path);
        await owners.trashItem(input.path);
        return null;
      }
      case "context.skills.builtinRoot":
        if (request.params != null || !owners.builtinSkillRoot)
          throw new Error("内置技能目录尚未连接");
        return owners.builtinSkillRoot;
      case "context.files.directories":
        return owners.files?.getDefaultDirectories?.() ?? [];
      case "context.files.policy":
        if (!owners.files) throw new Error("文件策略服务尚未连接");
        return owners.files.load();
      case "context.assets.inspect": {
        const args = request.params;
        if (
          !owners.assetStorage ||
          !args ||
          Object.keys(args).some(
            (k) => !["path", "assetType", "generateThumbnail"].includes(k)
          ) ||
          !["image", "audio", "video", "document", "other"].includes(
            args.assetType
          ) ||
          typeof args.generateThumbnail !== "boolean"
        )
          throw Error("资产媒体请求无效");
        const result = await owners.assetStorage.inspectMedia(
          absoluteFilePath(args.path),
          args.assetType,
          args.generateThumbnail
        );
        return {
          metadata: result.metadata,
          ...(result.thumbnail
            ? {
                thumbnailBase64: Buffer.from(result.thumbnail).toString(
                  "base64"
                ),
              }
            : {}),
        };
      }
      case "context.assets.trash": {
        if (
          !owners.assetStorage ||
          !request.params ||
          Object.keys(request.params).some((k) => k !== "path")
        )
          throw Error("资产回收请求无效");
        await owners.assetStorage.trashItem(
          absoluteFilePath(request.params.path)
        );
        return null;
      }
      case "context.assets.manage": {
        if (!owners.assets?.manage) throw new Error("资产管理服务尚未连接");
        return owners.assets.manage(assetManagementRequest(request.params));
      }
      case "context.assets.importGenerated": {
        if (!owners.assets?.importGenerated)
          throw new Error("生成资产服务尚未连接");
        const input = generatedAssetRequest(request.params);
        return owners.assets.importGenerated(
          Buffer.from(input.base64, "base64"),
          input.originalName,
          generatedAssetOptions(input.source)
        );
      }
      case "context.assets.publishTranscription": {
        if (!owners.assets?.publishTranscription || !owners.assets.getById)
          throw new Error("转写结果服务尚未连接");
        const input = transcriptionPublication(request.params);
        const asset = await owners.assets.getById(input.assetId);
        if (
          !asset ||
          ("path" in input && transcriptionResultPath(asset) !== input.path)
        )
          throw new Error("转写结果与当前资产不匹配");
        return owners.assets.publishTranscription(input);
      }
      case "context.assets.get":
        if (
          !owners.assets?.getById ||
          typeof request.params?.id !== "string" ||
          !request.params.id ||
          request.params.id.length > 256
        )
          throw new Error("资产元数据服务尚未连接");
        return owners.assets.getById(request.params.id);
      case "context.assets.root":
        if (!owners.assets) throw new Error("资产服务尚未连接");
        return owners.assets.getRoot();
      case "llm.proxy.resolve": {
        if (!owners.resolveProxy) throw new Error("系统代理服务尚未连接");
        const url = new URL(request.params.url);
        if (
          !["http:", "https:"].includes(url.protocol) ||
          url.username ||
          url.password
        )
          throw new Error("系统代理地址无效");
        return owners.resolveProxy(url.href);
      }
      case "llm.configuration.load":
        return owners.configuration.load();
      case "llm.keys.execute": {
        const command = request.params;
        // Defend the wire boundary as well as its TypeScript surface.
        if (
          !command ||
          !["pick", "sync", "success", "failure"].includes(command.method)
        )
          throw new Error("后台密钥操作无效");
        const { key, unavailable } = await owners.keys.run(command);
        // Execution needs the choice/error, never the whole UI state projection.
        return { key, unavailable };
      }
      default:
        throw new Error("后台宿主服务未实现");
    }
  };
}
