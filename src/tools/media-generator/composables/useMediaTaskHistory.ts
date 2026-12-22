// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createModuleLogger } from "@/utils/logger";
import type { GenerationSession, MediaTask, MediaMessage } from "../types";
import {
  isRestartInterruptedTask,
  type useMediaTaskManager,
} from "./useMediaTaskManager";
import { useMediaStorage } from "./useMediaStorage";

const logger = createModuleLogger("media-generator/task-history");

function writeResult(node: MediaMessage, task: MediaTask) {
  // 流式预览可能带整张 Base64 图片。历史记录只保留最终资产和原始请求。
  const { previewUrls: _previews, previewUrl: _preview, ...result } = task;
  node.metadata.taskSnapshot = {
    ...result,
    input: node.metadata.taskSnapshot?.input ?? task.input,
  };
  node.status = task.status === "completed" ? "complete" : "error";
  node.metadata.error = task.error;
}

/** 全局任务池管理运行进度，终态结果归所属会话。 */
export function useMediaTaskHistory(
  pool: ReturnType<typeof useMediaTaskManager>,
  loadedSession: (id: string) => GenerationSession | null
) {
  const storage = useMediaStorage();
  const saved = new WeakSet<MediaTask>();
  const tasksById = () => new Map(pool.tasks.value.map((t) => [t.id, t]));

  async function save(session: GenerationSession, tasks: MediaTask[]) {
    try {
      await storage.saveSession(session);
      for (const task of tasks) saved.add(task);
    } catch (error) {
      logger.error("保存生成结果失败，保留任务记录", error, {
        sessionId: session.id,
      });
    }
  }

  // 同一个历史会话的所有终态一次写回，避免批量清理时多份旧文件互相覆盖。
  async function restore(session: GenerationSession, byId = tasksById()) {
    const changed: MediaTask[] = [];
    let interrupted = false;
    let linked = false;
    for (const node of Object.values(session.nodes ?? {})) {
      const meta = node.metadata;
      if (!meta?.isMediaTask) continue;
      const snapshot = meta.taskSnapshot;
      const task = byId.get(meta.taskId || snapshot?.id || node.id);
      if (task) {
        if (
          !pool.isFinished(task) ||
          (task.sessionId && task.sessionId !== session.id)
        )
          continue;
        if (task.sessionId !== session.id) {
          task.sessionId = session.id;
          linked = true;
        }
        // 会话可能先于任务池落盘。重启补出的中断错误让位于真实终态。
        if (
          snapshot &&
          ((snapshot.status === "completed" && task.status !== "completed") ||
            (isRestartInterruptedTask(task) &&
              pool.isFinished(snapshot) &&
              !isRestartInterruptedTask(snapshot)))
        ) {
          Object.assign(task, snapshot, {
            sessionId: session.id,
            error: snapshot.error,
            statusText: snapshot.statusText,
            mediaAssetRetry: snapshot.mediaAssetRetry,
          });
          linked = true;
        }
        if (saved.has(task) && snapshot?.status === task.status) continue;
        writeResult(node, task);
        changed.push(task);
      } else if (
        snapshot &&
        (node.status === "generating" ||
          snapshot.status === "pending" ||
          snapshot.status === "processing")
      ) {
        const completed =
          snapshot.status === "completed" ||
          snapshot.resultAssets?.length ||
          snapshot.resultAsset;
        writeResult(
          node,
          completed
            ? { ...snapshot, status: "completed" }
            : {
                ...snapshot,
                status: "error",
                error: snapshot.error || "生成中断，未找到任务结果",
              }
        );
        interrupted = true;
      }
    }
    if (linked) pool.saveTasks();
    if (changed.length || interrupted) await save(session, changed);
  }

  // 只在清理旧任务时查找缺失的归属。逐份读，避免把历史文件全塞进详情缓存。
  let linking: Promise<void> | undefined;
  async function linkLegacyTasks() {
    const byId = tasksById();
    const unknown = [...byId.values()].filter((t) => t.sessionId === undefined);
    let complete = true;
    for (const id of await storage.scanSessionDirectory()) {
      const session = loadedSession(id) ?? (await storage.loadSession(id));
      if (!session || session.id !== id || !session.nodes) {
        complete = false;
        continue;
      }
      if (
        Object.values(session.nodes).some((node) => {
          const meta = node.metadata;
          const task = byId.get(
            meta?.taskId || meta?.taskSnapshot?.id || node.id
          );
          return task && task.sessionId === undefined;
        })
      ) {
        await restore(session, byId);
        if (unknown.every((t) => t.sessionId !== undefined)) return;
      }
    }
    // 全部查完仍无会话引用的旧记录按快速任务处理。读取异常时保留待查项。
    if (complete) {
      for (const task of unknown) task.sessionId ??= null;
      pool.saveTasks();
    }
  }

  const writing = new Map<string, Promise<void>>();
  async function restoreCold(id: string) {
    const session = await storage.loadSession(id);
    if (session?.id === id) await restore(loadedSession(id) ?? session);
  }

  async function commit(task: MediaTask): Promise<boolean> {
    if (task.sessionId === null || saved.has(task)) return true;
    try {
      if (task.sessionId === undefined) {
        linking ??= linkLegacyTasks().finally(() => {
          linking = undefined;
        });
        await linking;
        return task.sessionId === null || saved.has(task);
      }
      const id = task.sessionId;
      const session = loadedSession(id);
      if (session) {
        const node = session.nodes[task.id];
        if (!node || isRestartInterruptedTask(task)) {
          await restore(session);
          return saved.has(task);
        }
        writeResult(node, task);
        await save(session, [task]);
      } else {
        if (!writing.has(id))
          writing.set(
            id,
            restoreCold(id).finally(() => writing.delete(id))
          );
        await writing.get(id);
      }
      return saved.has(task);
    } catch (error) {
      logger.error("无法确认生成结果已保存，保留任务记录", error, {
        taskId: task.id,
      });
      return false;
    }
  }

  pool.setBeforeRemove(commit);
  async function finish(taskId: string) {
    const task = pool.getTask(taskId);
    if (!task || !pool.isFinished(task)) return;
    saved.delete(task);
    await commit(task);
  }
  return { restore, finish };
}
