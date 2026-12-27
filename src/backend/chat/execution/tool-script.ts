// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import variant from "@jitl/quickjs-singlefile-cjs-release-sync";
import {
  newQuickJSWASMModuleFromVariant,
  type QuickJSDeferredPromise,
  type QuickJSHandle,
} from "quickjs-emscripten-core";
import type { ToolArguments } from "../../../shared/runtime/tools";

let engine: ReturnType<typeof newQuickJSWASMModuleFromVariant> | undefined;
type Job = {
  name: string;
  args: ToolArguments;
  promise: QuickJSDeferredPromise;
};

/** QuickJS owns all guest objects. Only JSON strings cross the WASM boundary. */
export async function runToolScript(
  code: string,
  invoke: (name: string, args: ToolArguments) => Promise<unknown>,
  signal: AbortSignal,
  parallel: boolean
): Promise<string> {
  signal.throwIfAborted();
  const module = await (engine ??= newQuickJSWASMModuleFromVariant(variant));
  const vm = module.newContext();
  const runtime = vm.runtime;
  runtime.setMemoryLimit(24 * 1024 * 1024);
  runtime.setMaxStackSize(512 * 1024);
  let until = performance.now() + 500;
  runtime.setInterruptHandler(
    () => signal.aborted || performance.now() >= until
  );
  const queue: Job[] = [];
  const pending = new Set<QuickJSDeferredPromise>();
  let count = 0;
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
      if (++count > 64) throw new Error("单次编排最多调用 64 次工具");
      const args = JSON.parse(vm.getString(json));
      if (!args || typeof args !== "object" || Array.isArray(args))
        throw new Error("工具参数须为对象");
      const promise = vm.newPromise();
      pending.add(promise);
      queue.push({ name: vm.getString(key), args, promise });
      return promise.handle.dup();
    });
    vm.setProp(vm.global, "__submit", submit);
    submit.dispose();
    const source =
      '(async (send)=>{ "use strict"; delete globalThis.__submit; const call=async (name,args={})=>JSON.parse(await send(name,JSON.stringify(args))); const result=await (async()=>{\n' +
      code +
      "\n})(); return JSON.stringify(result??null); })(__submit)";
    main = vm.unwrapResult(vm.evalCode(source, "tools.js", { type: "global" }));
    for (;;) {
      signal.throwIfAborted();
      vm.unwrapResult(runtime.executePendingJobs(256));
      if (performance.now() >= until) throw new Error("编排脚本计算超时");
      const state = vm.getPromiseState(main);
      if (state.type === "rejected") vm.unwrapResult(state);
      if (state.type === "fulfilled") {
        if (state.notAPromise) throw new Error("请提供异步函数体");
        try {
          return vm.getString(state.value);
        } finally {
          state.value.dispose();
        }
      }
      if (!queue.length) {
        if (runtime.hasPendingJob()) continue;
        throw new Error("脚本正在等待无法完成的 Promise");
      }
      const jobs = queue.splice(0, parallel ? 3 : 1);
      // Settle the entire wave before freeing the VM or starting the next wave.
      const results = await Promise.allSettled(
        jobs.map(({ name, args }) => invoke(name, args))
      );
      signal.throwIfAborted();
      until = performance.now() + 500;
      for (const [i, result] of results.entries()) {
        if (result.status === "rejected") throw result.reason;
        const { promise } = jobs[i];
        const value = vm.newString(JSON.stringify(result.value ?? null));
        try {
          promise.resolve(value);
        } finally {
          value.dispose();
        }
        promise.dispose();
        pending.delete(promise);
      }
    }
  } finally {
    main?.dispose();
    for (const promise of pending) promise.dispose();
    vm.dispose();
  }
}
