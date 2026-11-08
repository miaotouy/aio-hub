// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import { applicationPath } from "../../background-runtime/host/application-files";
import { ToolRuntimeError } from "../tools/types";
/** Read the saved distributed policy without taking ownership of its window save chain. */
export async function readVcpDistributedConfig(root: string) {
  const relative = "vcp-connector/distributed-config.json";
  const target = await applicationPath(root, relative);
  let file;
  try {
    file = await fs.open(target, "r");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
  const fail = (): never => {
    throw new ToolRuntimeError(
      "VCP_CONFIG_INVALID",
      "VCP 节点配置损坏或格式无效，请检查并重新保存节点设置"
    );
  };
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 1024 * 1024) fail();
    const buffer = Buffer.alloc(1024 * 1024 + 1);
    let bytes = 0;
    while (bytes < buffer.length) {
      const read = await file.read(buffer, bytes, buffer.length - bytes, null);
      if (!read.bytesRead) break;
      bytes += read.bytesRead;
    }
    if (bytes > 1024 * 1024) fail();
    let value;
    try {
      value = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(
          buffer.subarray(0, bytes)
        )
      );
    } catch {
      fail();
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) fail();
    for (const key of ["autoRegisterTools", "externalFileTransferEnabled"])
      if (value[key] !== undefined && typeof value[key] !== "boolean") fail();
    for (const key of ["exposedToolIds", "disabledToolIds"])
      if (
        value[key] !== undefined &&
        (!Array.isArray(value[key]) ||
          value[key].length > 10000 ||
          value[key].some(
            (id: unknown) => typeof id !== "string" || id.length > 512
          ))
      )
        fail();
    await applicationPath(root, relative);
    return value as {
      autoRegisterTools?: boolean;
      externalFileTransferEnabled?: boolean;
      exposedToolIds?: string[];
      disabledToolIds?: string[];
    };
  } finally {
    await file.close();
  }
}
