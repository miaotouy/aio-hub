// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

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
  files?: Pick<ContextFilePolicyReader, "load">;
  assets?: {
    getRoot(): Promise<string>;
    getById?(
      id: string
    ): Promise<import("../src/types/asset-management").Asset | null>;
  };
  keys: Pick<LlmKeyState, "run">;
}): HostServiceHandler {
  return async (request) => {
    switch (request.method) {
      case "host.initialize":
        return { ...owners.environment };
      case "context.files.policy":
        if (!owners.files) throw new Error("文件策略服务尚未连接");
        return owners.files.load();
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
