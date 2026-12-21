// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
// Vite loads development plugin source here. Installed bundles use the import map.
import { pluginManager as manager } from "./plugin-manager";
import { execute as submit, type ToolCall } from "./executor";
import { query as read } from "./plugin-sdk";
export * from "./plugin-sdk";

function developmentId(id: string) {
  const dev = manager.getPlugin(`${id}-dev`);
  return dev?.devMode ? dev.id : id;
}
export function query<T = unknown>(call: ToolCall) {
  return read<T>({ ...call, service: developmentId(call.service) });
}
export function execute<T = unknown>(call: ToolCall) {
  return submit<T>({ ...call, service: developmentId(call.service) });
}
export function executeMany<T = unknown>(calls: ToolCall[]) {
  return Promise.all(calls.map((call) => execute<T>(call)));
}
export const pluginManager = {
  getPlugin: (id: string) => manager.getPlugin(developmentId(id)),
  createPluginContext: (id: string) =>
    manager.createPluginContext(developmentId(id)),
};
