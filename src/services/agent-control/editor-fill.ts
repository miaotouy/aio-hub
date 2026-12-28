// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
// Only application-owned editors opt in. Never replace arbitrary contenteditable DOM.
export const editorFills = new WeakMap<
  HTMLElement,
  (text: string) => "filled" | "busy" | "readonly"
>();
