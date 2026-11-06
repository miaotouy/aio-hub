// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { LlmKeyState as SharedKeyState } from "../src/llm-apis/configuration/keyStateRuntime";
import { NodeKeyStateStorage } from "../src/background-runtime/host/configuration-storage";
import type { KeyStateSnapshot } from "../src/llm-apis/configuration/keyProtocol";
/** Compatibility constructor for fixtures and remaining host adapters. */
export class LlmKeyState extends SharedKeyState {
  constructor(root: string, publish?: (snapshot: KeyStateSnapshot) => void) {
    super(new NodeKeyStateStorage(root), publish);
  }
}
