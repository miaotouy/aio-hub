// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

/** Build-time help data. Keep values independent of Vue, stores and host APIs. */
export interface ManualLocation {
  path: string;
  query?: Record<string, string>;
}

export interface ManualDestination {
  id: string;
  label: string;
  description?: string;
  /** Only provide a location when the application supports this deep link. */
  location?: ManualLocation;
  /** Steps to reach an editor, dialog or control inside the page. */
  entry?: string;
  condition?: string;
  /** Paths relative to docs/, with optional Markdown anchors. */
  documents?: string[];
}

export interface ManualGuide {
  documents?: string[];
  keywords?: string[];
  destinations?: ManualDestination[];
  operationMap?: ManualOperationMap;
}

export interface ManualInput {
  label: string;
  description?: string;
  condition?: string;
  options?: string[];
  range?: string;
}

/** Stable documentation IDs, independent of DOM structure or event handler names. */
export interface ManualOperation {
  id: string;
  label: string;
  kind: "workspace" | "group" | "dialog" | "action";
  entry: string;
  condition?: string;
  result?: string;
  /** Inherited by children, unless they declare their own persistence semantics. */
  persistence?: string;
  confirmation?: string;
  location?: ManualLocation;
  /** Repository-relative source paths; inherited by children. */
  sources?: string[];
  inputs?: ManualInput[];
  children?: ManualOperation[];
}

export interface ManualWorkflow {
  id: string;
  label: string;
  goal: string;
  steps: Array<{ operation: string; instruction: string }>;
}

export interface ManualOperationMap {
  summary: string;
  operations: ManualOperation[];
  workflows: ManualWorkflow[];
}

export interface SettingManual {
  /** Human-readable explanation of dynamic visibility or availability. */
  condition?: string;
  effect?: string;
  documents?: string[];
}

export function manualLocationHref(location: ManualLocation): string {
  const query = Object.entries(location.query ?? {})
    .map(
      ([key, value]) =>
        `${encodeURIComponent(key)}=${encodeURIComponent(value)}`
    )
    .join("&");
  return location.path + (query ? `?${query}` : "");
}
