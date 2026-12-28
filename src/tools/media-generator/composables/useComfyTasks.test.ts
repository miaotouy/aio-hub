// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { effectScope } from "vue";
import { flushPromises } from "@vue/test-utils";
import type { ComfyRun } from "@/shared/runtime/comfyui";
import type { ToolTaskSnapshot as Receipt } from "@/shared/runtime/tools";
import { useComfyTasks, useWorkflowResult } from "./useComfyTasks";

const tools = vi.hoisted(() => ({
  taskHistory: vi.fn(),
  read: vi.fn(),
  cancel: vi.fn(),
  query: vi.fn(),
  execute: vi.fn(),
}));
const getAssetById = vi.hoisted(() => vi.fn());
vi.mock("@/services/backend-tools-client", () => ({
  backendToolsClient: tools,
}));
vi.mock("@/composables/useAssetManager", () => ({
  assetManagerEngine: { getAssetById },
}));

function run(runId: string, port: number): ComfyRun {
  return {
    runId,
    promptId: "same-job",
    created: 10,
    appName: "Line art",
    appId: "app",
    target: {
      connectionId: "workstation",
      kind: "local",
      adapter: "native",
      name: "Studio",
      apiBaseUrl: `http://localhost:${port}`,
    },
  };
}
function receipt(
  id: string,
  runId: string,
  status: Receipt["status"]
): Receipt {
  return {
    id,
    operationId: id,
    toolId: "comfyui",
    method: "run",
    createdAt: 10,
    updatedAt: 11,
    status,
    progress: { message: "waiting", data: { runId, promptId: "same-job" } },
  };
}
let scope: ReturnType<typeof effectScope>;
let runs: ComfyRun[];
let history: Receipt[];
async function open() {
  const overview = scope.run(() => useComfyTasks())!;
  await overview.refresh();
  return overview;
}
beforeEach(() => {
  vi.resetAllMocks();
  scope = effectScope();
  runs = [run("old", 8188), run("new", 8190)];
  history = [
    receipt("first", "old", "running"),
    receipt("second", "new", "running"),
  ];
  tools.query.mockImplementation(async () => [...runs]);
  tools.taskHistory.mockImplementation(async () => ({
    tasks: history.map(({ result: _result, ...task }) =>
      task.status === "running" ? { ...task, progress: undefined } : task
    ),
  }));
  tools.read.mockImplementation(async (id: string) => ({
    snapshot: history.find((t) => t.id === id),
  }));
  getAssetById.mockImplementation(async (id: string) => ({ id }));
});
afterEach(() => scope.stop());

it("keeps same-number jobs at different addresses separate while stopping and refetching one", async () => {
  const { tasks, stop, refetch } = await open();
  const first = tasks.value.find((t) => t.backendTaskId === "first")!;
  expect(first.comfy?.run?.target.apiBaseUrl).toBe("http://localhost:8188");
  tools.cancel.mockImplementation(async () => {
    history[0] = { ...history[0], status: "cancelled" };
  });
  await stop(first.backendTaskId!);
  expect(tools.cancel).toHaveBeenCalledWith("first");
  expect(tasks.value).toHaveLength(2);
  expect(tasks.value).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: first.id, status: "cancelled" }),
      expect.objectContaining({
        backendTaskId: "second",
        statusText: "waiting",
        status: "processing",
      }),
    ])
  );
  tools.execute.mockImplementation(async () => {
    history.unshift({
      ...receipt("retry", "old", "completed"),
      method: "refetch",
      createdAt: 20,
      result: ["image"],
    });
  });
  await refetch(first.comfy!.run!);
  expect(tools.execute).toHaveBeenCalledWith(
    "comfyui",
    "refetch",
    { runId: "old" },
    undefined
  );
  expect(tasks.value).toHaveLength(2);
  const result = scope.run(() =>
    useWorkflowResult(() => tasks.value.find((t) => t.id === first.id)!)
  )!;
  await flushPromises();
  expect(result.task.value).toMatchObject({
    status: "completed",
    createdAt: 10,
    resultAssets: [{ id: "image" }],
    comfy: { run: runs[0] },
  });
});

it("shows images from a completed Agent workflow's structured result", async () => {
  runs = [{ ...run("agent-run", 8188), agentId: "artist" }];
  history = [
    {
      ...receipt("agent-task", "agent-run", "completed"),
      method: "run_workflow",
      result: {
        assetIds: ["finished-image"],
        runId: "agent-run",
        promptId: "same-job",
      },
    },
  ];
  const { tasks } = await open();
  expect(tasks.value).toMatchObject([
    { id: "comfy:agent-run", status: "completed", comfy: { agent: true } },
  ]);
  const result = scope.run(() => useWorkflowResult(() => tasks.value[0]))!;
  await flushPromises();
  expect(result.task.value.resultAssets).toEqual([{ id: "finished-image" }]);
});

it("shows an Agent submission before its run is recorded and reuses the original card after stopping and refetching", async () => {
  runs = [];
  history = [
    {
      ...receipt("agent-task", "agent-run", "accepted"),
      method: "run_workflow",
      progress: undefined,
    },
  ];
  const { tasks, refresh, stop, refetch } = await open();
  expect(tasks.value).toMatchObject([
    {
      backendTaskId: "agent-task",
      status: "processing",
      comfy: { agent: true },
    },
  ]);

  runs = [{ ...run("agent-run", 8188), agentId: "artist" }];
  history[0] = {
    ...receipt("agent-task", "agent-run", "running"),
    method: "run_workflow",
  };
  await refresh();
  expect(tasks.value).toMatchObject([
    { id: "comfy:agent-run", status: "processing", statusText: "waiting" },
  ]);

  tools.cancel.mockImplementation(async () => {
    history[0] = { ...history[0], status: "cancelled" };
  });
  await stop(tasks.value[0].backendTaskId!);
  expect(tools.cancel).toHaveBeenCalledWith("agent-task");
  expect(tasks.value[0].status).toBe("cancelled");

  tools.execute.mockImplementation(async () => {
    history.unshift({
      ...receipt("agent-retry", "agent-run", "completed"),
      method: "refetch",
      createdAt: 20,
      result: ["recovered-image"],
    });
  });
  await refetch(tasks.value[0].comfy!.run!);
  expect(tools.execute).toHaveBeenCalledWith(
    "comfyui",
    "refetch",
    { runId: "agent-run" },
    undefined
  );
  expect(tasks.value).toMatchObject([
    {
      id: "comfy:agent-run",
      backendTaskId: "agent-retry",
      status: "completed",
      comfy: { run: runs[0], agent: true },
    },
  ]);
});

it("shows collected editor images even without task results and leaves older unknown runs recoverable", async () => {
  const { appId: _appId, ...base } = run("editor", 8200) as ComfyRun & {
    appId: string;
  };
  runs = [
    { ...base, editorAssetIds: ["one", "two"] },
    runs[0],
    run("duplicate", 8188),
  ];
  history = [
    {
      ...receipt("rejected", "", "failed"),
      progress: undefined,
      error: { code: "failed", message: "invalid input" },
    },
  ];
  const { tasks } = await open();
  expect(tasks.value).toHaveLength(3);
  expect(
    tasks.value.find((t) => t.status === "unconfirmed")?.comfy?.run
  ).toEqual(runs[1]);
  expect(tasks.value.find((t) => t.status === "error")?.error).toBe(
    "invalid input"
  );
  const result = scope.run(() =>
    useWorkflowResult(() => tasks.value.find((t) => t.status === "completed")!)
  )!;
  await flushPromises();
  expect(result.task.value.resultAssets).toEqual([
    { id: "one" },
    { id: "two" },
  ]);
});
