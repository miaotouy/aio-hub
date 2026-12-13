// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { readFile } from "@/platform/native/fs";
import { extractPngTextChunks } from "@/utils/pngMetadataReader";

export async function readWorkflow(file: File | string) {
  const name =
    typeof file === "string" ? file.split(/[\\/]/).pop()! : file.name;
  if (!/\.(json|png)$/i.test(name)) throw Error("请选择 JSON 或 PNG 文件");
  const bytes =
    typeof file === "string" ? await readFile(file) : await file.arrayBuffer();
  if (/\.json$/i.test(name)) {
    const json = new TextDecoder().decode(bytes);
    if (!json.trim()) throw Error("工作流文件为空");
    return { name, json };
  }
  const { workflow, prompt } = await extractPngTextChunks(bytes);
  if (!workflow && !prompt)
    throw Error(
      "这张 PNG 没有工作流信息，请选择 ComfyUI 保存的原图或工作流 JSON"
    );
  try {
    return {
      name,
      json: JSON.stringify({
        workflow: workflow ? JSON.parse(workflow) : undefined,
        prompt: prompt ? JSON.parse(prompt) : undefined,
      }),
    };
  } catch {
    throw Error("PNG 中的工作流数据损坏，请重新导出");
  }
}
