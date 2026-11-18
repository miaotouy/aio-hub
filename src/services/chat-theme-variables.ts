// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { backgroundJsRuntimeBridge } from "./background-js-runtime-bridge";

/** Capture only values representable by cssvar; a decorative asset URL must not block a command. */
function captureChatThemeVariables(): Record<string, string> {
  const style = getComputedStyle(document.documentElement);
  const variables: Record<string, string> = {};
  let count = 0;
  for (let i = 0; i < style.length && count < 4096; i++) {
    const name = style.item(i);
    if (!name.startsWith("--") || name.length > 256) continue;
    const value = style.getPropertyValue(name).trim();
    if (value.length > 4096) continue;
    variables[name] = value;
    count++;
  }
  return variables;
}

/** Use a single wire request so another window cannot replace the macro input between calls. */
export function chatWindowTransport(
  themedMethod:
    "chat.previewContext" | "chat.submitGeneration" | "chat.measureInputTokens"
) {
  return {
    call<T>(method: string, payload: object): Promise<T> {
      const input =
        method === themedMethod
          ? { ...payload, themeVariables: captureChatThemeVariables() }
          : payload;
      return backgroundJsRuntimeBridge.call<T>(
        method,
        JSON.parse(JSON.stringify(input)),
        120_000
      );
    },
  };
}
