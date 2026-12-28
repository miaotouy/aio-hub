// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { isDeepStrictEqual } from "node:util";
import { workflowMethods, type AgentPorts } from "./agent";
import { checkName, configure, workflowFields } from "./workflows";
import type { ComfyApp, ComfyMethods } from "../../shared/runtime/comfyui";
import { JsonDocumentFile } from "../storage/json-document";
import type { ToolService, ToolMethod } from "../tools/types";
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
import { scanLocal } from "./discovery";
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
  workflowFields: "读取工作流可选字段",
  configureWorkflow: "保存工作流说明",
  connections: "读取连接",
  scanLocal: "扫描本机 ComfyUI",
  saveConnection: "保存连接",
  removeConnection: "移除连接",
  testConnection: "测试连接",
  library: "读取应用库",
  workflow: "导出工作流画布",
  previewPublish: "预览发布内容",
  publish: "发布工作流应用",
  uploadEditorImage: "发送图片到编辑器",
  previewEditorOutputs: "查看编辑器图片输出",
  collectEditorOutputs: "收录编辑器图片输出",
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
  ports: ComfyPorts & {
    agent?: AgentPorts;
    credentialCrypto?: ComfyCredentialCrypto;
  }
): ToolService {
  const library = new JsonDocumentFile({
    root,
    file: "comfyui/apps.json",
    code: "COMFY_APPS",
    label: "ComfyUI 应用库",
    limit: 32 * 1024 * 1024,
  });
  const collecting = new Set<string>();
  const history = new JsonDocumentFile({
    root,
    file: "comfyui/runs.json",
    code: "COMFY_RUNS",
    label: "ComfyUI 运行记录",
    limit: 32 * 1024 * 1024,
  });
  const remember = (run: StoredRun) =>
    history.transact((value) => ({
      next: { runs: [run, ...runs(value)] },
      result: true,
    }));
  const agentMethods = workflowMethods(root, ports, {
    read: async () => readLibrary((await library.read()).value),
    edit: (change) =>
      library.transact((data) => {
        const next = readLibrary(data);
        return { next, result: change(next) };
      }),
    runs: async () => runs((await history.read()).value),
    remember,
  });
  const service: ToolService = {
    id: "comfyui",
    name: "ComfyUI",
    async dispose() {
      await Promise.all([library.shutdown(), history.shutdown()]);
    },
    methods: Object.entries(methods).map<ToolMethod>(([name, displayName]) => ({
      ...([
        "workflowFields",
        "library",
        "connections",
        "scanLocal",
        "recent",
        "runs",
        "workflow",
        "previewPublish",
        "previewEditorOutputs",
      ].includes(name)
        ? { kind: "query" as const }
        : {}),
      defaultTimeoutMs:
        name === "run" || name === "refetch" || name === "collectEditorOutputs"
          ? 30 * 60 * 1000
          : name === "importFile" ||
              name === "publish" ||
              name === "configureWorkflow"
            ? 90000
            : 30000,
      metadata: {
        name,
        displayName,
        agentCallable: false,
        parameters: [],
        returnType:
          name === "workflow" || name === "uploadEditorImage"
            ? "string"
            : "object",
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
                (run) =>
                  args.appId === undefined ||
                  ("appId" in run && run.appId === args.appId)
              )
              .sort((a, b) => b.created - a.created)
              .map(({ outputs: _outputs, ...run }) => run);
          const run = records.find((item) => item.runId === args.runId);
          if (!run) fail("未找到原任务，请检查运行记录");
          if ("editorAssetIds" in run)
            fail("编辑器输出已收录，请在媒体画廊查看");
          context.reportProgress("重取结果", undefined, {
            runId: run.runId,
            promptId: run.promptId,
          });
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
        if (name === "workflowFields")
          return workflowFields(findApp(data, args.appId));
        if (name === "configureWorkflow") {
          const app = findApp(data, args.appId);
          const target = findConnection(data, app.defaultConnectionId);
          const client = new ComfyClient(
            target,
            signal,
            await apiHeaders(data, target, ports.credentialCrypto, signal)
          );
          const configured = await configure(client, app, args.spec);
          return update((current) => {
            const original = findApp(current, app.appId);
            if (
              !isDeepStrictEqual(original, app) ||
              !isDeepStrictEqual(
                findConnection(current, target.connectionId),
                target
              )
            )
              fail("工作流或运行位置已变更，请刷新后重新编辑");
            checkName(current, configured.agent.workflow, app.appId);
            const { agent, inputs, targets, outputs, originalOutputs } =
              configured;
            Object.assign(original, {
              agent,
              inputs,
              targets,
              outputs,
              originalOutputs,
            });
            return summary(original);
          });
        }
        if (name === "connections") return data.connections;
        if (name === "scanLocal")
          return scanLocal(args.directory, data.connections, signal);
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
            context,
            submission.runId
          );
          const run = { ...submission, promptId };
          // Keep the receipt even if the user stopped waiting just after acceptance.
          await remember(run);
          return client.collect(run, ports, context, true);
        }
        const target = findConnection(data, args.connectionId);
        if (
          name === "previewEditorOutputs" ||
          name === "collectEditorOutputs"
        ) {
          if (
            !target.editorUrl ||
            target.editorUrl !== args.editorUrl ||
            target.apiBaseUrl !== args.sourceApiBaseUrl
          )
            fail("连接地址已变更，请从当前连接重新打开编辑器并启用工具栏");
          const { promptId, clientId, created } = args;
          if (
            typeof promptId !== "string" ||
            typeof clientId !== "string" ||
            !clientId ||
            typeof created !== "number" ||
            !Number.isSafeInteger(created) ||
            created <= 0
          )
            fail("编辑器返回的任务记录无效，请重新启用工具栏");
          const key = JSON.stringify([
            target.connectionId,
            target.apiBaseUrl,
            promptId,
          ]);
          const saving = name === "collectEditorOutputs";
          if (saving && collecting.has(key)) fail("正在收录这次运行，请稍候");
          if (saving) collecting.add(key);
          try {
            const records = runs((await history.read()).value);
            const existing = records.find(
              (run) =>
                run.promptId === promptId &&
                run.target.connectionId === target.connectionId &&
                run.target.apiBaseUrl === target.apiBaseUrl
            );
            if (existing) {
              if (saving)
                fail("这次运行已记录，请在媒体画廊或工作流应用中查看");
              return {
                connectionName: target.name,
                collected: true,
                files: [],
              };
            }
            const client = new ComfyClient(
              target,
              signal,
              await apiHeaders(data, target, ports.credentialCrypto, signal)
            );
            const { outputs, images } = await client.editorOutputs(
              promptId,
              clientId
            );
            if (!saving)
              return {
                connectionName: target.name,
                collected: false,
                files: images.map((image) =>
                  [image.subfolder, image.filename].filter(Boolean).join("/")
                ),
              };
            context.reportProgress("保存到媒体画廊");
            const appName = `ComfyUI 编辑器 · ${target.name}`;
            const ids = await client.saveImages(images, appName, ports);
            const record: StoredRun = {
              runId: crypto.randomUUID(),
              created,
              appName,
              target,
              promptId,
              outputs,
              editorAssetIds: [...new Set(ids)],
            };
            await remember(record);
            return record.editorAssetIds;
          } finally {
            if (saving) collecting.delete(key);
          }
        }
        if (name === "uploadEditorImage") {
          if (
            !target.editorUrl ||
            target.editorUrl !== args.editorUrl ||
            target.apiBaseUrl !== args.confirmedApiBaseUrl
          )
            fail("连接地址已变更，请从当前编辑器重新选图并确认上传地址");
          if (typeof args.assetId !== "string" || !args.assetId.trim())
            fail("请从资产库选择一张图片");
          const client = new ComfyClient(
            target,
            signal,
            await apiHeaders(data, target, ports.credentialCrypto, signal)
          );
          return client.upload(args.assetId, ports.readImage);
        }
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
  service.methods.push(...agentMethods);
  return service;
}
