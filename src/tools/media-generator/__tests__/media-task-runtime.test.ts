import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GenerationSession, MediaTask } from "../types";

const { mockStorage } = vi.hoisted(() => ({
  mockStorage: {
    loadTasks: vi.fn(),
    saveTasks: vi.fn(),
    saveTasksDebounced: vi.fn(),
    saveSession: vi.fn<(session: GenerationSession) => Promise<void>>(),
  },
}));

vi.mock("../composables/useMediaStorage", () => ({
  useMediaStorage: () => mockStorage,
}));

vi.mock("@/utils/logger", () => ({
  createModuleLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));

type TaskRuntime = typeof import("../composables/useMediaTaskManager");

const makeTask = (id: string, status: MediaTask["status"]): MediaTask => ({
  id,
  type: "image",
  status,
  input: {
    prompt: "test",
    modelId: "model",
    profileId: "profile",
    params: {},
  },
  progress: 0,
  createdAt: Date.now(),
});

describe("media task runtime controls", () => {
  let runtime: TaskRuntime;
  let manager: ReturnType<TaskRuntime["useMediaTaskManager"]>;

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    vi.resetModules();
    runtime = await import("../composables/useMediaTaskManager");
    manager = runtime.useMediaTaskManager();
    mockStorage.loadTasks.mockResolvedValue([
      makeTask("interrupted-processing", "processing"),
      makeTask("interrupted-pending", "pending"),
    ]);
  });

  afterEach(() => {
    manager.configureRuntimeSettings({ autoCleanCompleted: false });
    vi.useRealTimers();
  });

  it("启动时把无法跨进程恢复的 pending/processing 任务落为 error", async () => {
    await manager.init();

    expect(manager.getTask("interrupted-processing")).toMatchObject({
      status: "error",
      error: "应用重启，生成中断",
    });
    expect(manager.getTask("interrupted-pending")).toMatchObject({
      status: "error",
      error: "应用重启，排队任务未恢复",
    });
    expect(mockStorage.saveTasks).toHaveBeenCalled();
  });

  it("自动清理按设置启用，并在固定生命周期后移除 completed 任务", async () => {
    const { MEDIA_TASK_AUTO_CLEAN_DELAY_MS, getMediaTaskRuntimeSettings } =
      runtime;
    await manager.init();
    manager.configureRuntimeSettings({
      maxConcurrentTasks: 1,
      autoCleanCompleted: true,
    });

    const task = makeTask("completed-for-cleanup", "pending");
    manager.addTask(task);
    manager.updateTaskStatus(task.id, "completed");

    expect(manager.getTask(task.id)).toBeDefined();
    vi.advanceTimersByTime(MEDIA_TASK_AUTO_CLEAN_DELAY_MS - 1);
    expect(manager.getTask(task.id)).toBeDefined();

    vi.advanceTimersByTime(1);
    expect(manager.getTask(task.id)).toBeUndefined();
    expect(getMediaTaskRuntimeSettings()).toMatchObject({
      maxConcurrentTasks: 1,
      autoCleanCompleted: true,
    });
  });

  it("清理重启中断任务时保留原入库地址和任务池里更新的失败", async () => {
    const { useMediaTaskHistory } =
      await import("../composables/useMediaTaskHistory");
    const { useSessionManager } =
      await import("../composables/useSessionManager");
    const { useNodeManager } = await import("../composables/useNodeManager");
    const { index, detail } = useSessionManager().createSessionObject("Media");
    const session: GenerationSession = { ...index, ...detail };
    const nodes = useNodeManager();
    const source = {
      images: [{ url: "https://media.invalid/result.png" }],
      videos: [],
      audios: [],
    };
    const interrupted = {
      ...makeTask("interrupted", "pending"),
      sessionId: session.id,
    };
    const newer = {
      ...makeTask("newer", "error"),
      error: "Retry failed",
      mediaAssetRetry: source,
    };
    for (const task of [interrupted, newer]) {
      const node = nodes.createNode({
        role: "assistant",
        parentId: session.rootNodeId,
        content: "",
        status: "error",
      });
      node.id = task.id;
      node.metadata = {
        isMediaTask: true,
        taskId: task.id,
        taskSnapshot: {
          ...task,
          status: "error",
          error: "First import failed",
          mediaAssetRetry: source,
        },
      };
      nodes.addNodeToSession(session, node);
    }
    mockStorage.loadTasks.mockResolvedValue([interrupted, newer]);
    await manager.init();
    useMediaTaskHistory(manager, () => session);

    await expect(manager.removeTask(interrupted.id)).resolves.toBe(true);
    expect(manager.getTask(interrupted.id)).toBeUndefined();
    expect(manager.getTask(newer.id)?.error).toBe("Retry failed");
    const [saved] = mockStorage.saveSession.mock.calls[0];
    const snapshots = Object.values(saved.nodes).flatMap(
      (node) => node.metadata.taskSnapshot ?? []
    );
    expect(snapshots).toMatchObject([
      {
        id: interrupted.id,
        error: "First import failed",
        mediaAssetRetry: source,
      },
      { id: newer.id, error: "Retry failed", mediaAssetRetry: source },
    ]);
  });

  it.each([true, false])(
    "自动清理只延迟补试一次（存储恢复=%s）",
    async (recovers) => {
      const { MEDIA_TASK_AUTO_CLEAN_DELAY_MS: delay } = runtime;
      const saveResult = vi
        .fn()
        .mockResolvedValue(recovers)
        .mockResolvedValueOnce(false);
      manager.setBeforeRemove(saveResult);
      manager.configureRuntimeSettings({ autoCleanCompleted: true });
      const task = makeTask("completed", "pending");
      manager.addTask(task);
      manager.updateTaskStatus(task.id, "completed");

      await vi.advanceTimersByTimeAsync(delay * 2 - 1);
      expect(saveResult).toHaveBeenCalledOnce();
      expect(manager.getTask(task.id)?.status).toBe("completed");

      await vi.advanceTimersByTimeAsync(delay * 3);
      expect(saveResult).toHaveBeenCalledTimes(2);
      if (recovers) {
        expect(manager.getTask(task.id)).toBeUndefined();
      } else {
        expect(manager.getTask(task.id)?.status).toBe("completed");
        saveResult.mockResolvedValue(true);
        await expect(manager.removeTask(task.id)).resolves.toBe(true);
      }
    }
  );
});
