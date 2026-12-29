// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

const DEFAULT_FRAME_LIMIT = 30;

/**
 * Wait for a lazily mounted dispatch link, then bring it into view and focus it.
 * Message processes and reading rows mount their bodies after layout/visibility
 * notifications, so the link is not guaranteed to exist in the next microtask.
 */
export async function focusExternalTaskLink(options: {
  resolveRoot: () => ParentNode | undefined;
  taskId: string;
  isCurrent: () => boolean;
  maxFrames?: number;
}): Promise<boolean> {
  const maxFrames = options.maxFrames ?? DEFAULT_FRAME_LIMIT;
  for (let frame = 0; frame <= maxFrames; frame++) {
    if (!options.isCurrent()) return false;
    const link = Array.from(
      options
        .resolveRoot()
        ?.querySelectorAll<HTMLElement>("[data-external-task-link]") ?? []
    ).find((element) => element.dataset.externalTaskLink === options.taskId);
    if (link) {
      link.focus({ preventScroll: true });
      if (link.ownerDocument.activeElement === link) {
        link.scrollIntoView({ block: "nearest", inline: "nearest" });
        return true;
      }
    }
    if (frame === maxFrames) break;
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => resolve())
    );
  }
  return false;
}
