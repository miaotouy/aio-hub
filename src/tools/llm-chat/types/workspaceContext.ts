// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ComputedRef, InjectionKey } from "vue";
export const CHAT_WORKSPACE_CONTEXT: InjectionKey<{
  paneVisible: ComputedRef<boolean>;
  revealPane: () => void;
  beforeReattach: () => Promise<void>;
}> = Symbol("ChatWorkspace");
