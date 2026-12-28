// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import variant from "@jitl/quickjs-singlefile-cjs-release-sync";
import {
  newQuickJSWASMModuleFromVariant,
  type QuickJSDeferredPromise,
  type QuickJSHandle,
} from "quickjs-emscripten-core";
import type { ToolArguments } from "../../../shared/runtime/tools";
import { ToolRuntimeError } from "../../tools/types";
import { SCRIPT_LIMITS } from "../../../shared/tool-calling/native-directory";

/** Only settled business errors may be handled inside the guest. */
export class ToolCallFailure extends Error {
  constructor(
    message: string,
    readonly code?: string,
    readonly taskId?: string
  ) {
    super(message);
  }
}

let engine: ReturnType<typeof newQuickJSWASMModuleFromVariant> | undefined;
type Job = {
  name: string;
  args: ToolArguments;
  promise: QuickJSDeferredPromise;
};

/** QuickJS owns all guest objects. Only JSON strings cross the WASM boundary. */
export async function runToolScript(
  code: string,
  invoke: (
    name: string,
    args: ToolArguments,
    reserveCall: (name: string) => void,
    childSignal: AbortSignal
  ) => Promise<unknown>,
  signal: AbortSignal
): Promise<string> {
  signal.throwIfAborted();
  const module = await (engine ??= newQuickJSWASMModuleFromVariant(variant));
  const vm = module.newContext();
  const runtime = vm.runtime;
  runtime.setMemoryLimit(SCRIPT_LIMITS.memoryMiB * 1024 * 1024);
  runtime.setMaxStackSize(SCRIPT_LIMITS.stackKiB * 1024);
  let until = performance.now() + SCRIPT_LIMITS.computeMs;
  runtime.setInterruptHandler(
    () => signal.aborted || performance.now() >= until
  );
  // A fatal step must also release sibling approval waits, without cancelling the chat.
  const stop = new AbortController();
  const childSignal = AbortSignal.any([signal, stop.signal]);
  const queue: Job[] = [];
  const pending = new Set<QuickJSDeferredPromise>();
  const active = new Set<Promise<void>>();
  const finished: { job: Job; value?: unknown; failure?: ToolCallFailure }[] =
    [];
  let fatal: Error | undefined;
  let remaining = Number(SCRIPT_LIMITS.calls);
  function reserveCall(name: string) {
    if (!remaining) {
      fatal = new Error(
        `子调用已达 ${SCRIPT_LIMITS.calls} 次上限，未执行 ${name}`
      );
      throw fatal;
    }
    remaining--;
  }
  function start(job: Job) {
    const task = (async () => {
      try {
        const value = await invoke(
          job.name,
          job.args,
          reserveCall,
          childSignal
        );
        finished.push({ job, value });
      } catch (error) {
        if (error instanceof ToolCallFailure)
          finished.push({ job, failure: error });
        else {
          fatal ??= error instanceof Error ? error : new Error(String(error));
          stop.abort(fatal);
        }
      }
    })().finally(() => active.delete(task));
    active.add(task);
  }
  function settle({ job, value, failure }: (typeof finished)[number]) {
    const handle = failure
      ? vm.newError(failure.message)
      : vm.newString(JSON.stringify(value ?? null));
    try {
      if (failure) {
        for (const [key, data] of [
          ["code", failure.code],
          ["taskId", failure.taskId],
        ] as const) {
          if (data)
            vm.newString(data).consume((v) => vm.setProp(handle, key, v));
        }
        job.promise.reject(handle);
      } else job.promise.resolve(handle);
    } finally {
      handle.dispose();
      job.promise.dispose();
      pending.delete(job.promise);
    }
  }
  let main: QuickJSHandle | undefined;
  try {
    const submit = vm.newFunction("submit", (key, json) => {
      if (
        !key ||
        !json ||
        vm.typeof(key) !== "string" ||
        vm.typeof(json) !== "string"
      )
        throw new Error("call 需要方法名和参数对象");
      const name = vm.getString(key);
      reserveCall(name);
      const args = JSON.parse(vm.getString(json));
      if (!args || typeof args !== "object" || Array.isArray(args))
        throw new Error("工具参数须为对象");
      const promise = vm.newPromise();
      pending.add(promise);
      queue.push({ name, args, promise });
      return promise.handle.dup();
    });
    vm.setProp(vm.global, "__submit", submit);
    submit.dispose();
    vm.newFunction("remainingCalls", () => vm.newNumber(remaining)).consume(
      (fn) => vm.setProp(vm.global, "remainingCalls", fn)
    );
    const source =
      '(async (send)=>{ "use strict"; delete globalThis.__submit; const call=async (name,args={})=>JSON.parse(await send(name,JSON.stringify(args))); const result=await (async()=>{\n' +
      code +
      "\n})(); return JSON.stringify(result??null); })(__submit)";
    try {
      main = vm.unwrapResult(
        vm.evalCode(source, "tools.js", { type: "global" })
      );
    } catch (error) {
      // The async wrapper occupies one line before the supplied function body.
      const line =
        error instanceof Error && error.stack?.match(/tools\.js:(\d+)/);
      if (line && error instanceof Error)
        throw new Error(
          `脚本第 ${Math.max(1, Number(line[1]) - 1)} 行：${error.message}`
        );
      throw error;
    }
    for (;;) {
      signal.throwIfAborted();
      vm.unwrapResult(runtime.executePendingJobs(256));
      if (fatal) throw fatal;
      if (performance.now() >= until) throw new Error("编排脚本计算超时");
      const state = vm.getPromiseState(main);
      if (state.type === "rejected") vm.unwrapResult(state);
      if (state.type === "fulfilled") {
        if (state.notAPromise) throw new Error("请提供异步函数体");
        try {
          const result = vm.getString(state.value);
          await Promise.all(active);
          signal.throwIfAborted();
          if (fatal) throw fatal;
          // Only an unfinished script can request more work. Never drain queued
          // writes just because the guest returned before awaiting them.
          if (queue.length)
            throw new Error(
              "脚本提前返回。请用 await 等待调用，需逐项核对结果时用 Promise.allSettled"
            );
          return result;
        } finally {
          state.value.dispose();
        }
      }
      if (runtime.hasPendingJob()) continue;
      while (queue.length && active.size < SCRIPT_LIMITS.concurrency && !fatal)
        start(queue.shift()!);
      if (!active.size) throw new Error("脚本正在等待无法完成的 Promise");
      // Only this loop touches QuickJS. Each completion frees a slot immediately.
      await Promise.race(active);
      signal.throwIfAborted();
      if (fatal) throw fatal;
      until = performance.now() + SCRIPT_LIMITS.computeMs;
      for (const result of finished.splice(0)) settle(result);
    }
  } catch (error) {
    if (!queue.length) throw error;
    const counts = new Map<string, number>();
    for (const { name } of queue) counts.set(name, (counts.get(name) ?? 0) + 1);
    const methods = Array.from(counts, ([method, count]) => ({
      method,
      count,
    }));
    const reason = signal.aborted
      ? "调用已取消"
      : error instanceof Error
        ? error.message
        : String(error);
    throw new ToolRuntimeError(
      "SCRIPT_UNDISPATCHED_CALLS",
      `${reason}。队列中有 ${queue.length} 次调用未派发（${methods.map(({ method, count }) => `${method} ×${count}`).join("、")}）`,
      { count: queue.length, methods }
    );
  } finally {
    if (active.size) stop.abort();
    await Promise.all(active);
    main?.dispose();
    for (const promise of pending) promise.dispose();
    vm.dispose();
  }
}
