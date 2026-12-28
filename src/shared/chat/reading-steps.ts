// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { getMessageReasoning } from "./content";
import { exposed, silent, stepsTitle, toolStep } from "./message-steps";
import type { SessionReadingOptions } from "./session-reading";
import type { ChatMessageNode } from "./types/message";
import { readingStepMode } from "./export-roles";

interface ReadingGroup {
  label: string;
  details?: ChatMessageNode[];
}

function stepKind(node: ChatMessageNode) {
  const meta = node.metadata;
  if (meta?.isCompressionNode || meta?.vcpResponse?.toolStatus === "error")
    return;
  if (meta?.vcpResponse?.kind === "tool")
    return exposed(node) ? undefined : "tool";
  if (!silent(node)) return;
  if (toolStep(node) || meta?.vcpResponse?.toolRequest) return "tool";
  if (getMessageReasoning(node).trim()) return "reasoning";
}

function keepStep(
  step: ReturnType<typeof stepKind>,
  mode: SessionReadingOptions["stepMode"],
  includeReasoning = true
) {
  return (
    !step || (mode !== "omit" && (step !== "reasoning" || includeReasoning))
  );
}

/** The picker lists individual source rows even when the reader folds them into a group. */
export function includesReadingStep(
  node: ChatMessageNode,
  mode: SessionReadingOptions["stepMode"],
  includeReasoning = true
) {
  if (!mode || mode === "full" || (mode !== "omit" && includeReasoning))
    return true;
  return keepStep(stepKind(node), mode, includeReasoning);
}

/** Consume the original order before role filtering. An excluded interjection still ends a run. */
export function projectReadingSteps(
  nodes: Iterable<ChatMessageNode>,
  options: SessionReadingOptions,
  signal?: AbortSignal,
  treeHidden?: ReadonlySet<string>
) {
  const text = options.readingFormat === "text";
  const mode = options.bodyOnly
    ? "full"
    : readingStepMode(options.stepMode, text);
  const visible: ChatMessageNode[] = [];
  const ids = options.nodeIds && new Set(options.nodeIds);

  const groups = new Map<ChatMessageNode, ReadingGroup>();
  let members: ChatMessageNode[] = [];
  const flush = () => {
    if (!members.length) return;
    const title = stepsTitle(members).replace(/[\r\n]+/g, " ");
    const label = text
      ? title
      : title
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;");
    groups.set(
      members[0],
      mode === "fold"
        ? { label: `<details><summary>${label}</summary>`, details: members }
        : { label: `〔${label}〕` }
    );
    visible.push(members[0]);
    members = [];
  };
  for (const node of nodes) {
    signal?.throwIfAborted();
    if (treeHidden?.has(node.id)) {
      flush();
      continue;
    }
    const selected =
      (!ids || ids.has(node.id)) &&
      (!options.roles || options.roles.includes(node.role));
    const step = mode !== "full" && stepKind(node);
    if (!step) flush();
    if (selected) {
      if (!step) visible.push(node);
      else if (keepStep(step, mode, options.includeReasoning))
        members.push(node);
    }
    if (treeHidden && node.childrenIds.length !== 1) flush();
  }
  flush();
  return { visible, groups, grouped: mode !== "full" };
}
