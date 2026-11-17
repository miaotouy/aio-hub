// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { backgroundJsRuntimeBridge } from "./background-js-runtime-bridge";

/** Publish display data only; macro execution remains owned by Bun. */
export async function syncChatThemeVariables(): Promise<void> {
  const style = getComputedStyle(document.documentElement);
  const variables: Record<string, string> = {};
  for (let i = 0; i < style.length; i++) {
    const name = style.item(i);
    if (name.startsWith("--"))
      variables[name] = style.getPropertyValue(name).trim();
  }
  await backgroundJsRuntimeBridge.call("chat.updateThemeVariables", {
    variables,
  });
}
