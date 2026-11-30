// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import path from "node:path";
import { JsonDocumentFile } from "../../backend/storage/json-document";
import { applicationPath } from "./application-files";

export async function getToolWorkDirectory(root: string): Promise<string> {
  const settings = new JsonDocumentFile({
    root,
    file: "app-settings/settings.json",
    code: "APP_SETTINGS",
    label: "应用设置",
  });
  const { value } = await settings.read();
  const custom = value.customToolWorkDir;
  if (custom === undefined || custom === "")
    return applicationPath(root, "workspace");
  if (
    typeof custom !== "string" ||
    !path.isAbsolute(custom) ||
    custom.includes("\0")
  )
    throw Error("工具工作目录无效，请在「数据与存储」中重新选择目录");
  return path.resolve(custom);
}
