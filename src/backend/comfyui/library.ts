// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { isDeepStrictEqual } from "node:util";
import type {
  ComfyApp,
  ComfyConnection,
  ComfyMethods,
} from "../../shared/runtime/comfyui";
import { defaultSpec } from "./workflows";
import { documentHash } from "../storage/json-document";
import { fail, type Snapshot } from "./app";
import { connectionFromInput, localConnection } from "./connection";
import type { resolvePublication } from "./file";

type LegacySnapshot = Omit<Snapshot, "appId" | "defaultConnectionId"> & {
  port: number;
  id: string;
};

/** Project legacy data in memory. Only a regular library transaction writes it back. */
export function readLibrary(data: Record<string, unknown>) {
  const connections = (data.connections ?? []) as ComfyConnection[];
  const credentials = (data.credentials ?? {}) as Record<
    string,
    { connectionId: string; sealed: string }
  >;
  const saved = (data.apps ?? []) as (LegacySnapshot | Snapshot)[];
  if (!Array.isArray(connections) || !Array.isArray(saved))
    fail("应用库格式无效，请检查原文件");
  function localId(port: number) {
    const existing = connections.find(
      (c) => c.kind === "local" && c.port === port
    );
    if (existing) return existing.connectionId;
    const connection = localConnection(port, `local-${port}`);
    connections.push(connection);
    return connection.connectionId;
  }
  const apps = saved.map((item): Snapshot => {
    if ("appId" in item) {
      const source = connections.find(
        (c) => c.connectionId === item.editorConnectionId
      );
      if (!item.sourceApiBaseUrl && source)
        item.sourceApiBaseUrl = source.apiBaseUrl;
      return item;
    }
    const { port, id, ...fields } = item;
    const connectionId = localId(port);
    return {
      ...fields,
      sourceApiBaseUrl: localConnection(port, connectionId).apiBaseUrl,
      appId: `legacy-${documentHash([port, id])}`,
      defaultConnectionId: connectionId,
      editorConnectionId: connectionId,
      history: { connectionId, promptId: id },
    };
  });
  // An explicitly empty list means the last connection was removed.
  if (data.connections === undefined && !connections.length) localId(8188);
  const names = new Set(
    apps.flatMap((app) => (app.agent ? [app.agent.workflow] : []))
  );
  for (const app of apps) app.agent ??= defaultSpec(app, names);
  return { ...data, apps, connections, credentials };
}
export type Library = ReturnType<typeof readLibrary>;

export function findConnection(library: Library, connectionId: unknown) {
  return (
    library.connections.find((c) => c.connectionId === connectionId) ??
    fail("连接已移除或无效，请重新选择运行位置")
  );
}
export function saveConnection(
  library: Library,
  input: Record<string, unknown>
) {
  const previous =
    input.connectionId === undefined
      ? undefined
      : findConnection(library, input.connectionId);
  const connection = connectionFromInput(
    input,
    previous?.connectionId ?? crypto.randomUUID()
  );
  if (
    connection.kind === "local" &&
    library.connections.some(
      (c) => c !== previous && c.kind === "local" && c.port === connection.port
    )
  )
    fail("该本机端口已有连接，请直接选择");
  if (
    previous?.authRef &&
    previous.apiBaseUrl === connection.apiBaseUrl &&
    input.auth === undefined
  ) {
    connection.authRef = previous.authRef;
    if (previous.authMode) connection.authMode = previous.authMode;
  }
  if (previous)
    library.connections[library.connections.indexOf(previous)] = connection;
  else library.connections.push(connection);
  return connection;
}
export function findApp(library: Library, appId: unknown) {
  return (
    library.apps.find((app) => app.appId === appId) ??
    fail("应用已移除，请重新收藏")
  );
}
export function summary({
  appId,
  defaultConnectionId,
  editorConnectionId,
  workflow,
  history,
  name,
  inputs,
  agent,
}: Snapshot): ComfyApp {
  return {
    appId,
    defaultConnectionId,
    name,
    inputs,
    ...(agent && { agent }),
    ...(workflow && { hasWorkflow: true }),
    ...(editorConnectionId && { editorConnectionId }),
    ...(history && { history }),
  };
}
export function saveApp(library: Library, snapshot: Snapshot) {
  const history = snapshot.history;
  const previous =
    history &&
    library.apps.find(
      (app) =>
        app.history?.connectionId === history.connectionId &&
        app.history.promptId === history.promptId
    );
  if (previous) {
    // Only a customized form overrides the fields of a refreshed favorite.
    if (previous.agent && previous.originalOutputs) {
      if (!isDeepStrictEqual(previous.graph, snapshot.graph))
        fail("执行图已变化，请另存为新应用，保留原工作流的字段配置");
      snapshot.agent = previous.agent;
      snapshot.targets = previous.targets;
      snapshot.inputs = previous.inputs;
      snapshot.outputs = previous.outputs;
      snapshot.originalOutputs = previous.originalOutputs;
    }
    snapshot.appId = previous.appId;
    snapshot.defaultConnectionId = previous.defaultConnectionId;
    if (previous.workflow && isDeepStrictEqual(previous.graph, snapshot.graph))
      snapshot.workflow = previous.workflow;
    library.apps.splice(library.apps.indexOf(previous), 1);
  }
  snapshot.agent ??= defaultSpec(
    snapshot,
    new Set(library.apps.map((app) => app.agent?.workflow ?? app.name))
  );
  if (previous?.agent) snapshot.agent.workflow = previous.agent.workflow;
  library.apps.unshift(snapshot);
  return summary(snapshot);
}

type Publication = ReturnType<typeof resolvePublication>;
function canLink(app: Snapshot, graph: Publication["graph"]) {
  return !app.workflow && isDeepStrictEqual(app.graph, graph);
}

export function previewPublish(
  library: Library,
  target: ComfyConnection,
  { graph, targets, outputs }: Publication
): ComfyMethods["previewPublish"][1] {
  const linkableApps = library.apps
    .filter((app) => canLink(app, graph))
    .map(({ appId, name }) => ({ appId, name }));
  return {
    connectionName: target.name,
    apiBaseUrl: target.apiBaseUrl,
    inputs: targets.map(({ id, key }) => {
      const node = graph[id];
      return `${node._meta?.title?.trim() || node.class_type} · ${key}`;
    }),
    outputs: outputs.map((id) => {
      const node = graph[id];
      const title = node._meta?.title?.trim();
      return title && title !== node.class_type
        ? `${title} · ${node.class_type}`
        : node.class_type;
    }),
    ...(linkableApps.length && { linkableApps }),
  };
}

export function linkWorkflow(
  library: Library,
  appId: unknown,
  { graph, workflow }: Publication
) {
  const app = findApp(library, appId);
  if (!canLink(app, graph))
    fail(
      app.workflow
        ? "该应用已有画布，请选择其他应用"
        : "执行图与原应用不匹配，请重新选择应用"
    );
  app.workflow = workflow;
  return summary(app);
}
