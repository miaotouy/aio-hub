// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { backendPluginClient } from "./backend-plugin-client";
/** Compatibility client; Bun owns the persisted policy. */
class PluginStateService {
  async initialize() {
    await backendPluginClient.readStates();
  }
  async isEnabled(id: string) {
    return (await backendPluginClient.readStates()).enabledStates[id] ?? true;
  }
  async setEnabled(id: string, enabled: boolean) {
    await this.setBatch({ [id]: enabled });
  }
  async setBatch(states: Record<string, boolean | null>) {
    const before = await backendPluginClient.readStates();
    await backendPluginClient.saveStates({
      operationId: crypto.randomUUID(),
      expectedRevision: before.revision,
      states,
    });
  }
  async remove(id: string) {
    await this.setBatch({ [id]: null });
  }
  async getAllStates() {
    return (await backendPluginClient.readStates()).enabledStates;
  }
}
export const pluginStateService = new PluginStateService();
