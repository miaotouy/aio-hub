// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { readFile } from "node:fs/promises";
import {
  DEFAULT_MEDIA_CONCURRENCY,
  MEDIA_SETTINGS_FILE,
  MEDIA_SETTINGS_MODULE,
} from "../../shared/runtime/media-concurrency";
import { applicationPath } from "./application-files";

export async function readMediaConcurrency(root: string): Promise<unknown> {
  try {
    const content = await readFile(
      applicationPath(root, `${MEDIA_SETTINGS_MODULE}/${MEDIA_SETTINGS_FILE}`),
      "utf8"
    );
    return (
      JSON.parse(content.replace(/^\uFEFF/, ""))?.maxConcurrentTasks ??
      DEFAULT_MEDIA_CONCURRENCY
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return DEFAULT_MEDIA_CONCURRENCY;
    throw error;
  }
}
