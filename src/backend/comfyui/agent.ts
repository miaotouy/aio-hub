// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { AgentFileSecurity } from "../../background-runtime/host/file-security";
import {
  AGENT_ASSET_PROTOCOL,
  isAssetReference,
} from "../../shared/agents/asset-refs";
import type {
  JsonValue,
  ToolArguments,
  ToolParameter,
} from "../../shared/runtime/tools";
import type { Asset } from "../../types/asset-management";
import type { createAgentImageAccess } from "../agents/image-access";
import { resolveWorkspaceFile } from "../chat/workspace-file";
import { decodeWorkspaceReference } from "../file-operator/file-access";
import { assertChatMedia } from "../file-operator/inspect-media";
import { mediaReceipt, type MediaAgentPorts } from "../media-generation/tool";
import type { ToolCallContext, ToolMethod } from "../tools/types";
import { fail, type StoredRun } from "./app";
import { apiHeaders, type ComfyCredentialCrypto } from "./auth";
import { ComfyClient, type ComfyPorts } from "./client";
import { resolveFile } from "./file";
import { findConnection, saveApp, type Library } from "./library";
import {
  checkName,
  configure,
  details,
  published,
  text,
  valuesFor,
} from "./workflows";

export type AgentPorts = Pick<
  MediaAgentPorts,
  "resolveAssetPath" | "imageInfo"
> & {
  images: Pick<ReturnType<typeof createAgentImageAccess>, "read" | "recheck">;
  policy(): Promise<AgentFileSecurity>;
  returnImages(agentId: string): Promise<boolean>;
};
type Store = {
  read(): Promise<Library>;
  edit<T>(change: (data: Library) => T): Promise<T>;
  runs(): Promise<StoredRun[]>;
  remember(run: StoredRun): Promise<unknown>;
};

const parameter = (
  name: string,
  description: string,
  type = "string",
  required = false
): ToolParameter => ({ name, description, type, required });
const workflow = parameter(
  "workflow",
  "「我的应用」中的完整调用名",
  "string",
  true
);
const definitions = {
  list_workflows: [
    "查找工作流",
    "按用途查找「我的应用」中的 ComfyUI 图片工作流。",
    [parameter("keyword", "名称或用途关键词")],
  ],
  get_workflow_parameters: [
    "查看工作流参数",
    "查看具名输入、作者建议和成品节点。",
    [workflow],
  ],
  run_workflow: [
    "运行工作流",
    "按名字运行会提交新作业，可能计费。成功即已取回成品，直接贴 assets[].display，继续改图填 assetIds 中的原值。回收中断时只传 run_id 重取。",
    [
      { ...workflow, required: false },
      parameter(
        "inputs",
        "按字段名填值。聊天图片和上一步成品直接填 assetIds 中的原始 ID 字符串，保留原样。仅角色库图片填 query_assets 返回的完整 ref。",
        "object"
      ),
      parameter("run_id", "已提交任务的运行号，沿用原目标取回结果"),
    ],
  ],
  publish_workflow: [
    "发布工作流",
    "将会话工作区中的 ComfyUI 执行图保存为新应用，整张图在运行时执行。",
    [
      parameter("workflow", "新调用名，可用 / 分组", "string", true),
      parameter(
        "source",
        "workspace:相对路径，JSON 执行图或带执行图的画布",
        "string",
        true
      ),
      parameter(
        "inputs",
        '公开控件，例如 {"原图":{"node":"1","widget":"image","required":true},"种子":{"node":"8","widget":"seed","randomValue":-1}}。可附 description。',
        "object",
        true
      ),
      parameter(
        "outputs",
        '成品节点编号字符串数组，例如 ["14"]',
        "array",
        true
      ),
      parameter("summary", "一句话用途", "string", true),
      parameter(
        "connection",
        "有多个连接时填写已配置的连接名称，作为新应用的默认运行位置"
      ),
      parameter("guide", "选用建议、案例、参数示例和常见问题"),
    ],
  ],
} satisfies Record<string, [string, string, ToolParameter[]]>;

export function workflowMethods(
  root: string,
  ports: ComfyPorts & {
    agent?: AgentPorts;
    credentialCrypto?: ComfyCredentialCrypto;
  },
  store: Store
): ToolMethod[] {
  async function invoke(
    method: string,
    args: ToolArguments,
    context: ToolCallContext
  ) {
    const { signal } = context;
    const agentId = context.agent?.id;
    if (!agentId || !context.chatSessionId || !ports.agent)
      fail("请在角色聊天中使用工作流");
    const services = ports.agent;
    const data = await store.read();
    const available = published(data);
    if (method === "list_workflows") {
      const keyword = String(args.keyword ?? "")
        .trim()
        .toLowerCase();
      return {
        workflows: available
          .filter(({ agent }) =>
            [agent.workflow, agent.summary].some((value) =>
              value.toLowerCase().includes(keyword)
            )
          )
          .map(({ agent }) => ({
            workflow: agent.workflow,
            summary: agent.summary,
            inputs: Object.keys(agent.inputs),
            outputType: "image",
          })),
      };
    }
    if (method === "publish_workflow") {
      const matches = data.connections.filter(
        (c) => args.connection === undefined || c.name === args.connection
      );
      if (!data.connections.length) fail("请先在工作流应用中添加连接");
      if (matches.length !== 1)
        fail(
          "请用 connection 指定唯一的连接名称，可选：" +
            data.connections.map((c) => c.name).join("、")
        );
      const target = matches[0];
      const source = text(args.source, "工作区文件");
      const relative = decodeWorkspaceReference(source);
      if (
        !source.startsWith("workspace:") ||
        path.isAbsolute(relative) ||
        !/\.json$/i.test(relative)
      )
        fail("请使用 workspace: 加工作区 JSON 相对路径");
      const file = await resolveWorkspaceFile(
        root,
        context.chatSessionId,
        relative,
        await services.policy()
      );
      const content = await fs.readFile(file.path, {
        signal,
        encoding: "utf8",
      });
      const resolved = await resolveFile(
        content,
        undefined,
        undefined,
        signal,
        true
      );
      checkName(data, text(args.workflow, "调用名"));
      const client = new ComfyClient(
        target,
        signal,
        await apiHeaders(data, target, ports.credentialCrypto, signal)
      );
      const snapshot = await configure(client, resolved, args);
      if (resolved.workflow) snapshot.workflow = resolved.workflow;
      return store.edit((current) => {
        signal.throwIfAborted();
        if (
          !isDeepStrictEqual(
            target,
            findConnection(current, target.connectionId)
          )
        )
          fail("运行位置已变更，请重试");
        checkName(current, snapshot.agent.workflow);
        saveApp(current, snapshot);
        return { appId: snapshot.appId, ...details(snapshot) };
      });
    }
    const assets: Asset[] = [];
    const collect = async (
      client: ComfyClient,
      run: StoredRun,
      wait: boolean
    ) => {
      const ids = await client
        .collect(
          run,
          { ...ports, onAsset: (asset) => assets.push(asset) },
          context,
          wait
        )
        .catch((error: unknown) => {
          signal.throwIfAborted();
          const reason = error instanceof Error ? error.message : "回收失败";
          return fail(
            reason +
              "。已提交，可用 run_workflow 重取，参数 " +
              JSON.stringify({ run_id: run.runId })
          );
        });
      return {
        success: true,
        status: "completed",
        workflow: run.appName,
        type: "image",
        task_id: context.taskId,
        runId: run.runId,
        promptId: run.promptId,
        count: ids.length,
        seeds: run.seeds ?? {},
        ...(await mediaReceipt(
          assets,
          ids,
          "image",
          context,
          services,
          await services.returnImages(agentId)
        )),
      };
    };
    if (method === "run_workflow" && args.run_id !== undefined) {
      if (args.inputs !== undefined)
        fail("重取沿用提交时的参数，请只传 run_id");
      const run = (await store.runs()).find(
        (record) => record.runId === args.run_id
      );
      if (!run || !("appId" in run) || run.agentId !== agentId)
        fail("找不到当前角色可重取的运行记录");
      if (args.workflow !== undefined && args.workflow !== run.appName)
        fail("调用名与原任务不符，请核对 run_id");
      const client = new ComfyClient(
        run.target,
        signal,
        await apiHeaders(data, run.target, ports.credentialCrypto, signal)
      );
      return collect(client, run, false);
    }
    const name = text(args.workflow, "工作流调用名");
    const app = available.find((item) => item.agent.workflow === name);
    if (!app) fail("工作流不可用，请用 list_workflows 查询我的应用");
    if (method === "get_workflow_parameters") return details(app);
    const target = findConnection(data, app.defaultConnectionId);
    const { values, seeds } = valuesFor(
      app,
      args.inputs === undefined ? {} : args.inputs
    );
    const images = new Map<
      string,
      NonNullable<Awaited<ReturnType<ComfyPorts["readImage"]>>>
    >();
    const keys = Object.keys(app.agent.inputs);
    for (const [i, input] of app.inputs.entries()) {
      if (input.kind !== "image") continue;
      const ref = text(values[i], keys[i]);
      values[i] = ref;
      if (images.has(ref)) continue;
      if (
        ref.startsWith(AGENT_ASSET_PROTOCOL) &&
        context.referenceMediaAssetIds?.includes(
          ref.slice(AGENT_ASSET_PROTOCOL.length)
        )
      )
        fail(
          keys[i] +
            " 是聊天图片，请直接填 assetIds 中的 ID，去掉 agent-asset:// 前缀"
        );
      if (isAssetReference(ref))
        images.set(ref, await services.images.read(ref, context, keys[i]));
      else {
        assertChatMedia([ref], context);
        const image = await ports.readImage(ref, signal);
        if (!image?.b64 || !image.mimeType) fail("图片不可用：" + keys[i]);
        images.set(ref, image);
      }
    }
    if (target.kind !== "local")
      await context.requestApproval(
        {
          kind: "permission",
          title: "确认发送工作流和图片？远程服务可能计费",
          details: {
            工作流: name,
            运行位置: target.name,
            目标地址: target.apiBaseUrl,
            上传图片数: app.inputs.filter((f) => f.kind === "image").length,
          },
        },
        signal,
        true
      );
    const recheck = async () => {
      const current = await store.read();
      if (
        !isDeepStrictEqual(
          target,
          findConnection(current, target.connectionId)
        ) ||
        !isDeepStrictEqual(
          app,
          current.apps.find((item) => item.appId === app.appId)
        )
      )
        fail("应用或目标已变更，请重新确认后运行");
      await services.images.recheck(context);
    };
    const client = new ComfyClient(
      target,
      signal,
      await apiHeaders(data, target, ports.credentialCrypto, signal)
    );
    const runId = crypto.randomUUID();
    const created = Date.now();
    const promptId = await client.submit(
      app,
      values,
      { ...ports, readImage: async (id) => images.get(id) ?? null },
      context,
      runId,
      recheck
    );
    const run = {
      runId,
      created,
      appId: app.appId,
      agentId,
      appName: name,
      outputs: app.outputs,
      seeds,
      target,
      promptId,
    };
    await store.remember(run);
    return collect(client, run, true);
  }
  return Object.entries(definitions).map(
    ([name, [displayName, description, parameters]]) => ({
      metadata: {
        name,
        nativeDirectory: {
          group: "workflows",
          delivery:
            name === "list_workflows" || name === "get_workflow_parameters"
              ? "deferred"
              : "always",
          keywords: ["工作流", "ComfyUI"],
        },
        displayName,
        description,
        parameters,
        agentCallable: true,
        executionMode: "sync",
        returnType: "object",
      },
      defaultTimeoutMs:
        name === "run_workflow"
          ? 1800000
          : name === "publish_workflow"
            ? 90000
            : 30000,
      ...(name === "run_workflow" && { completionBound: true }),
      summarizeRequest: (args) => ({
        工作流: String(args.workflow ?? args.run_id ?? ""),
      }),
      invoke: async (args, context) =>
        (await invoke(name, args, context)) as unknown as JsonValue,
    })
  );
}
