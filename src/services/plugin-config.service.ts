// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { backendPluginClient } from "./backend-plugin-client";
import type {
  PluginManifest,
  PluginSettingsAPI,
  SettingsSchema,
} from "./plugin-types";
/** SDK facade with a disposable schema cache; values and writes belong to Bun. */
class PluginConfigService {
  private schemas = new Map<string, SettingsSchema>();
  async initPluginConfig(manifest: PluginManifest, customId?: string) {
    await this.readSnapshot(customId ?? manifest.id);
  }
  async readSnapshot(id: string) {
    const value = await backendPluginClient.readSettings(id);
    if (value.schema) this.schemas.set(id, value.schema);
    else this.schemas.delete(id);
    return value;
  }
  async getValue<T = unknown>(id: string, key: string): Promise<T | undefined> {
    return (await this.readSnapshot(id)).values[key] as T | undefined;
  }
  async setValue(id: string, key: string, value: unknown) {
    const before = await this.readSnapshot(id);
    await backendPluginClient.saveSettings({
      id,
      operationId: crypto.randomUUID(),
      expectedRevision: before.revision,
      schemaRevision: before.schemaRevision,
      values: { [key]: value },
    });
  }
  async getFullConfig(id: string): Promise<Record<string, any>> {
    return (await this.readSnapshot(id)).values;
  }
  async getAll(id: string): Promise<Record<string, any>> {
    return (await this.readSnapshot(id)).publicValues;
  }
  getSchema(id: string) {
    return this.schemas.get(id);
  }
  removePluginConfig(id: string) {
    this.schemas.delete(id);
  }
  createPluginSettingsAPI(id: string): PluginSettingsAPI {
    const target =
      import.meta.env.DEV &&
      !id.endsWith("-dev") &&
      this.schemas.has(id + "-dev")
        ? id + "-dev"
        : id;
    return {
      get: <T = any>(key: string) => this.getValue<T>(target, key),
      getAll: () => this.getFullConfig(target),
      set: (key, value) => this.setValue(target, key, value),
    };
  }
}
export const pluginConfigService = new PluginConfigService();
