// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createInterface } from "node:readline";
import { NativeLibrary } from "./host/native-library";
const library = new NativeLibrary();
const reply = (id: number, type: "result" | "error", data: unknown) =>
  process.stdout.write(JSON.stringify({ id, type, data }) + "\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  let id: number | undefined;
  try {
    const input = JSON.parse(line);
    id = input.id;
    if (input.method === "shutdown") {
      // Process exit preserves libraries with active native threads; the OS reclaims them.
      process.exit(0);
    }
    if (!Number.isSafeInteger(id)) throw new Error("请求身份无效");
    if (input.method === "load") {
      if (typeof input.params?.library !== "string")
        throw new Error("原生库路径无效");
      library.load(input.params.library);
      reply(id!, "result", { loaded: true });
    } else if (input.method === "invoke") {
      const { method, payload } = input.params ?? {};
      if (
        typeof method !== "string" ||
        typeof payload !== "string" ||
        method.includes("\0") ||
        payload.includes("\0")
      )
        throw new Error("原生插件请求无效");
      const text = library.invoke(method, payload);
      let result: unknown;
      try {
        result = JSON.parse(text);
      } catch {
        result = text;
      }
      reply(id!, "result", result);
    } else throw new Error("原生插件内部方法无效");
  } catch {
    if (id !== undefined)
      reply(id, "error", "原生库加载或调用失败，请检查插件文件及运行配置");
    else process.exitCode = 1;
  }
});
