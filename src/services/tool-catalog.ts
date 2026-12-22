// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { shallowRef } from "vue";
import { backendToolsClient } from "./backend-tools-client";
import { createModuleLogger } from "@/utils/logger";
import type { ToolDescriptor } from "@/shared/runtime/tools";

const logger = createModuleLogger("services/tool-catalog");

/** A disposable view projection. Definitions and enabled state belong to Bun. */
export function createToolCatalogClient(
  load: () => Promise<ToolDescriptor[]> = () => backendToolsClient.list()
) {
  const snapshot = shallowRef<readonly ToolDescriptor[]>([]);
  let pending: Promise<void> | undefined;
  const initialized = shallowRef(false);
  let revision = 0;
  const error = shallowRef<string>();
  const listeners = new Set<() => void>();
  return {
    snapshot,
    error,
    version: () => revision,
    isReady: () => initialized.value,
    list: () => snapshot.value,
    get: (id: string) => snapshot.value.find((tool) => tool.id === id),
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    // An in-flight read may predate the backend change. Concurrent invalidations
    // join one follow-up read, including when the first request failed.
    refreshAfterChange(): Promise<void> {
      const refresh = () => this.refresh();
      return pending ? pending.then(refresh, refresh) : refresh();
    },
    refresh(): Promise<void> {
      return (pending ??= Promise.resolve()
        .then(load)
        .then((value) => {
          snapshot.value = value;
          initialized.value = true;
          error.value = undefined;
          revision++;
          for (const listener of listeners) {
            try {
              listener();
            } catch (failure) {
              logger.warn("工具目录订阅处理失败", failure);
            }
          }
        })
        .catch((failure) => {
          error.value =
            failure instanceof Error
              ? failure.message
              : "后台工具连接失败，请重试";
          throw failure;
        })
        .finally(() => {
          pending = undefined;
        }));
    },
  };
}
export const toolCatalog = createToolCatalogClient();
