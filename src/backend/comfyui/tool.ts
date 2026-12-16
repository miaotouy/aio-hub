// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ComfyApp, ComfyMethods } from "../../shared/runtime/comfyui";
import { JsonDocumentFile } from "../storage/json-document";
import type { ToolService } from "../tools/types";
import { fail, type Snapshot, type StoredRun } from "./app";
import { resolveFile, resolvePublication } from "./file";
import { ComfyClient, type ComfyPorts } from "./client";
import {
  apiHeaders,
  clearCredentials,
  saveAuth,
  type ComfyCredentialCrypto,
} from "./auth";
import { testConnection } from "./connection";
import {
  findApp,
  findConnection,
  linkWorkflow,
  previewPublish,
  readLibrary,
  saveApp,
  saveConnection,
  summary,
  type Library,
} from "./library";

const methods = {
  connections: "读取连接",
  saveConnection: "保存连接",
  removeConnection: "移除连接",
  testConnection: "测试连接",
  library: "读取应用库",
  workflow: "导出工作流画布",
  previewPublish: "预览发布内容",
  publish: "发布工作流应用",
  recent: "读取最近运行",
  capture: "收藏应用",
  importFile: "导入工作流",
  setDefault: "设为默认运行位置",
  remove: "移除应用",
  run: "运行应用",
  runs: "读取应用运行记录",
  refetch: "重取运行结果",
} satisfies Record<keyof ComfyMethods, string>;

const runs = (data: Record<string, unknown>) =>
  (data.runs ?? []) as StoredRun[];

export function createComfyTool(
  root: string,
  ports: ComfyPorts & { credentialCrypto?: ComfyCredentialCrypto }
): ToolService {
  const library = new JsonDocumentFile({
    root,
    file: "comfyui/apps.json",
    code: "COMFY_APPS",
    label: "ComfyUI 应用库",
    limit: 32 * 1024 * 1024,
  });
  const history = new JsonDocumentFile({
    root,
    file: "comfyui/runs.json",
    code: "COMFY_RUNS",
    label: "ComfyUI 运行记录",
    limit: 32 * 1024 * 1024,
  });
  return {
    id: "comfyui",
    name: "ComfyUI",
    async dispose() {
      await Promise.all([library.shutdown(), history.shutdown()]);
    },
    methods: Object.entries(methods).map(([name, displayName]) => ({
      ...([
        "library",
        "connections",
        "recent",
        "runs",
        "workflow",
        "previewPublish",
      ].includes(name)
        ? { kind: "query" as const }
        : {}),
      defaultTimeoutMs:
        name === "run" || name === "refetch"
          ? 30 * 60 * 1000
          : name === "importFile" || name === "publish"
            ? 90000
            : 30000,
      metadata: {
        name,
        displayName,
        agentCallable: false,
        parameters: [],
        returnType: name === "workflow" ? "string" : "object",
      },
      summarizeRequest: () => null,
      async invoke(args, context) {
        const { signal } = context;
        const update = <T>(edit: (library: Library) => T | Promise<T>) =>
          library.transact(async (data) => {
            signal.throwIfAborted();
            const next = readLibrary(data);
            return { next, result: await edit(next) };
          });
        if (name === "saveConnection")
          return update(async (data) => {
            const target = saveConnection(data, args);
            await saveAuth(
              data,
              target,
              args.auth,
              ports.credentialCrypto,
              signal
            );
            return target;
          });
        if (name === "removeConnection")
          return update((data) => {
            const connection = findConnection(data, args.connectionId);
            clearCredentials(data, connection.connectionId);
            data.connections.splice(data.connections.indexOf(connection), 1);
            return true;
          });
        if (name === "setDefault")
          return update((data) => {
            const app = findApp(data, args.appId);
            app.defaultConnectionId = findConnection(
              data,
              args.connectionId
            ).connectionId;
            return summary(app);
          });
        if (name === "remove")
          return update((data) => {
            const app = findApp(data, args.appId);
            data.apps.splice(data.apps.indexOf(app), 1);
            return true;
          });
        if (name === "runs" || name === "refetch") {
          const records = runs((await history.read()).value);
          if (name === "runs")
            return records
              .filter(
                (run) => args.appId === undefined || run.appId === args.appId
              )
              .sort((a, b) => b.created - a.created)
              .map(({ outputs: _outputs, ...run }) => run);
          const run = records.find((item) => item.runId === args.runId);
          if (!run) fail("未找到原任务，请检查运行记录");
          const headers = run.target.authRef
            ? await apiHeaders(
                readLibrary((await library.read()).value),
                run.target,
                ports.credentialCrypto,
                signal
              )
            : {};
          return new ComfyClient(run.target, signal, headers).collect(
            run,
            ports,
            context,
            false
          );
        }

        const data = readLibrary((await library.read()).value);
        if (name === "connections") return data.connections;
        if (name === "library") return data.apps.map(summary);
        if (name === "workflow") {
          const { workflow } = findApp(data, args.appId);
          if (!workflow)
            fail(
              "该应用只保存了执行图，请在 ComfyUI 编辑器中打开原工作流并重新发布"
            );
          return JSON.stringify(workflow);
        }
        if (args.port !== undefined || args.apiBaseUrl !== undefined)
          fail("请通过已保存的连接选择运行位置");
        if (name === "run") {
          const app = findApp(data, args.appId);
          const target = findConnection(
            data,
            args.connectionId === undefined
              ? app.defaultConnectionId
              : args.connectionId
          );
          // Do not send a graph (or upload anything) to an address changed by another window.
          if (
            target.kind !== "local" &&
            args.confirmedApiBaseUrl !== target.apiBaseUrl
          )
            fail("请核对并确认当前远程地址、工作流和图片后再运行");
          const client = new ComfyClient(
            target,
            signal,
            await apiHeaders(data, target, ports.credentialCrypto, signal)
          );
          // This read owns a detached snapshot. Never resolve the connection again
          // after uploading, even when another window edits it during submission.
          const submission = {
            runId: crypto.randomUUID(),
            created: Date.now(),
            target,
            appId: app.appId,
            appName: app.name,
            outputs: app.outputs,
          };
          const promptId = await client.submit(
            app,
            args.values,
            ports,
            context
          );
          const run = { ...submission, promptId };
          // Keep the receipt even if the user stopped waiting just after acceptance.
          await history.transact((value) => ({
            next: { runs: [run, ...runs(value)] },
            result: true,
          }));
          return client.collect(run, ports, context, true);
        }
        const target = findConnection(data, args.connectionId);
        const saveFromSource = (edit: (current: Library) => ComfyApp) =>
          update((current) => {
            const connection = findConnection(current, target.connectionId);
            if (
              connection.apiBaseUrl !== target.apiBaseUrl ||
              (name === "publish" && connection.editorUrl !== target.editorUrl)
            )
              fail("连接地址已变更，请重新选择来源");
            return edit(current);
          });
        const publishing = name === "previewPublish" || name === "publish";
        if (publishing) {
          if (!target.editorUrl || target.editorUrl !== args.editorUrl)
            fail("编辑器地址已变更，请从当前连接重新打开编辑器并发布");
          if (
            name === "publish" &&
            args.confirmedApiBaseUrl !== target.apiBaseUrl
          )
            fail("请重新核对并确认发布连接的 API 地址");
        }
        const publication = publishing
          ? resolvePublication(args.content)
          : undefined;
        if (publication && name === "previewPublish")
          return previewPublish(data, target, publication);
        if (publication && args.linkAppId !== undefined)
          return saveFromSource((current) =>
            linkWorkflow(current, args.linkAppId, publication)
          );
        const headers = () =>
          apiHeaders(data, target, ports.credentialCrypto, signal);
        if (name === "testConnection")
          return testConnection(target, signal, headers);
        const client = new ComfyClient(target, signal, await headers());
        if (name === "recent") return client.recent();
        if (typeof args.name !== "string" || !args.name.trim())
          fail("请输入应用名称");
        const title = args.name.trim();
        let snapshot: Snapshot;
        if (publication) {
          snapshot = await client.snapshot(title, publication);
          snapshot.workflow = publication.workflow;
        } else if (name === "importFile") {
          context.reportProgress("读取工作流");
          const resolved = await resolveFile(
            args.content,
            client.port,
            ports.capturePage,
            signal
          );
          snapshot = await client.snapshot(title, resolved);
        } else {
          if (name !== "capture" || typeof args.promptId !== "string")
            fail("请选择运行记录");
          snapshot = await client.capture(args.promptId, title);
        }
        return saveFromSource((current) => saveApp(current, snapshot));
      },
    })),
  };
}
