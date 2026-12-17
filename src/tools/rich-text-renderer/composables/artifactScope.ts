// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { InjectionKey } from "vue";

/** Nested HTML previews inherit the same isolation as a standalone work. */
export const artifactScopeKey: InjectionKey<{
  capture?: { dark: boolean; warn: (message: string) => void };
}> = Symbol("artifact-scope");
