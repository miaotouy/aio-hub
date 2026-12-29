// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import path from "node:path";
import { JsonDocumentFile } from "../../backend/storage/json-document";
import { applicationPath } from "./application-files";

export async function readStorageSettings(root: string) {
  const { value } = await new JsonDocumentFile({
    root,
    file: "app-settings/settings.json",
    code: "APP_SETTINGS",
    label: "应用设置",
  }).read();
  return value;
}

export function storageDirectory(
  root: string,
  directory: "assets" | "workspace",
  custom: unknown
) {
  if (custom === undefined || custom === "")
    return applicationPath(root, directory);
  if (
    typeof custom !== "string" ||
    !path.isAbsolute(custom) ||
    (process.platform === "win32" && /^[\\/](?![\\/])/.test(custom)) ||
    custom.includes("\0")
  ) {
    const label = directory === "assets" ? "资产存储目录" : "工具工作目录";
    throw Error(label + "无效，请在「数据与存储」中重新选择目录");
  }
  return path.resolve(custom);
}
