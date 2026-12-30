// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

/** A detached composer is opened with its originating workspace in window metadata. */
export function chatWorkspaceWindowLabel(
  windowType: string,
  windowLabel: string
): string {
  if (windowType !== "detached-component") return windowLabel;
  const config = new URLSearchParams(window.location.search).get("config");
  if (config) {
    try {
      const label = JSON.parse(config)?.metadata?.chatWorkspaceWindowLabel;
      if (typeof label === "string" && label) return label;
    } catch {
      // Older detached windows may not have the workspace metadata.
    }
  }
  return "main";
}
