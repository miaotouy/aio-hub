// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  ChannelModelServices,
  type ModelServicePorts,
} from "../src/llm-apis/execution/modelServices";
import { createNodeLlmTransport } from "./llm-transport";
import { BackgroundHostClient } from "./background-host-client";
import type { LlmProfilesSnapshot } from "../src/llm-apis/configuration/profiles";
/** Compatibility assembly for existing context fixtures and the Node utility host. */
export class BackgroundModelServices extends ChannelModelServices {
  constructor(
    host: BackgroundHostClient,
    diagnostics: ModelServicePorts["diagnostics"],
    configuration?: { load(): Promise<LlmProfilesSnapshot> },
    keys: ModelServicePorts["keys"] = host.keys
  ) {
    super({
      loadConfiguration: (signal) =>
        configuration
          ? configuration.load()
          : host.call("llm.configuration.load", undefined, signal),
      keys,
      diagnostics,
      createTransport: (scope) =>
        createNodeLlmTransport({
          getProxy: () => scope.proxy,
          resolveProxy: (url) =>
            host.call("llm.proxy.resolve", { url }, scope.signal),
        }),
    });
  }
}
