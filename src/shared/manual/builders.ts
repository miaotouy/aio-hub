// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ManualInput, ManualOperation } from "./types";

export const field = (
  label: string,
  description?: string,
  extra: Omit<ManualInput, "label" | "description"> = {}
): ManualInput => ({ label, description, ...extra });

export const action = (
  id: string,
  label: string,
  entry: string,
  result: string,
  extra: Partial<ManualOperation> = {}
): ManualOperation => ({ id, label, kind: "action", entry, result, ...extra });

export const group = (
  id: string,
  label: string,
  entry: string,
  children: ManualOperation[],
  extra: Partial<ManualOperation> = {}
): ManualOperation => ({ id, label, kind: "group", entry, children, ...extra });
