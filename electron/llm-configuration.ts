// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { LlmConfiguration as ConfigurationRuntime } from "../src/llm-apis/configuration/configurationRuntime";
import { NodeConfigurationStorage } from "../src/background-runtime/host/configuration-storage";

/** Compatibility constructor for host adapters and existing fixture consumers. */
export class LlmConfiguration extends ConfigurationRuntime {
  constructor(root: string) {
    super(new NodeConfigurationStorage(root));
  }
}
