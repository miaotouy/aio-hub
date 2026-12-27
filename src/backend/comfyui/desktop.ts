// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { setTimeout as delay } from "node:timers/promises";
import { openComfyDesktop } from "../../background-runtime/host/comfy-desktop";
import { abortable } from "../../shared/runtime/abort";
import { fail } from "./app";
import { isComfyStats, refused } from "./connection";

export async function localComfyReady(port: number, signal: AbortSignal) {
  let response: Response;
  try {
    response = await fetch(`http://127.0.0.1:${port}/system_stats`, {
      redirect: "manual",
      credentials: "omit",
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
    });
  } catch (error) {
    signal.throwIfAborted();
    if (refused(error)) return false;
    fail(`本机端口 ${port} 无响应，请检查 ComfyUI 服务状态`);
  }
  if (!response.ok) {
    await response.body?.cancel();
    fail(
      `本机端口 ${port} 返回 HTTP ${response.status}，请检查 ComfyUI 端口和访问权限`
    );
  }
  if (!isComfyStats(await response.json().catch(() => null)))
    fail(`本机端口 ${port} 已被占用，请核对 Comfy Desktop 中的 ComfyUI 端口`);
  return true;
}

async function start(port: number, signal: AbortSignal) {
  try {
    await openComfyDesktop(signal);
  } catch {
    signal.throwIfAborted();
    fail(`无法打开 Comfy Desktop，请检查安装位置或手动启动本机 ${port}`);
  }
  do {
    await delay(1000, undefined, { signal });
  } while (!(await localComfyReady(port, signal)));
}

// The desktop owns the process. Only the wait belongs to the requesting tasks.
const pending = new Map<
  number,
  {
    controller: AbortController;
    promise: Promise<void>;
    users: number;
  }
>();

export async function ensureDesktop(
  port: number,
  seconds: number,
  signal: AbortSignal,
  waiting: () => void
) {
  signal.throwIfAborted();
  const deadline = AbortSignal.timeout(seconds * 1000);
  const caller = AbortSignal.any([signal, deadline]);
  try {
    if (await localComfyReady(port, caller)) return;
    caller.throwIfAborted();
    waiting();
    let startup = pending.get(port);
    if (!startup) {
      const controller = new AbortController();
      startup = {
        controller,
        promise: start(port, controller.signal),
        users: 0,
      };
      pending.set(port, startup);
    }
    startup.users++;
    try {
      await abortable(startup.promise, caller);
    } finally {
      if (--startup.users === 0) {
        pending.delete(port);
        startup.controller.abort();
      }
    }
  } catch (error) {
    signal.throwIfAborted();
    if (deadline.aborted)
      fail(
        `等待 ${seconds} 秒后本机 ${port} 仍未就绪。请在 Comfy Desktop 启动对应实例，核对端口并开启「自动启动」。工作流尚未提交。`
      );
    throw error;
  }
}
