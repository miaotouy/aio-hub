// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ComfyApp } from "../../shared/runtime/comfyui";
import { JsonDocumentFile } from "../storage/json-document";
import type { ToolService } from "../tools/types";
import { fail, type Snapshot } from "./app";
import { resolveFile } from "./file";
import { ComfyClient, type ComfyPorts } from "./client";

export function createComfyTool(root: string, ports: ComfyPorts): ToolService {
  const library = new JsonDocumentFile({
    root,
    file: "comfyui/apps.json",
    code: "COMFY_APPS",
    label: "ComfyUI 应用库",
    limit: 32 * 1024 * 1024,
  });
  const apps = (data: Record<string, unknown>) =>
    (data.apps ?? []) as Snapshot[];
  const methods = {
    library: "读取应用库",
    recent: "读取最近运行",
    capture: "收藏应用",
    importFile: "导入工作流",
    remove: "移除应用",
    run: "运行应用",
  };
  return {
    id: "comfyui",
    name: "ComfyUI",
    dispose: () => library.shutdown(),
    methods: Object.entries(methods).map(([name, displayName]) => ({
      ...(["library", "recent"].includes(name)
        ? { kind: "query" as const }
        : {}),
      defaultTimeoutMs:
        name === "run" ? 30 * 60 * 1000 : name === "importFile" ? 90000 : 30000,
      metadata: {
        name,
        displayName,
        agentCallable: false,
        parameters: [],
        returnType: "object",
      },
      summarizeRequest: () => null,
      async invoke(args, context) {
        if (name === "library")
          return apps((await library.read()).value).map(
            ({ id, name, port, inputs }): ComfyApp => ({
              id,
              name,
              port,
              inputs,
            })
          );
        const port = Number(args.port);
        const client = new ComfyClient(port, context.signal);
        if (name === "recent") return client.recent();
        const id =
          name === "importFile" ? crypto.randomUUID() : String(args.id);
        const matches = (item: Snapshot) =>
          item.id === id && item.port === port;
        if (name === "run") {
          const app = apps((await library.read()).value).find(matches);
          if (!app) fail("应用已移除，请重新收藏");
          return client.run(app, args.values, ports, context);
        }
        let snapshot: Snapshot | undefined;
        if (name === "capture" || name === "importFile") {
          if (typeof args.name !== "string" || !args.name.trim())
            fail("请输入应用名称");
          if (name === "importFile") {
            context.reportProgress("读取工作流");
            const resolved = await resolveFile(
              args.content,
              port,
              ports.capturePage,
              context.signal
            );
            snapshot = await client.snapshot(id, args.name.trim(), resolved);
          } else snapshot = await client.capture(id, args.name.trim());
        }
        return library.transact((data) => {
          context.signal.throwIfAborted();
          const next = apps(data).filter((item) => !matches(item));
          if (snapshot) next.unshift(snapshot);
          return { next: { apps: next }, result: true };
        });
      },
    })),
  };
}
