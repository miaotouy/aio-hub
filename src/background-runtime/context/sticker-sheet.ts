// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import path from "node:path";
import { runCapturedProcess } from "../host/process-runner";
import type { SheetRequest } from "../../shared/sticker-sheet";

export async function splitStickerSheet(
  root: string,
  bytes: Uint8Array,
  request: SheetRequest,
  signal: AbortSignal
) {
  const result = await runCapturedProcess(
    process.execPath,
    [
      "--no-env-file",
      path.join(root, "pdf-runtime/sticker-sheet.mjs"),
      JSON.stringify(request),
    ],
    {
      cwd: root,
      signal,
      timeoutMs: 25000,
      inheritEnv: false,
      input: bytes,
      maxOutputBytes: 96 * 1024 * 1024,
    }
  );
  if (result.exitCode !== 0)
    throw Error("拼图处理失败，请检查应用运行库后重试");
  const { images, error } = JSON.parse(result.stdout) as {
    images?: string[];
    error?: string;
  };
  if (error || !images || images.length !== request.cells.length)
    throw Error(error || "切片数量与所选格数不一致");
  return images.map((data) => Buffer.from(data, "base64"));
}
