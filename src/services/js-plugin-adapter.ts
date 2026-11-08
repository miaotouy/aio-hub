// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { PluginProxy, PluginManifest } from "./plugin-types";
import type { ServiceMetadata } from "./types";
import type { ToolArguments } from "../shared/runtime/tools";
import { backendToolsClient } from "./backend-tools-client";
import { pluginManager } from "./plugin-manager";
/** Compatibility facade; shared Bun services own module activation and execution. */
export class JsPluginAdapter implements PluginProxy {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  iconUrl?: string;
  constructor(
    readonly manifest: PluginManifest,
    readonly installPath: string,
    readonly devMode = false
  ) {
    this.id = manifest.id + (devMode ? "-dev" : "");
    this.name = manifest.name;
    this.description = manifest.description;
  }
  get enabled() {
    return pluginManager.getPlugin(this.id)?.enabled ?? false;
  }
  async enable() {
    await pluginManager.setEnabled(this.id, true);
  }
  async disable() {
    await pluginManager.setEnabled(this.id, false);
  }
  async initialize() {}
  async dispose() {}
  getMetadata(): ServiceMetadata {
    return (
      pluginManager.getPlugin(this.id)?.getMetadata?.() ?? {
        methods: this.manifest.methods ?? [],
      }
    );
  }
  callPluginMethod(method: string, args: ToolArguments = {}) {
    return backendToolsClient.execute(this.id, method, args);
  }
}
export function createJsPluginProxy(
  manifest: PluginManifest,
  installPath: string,
  devMode = false
): PluginProxy {
  return new Proxy(new JsPluginAdapter(manifest, installPath, devMode), {
    get(target, prop, receiver) {
      if (prop === "then") return undefined;
      if (prop in target) return Reflect.get(target, prop, receiver);
      if (
        typeof prop === "string" &&
        target.getMetadata().methods.some((m) => m.name === prop)
      )
        return (args: ToolArguments = {}) =>
          target.callPluginMethod(prop, args);
    },
  });
}
