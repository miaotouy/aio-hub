// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import path from "node:path";
const queues = new Map<string, Promise<unknown>>();
/** Settings precede packages whenever both business namespaces are held. */
export function withPluginRepositoryQueue<T>(
  root: string,
  namespace: "settings" | "packages",
  action: () => Promise<T>
): Promise<T> {
  const absolute = path.resolve(root);
  const key =
    (process.platform === "win32" ? absolute.toLowerCase() : absolute) +
    ":" +
    namespace;
  const task = (queues.get(key) ?? Promise.resolve())
    .catch(() => {})
    .then(action);
  queues.set(key, task);
  void task
    .finally(() => {
      if (queues.get(key) === task) queues.delete(key);
    })
    .catch(() => {});
  return task;
}
