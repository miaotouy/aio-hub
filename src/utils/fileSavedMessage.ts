// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { h } from "vue";
import FileSavedMessage from "@/components/common/FileSavedMessage.vue";
import { customMessage } from "./customMessage";

export function showFileSaved(path: string, label = "文件已保存") {
  return customMessage.success({
    duration: 6500,
    customClass: "top-message--file",
    message: () => h(FileSavedMessage, { path, label }),
  });
}
