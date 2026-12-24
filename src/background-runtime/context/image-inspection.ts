// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import path from "node:path";
import { Readable } from "node:stream";
import { runCapturedProcess } from "../host/process-runner";

export interface ImageInfo {
  width: number;
  height: number;
  format: string;
  alpha: boolean;
  transparent_ratio: number;
}

type ImageView = "auto" | "contrast" | "info";
type Inspection = { images: ImageInfo[]; preview?: string };

export async function inspectImages(
  root: string,
  inputs: Buffer[],
  view: ImageView,
  signal: AbortSignal
): Promise<Inspection> {
  signal.throwIfAborted();
  if (!inputs.length) return { images: [] };
  const sizes = inputs.map((input) => input.byteLength);
  if (
    sizes.length > 12 ||
    sizes.reduce((sum, size) => sum + size, 0) > 64 * 1024 ** 2
  )
    throw new Error("每次最多检视 12 张图片，总大小不得超过 64 MiB");
  const empty = sizes.indexOf(0);
  if (empty >= 0) throw new Error(`第 ${empty + 1} 张图片内容为空`);

  const runtimeRoot = path.resolve(root);
  try {
    const result = await runCapturedProcess(
      process.execPath,
      [
        "--no-env-file",
        path.join(runtimeRoot, "pdf-runtime/image-inspection.mjs"),
        JSON.stringify({ sizes, view }),
      ],
      {
        cwd: runtimeRoot,
        signal,
        timeoutMs: 30_000,
        inheritEnv: false,
        env: { DISABLE_SYSTEM_FONTS_LOAD: "1" },
        // A 2048² RGBA PNG can exceed 21 MiB after Base64 encoding.
        maxOutputBytes: 24 * 1024 ** 2,
        onStdin(stdin) {
          const source = Readable.from(inputs.slice());
          stdin.once("close", () => source.destroy());
          source.pipe(stdin);
        },
      }
    );
    signal.throwIfAborted();
    if (result.exitCode !== 0)
      throw new Error("图片检视失败，请检查应用运行库后重试");
    const { images, preview, error } = JSON.parse(
      result.stdout
    ) as Partial<Inspection> & {
      error?: string;
    };
    if (error || images?.length !== sizes.length)
      throw new Error(error || "图片检视结果数量不一致");
    return preview ? { images, preview } : { images };
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  }
}
