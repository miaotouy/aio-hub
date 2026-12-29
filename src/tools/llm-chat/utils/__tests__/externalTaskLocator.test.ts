// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { expect, it, vi } from "vitest";
import { focusExternalTaskLink } from "../externalTaskLocator";

function createTaskLink(taskId: string) {
  const link = document.createElement("a");
  link.href = "#";
  link.dataset.externalTaskLink = taskId;
  const scrollIntoView = vi.fn();
  const focus = vi.fn(link.focus.bind(link));
  Object.defineProperties(link, {
    scrollIntoView: { value: scrollIntoView },
    focus: { value: focus },
  });
  return { link, scrollIntoView, focus };
}

it("waits for the requested dispatch even when a sibling link is already visible", async () => {
  const root = document.createElement("div");
  const sibling = createTaskLink("task-2");
  const { link, scrollIntoView, focus } = createTaskLink("task-1");
  root.append(sibling.link);
  document.body.append(root);
  requestAnimationFrame(() => requestAnimationFrame(() => root.append(link)));
  try {
    await expect(
      focusExternalTaskLink({
        resolveRoot: () => root,
        taskId: "task-1",
        isCurrent: () => true,
        maxFrames: 10,
      })
    ).resolves.toBe(true);
    expect(document.activeElement).toBe(link);
    expect(sibling.focus).not.toHaveBeenCalled();
    expect(scrollIntoView).toHaveBeenCalledWith({
      block: "nearest",
      inline: "nearest",
    });
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  } finally {
    root.remove();
  }
});

it("stops waiting when the target session changes", async () => {
  const root = document.createElement("div");
  const { link, focus } = createTaskLink("task-1");
  root.append(link);
  await expect(
    focusExternalTaskLink({
      resolveRoot: () => root,
      taskId: "task-1",
      isCurrent: () => false,
      maxFrames: 2,
    })
  ).resolves.toBe(false);
  expect(focus).not.toHaveBeenCalled();
});

it("does not focus a link that mounts after the target becomes stale", async () => {
  const root = document.createElement("div");
  const { link, scrollIntoView, focus } = createTaskLink("task-1");
  let isCurrent = true;
  requestAnimationFrame(() => {
    isCurrent = false;
    requestAnimationFrame(() => root.append(link));
  });
  try {
    await expect(
      focusExternalTaskLink({
        resolveRoot: () => root,
        taskId: "task-1",
        isCurrent: () => isCurrent,
        maxFrames: 10,
      })
    ).resolves.toBe(false);
    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(focus).not.toHaveBeenCalled();
  } finally {
    root.remove();
  }
});

it("retries when a mounted dispatch link cannot receive focus yet", async () => {
  const root = document.createElement("div");
  const { link, focus, scrollIntoView } = createTaskLink("task-1");
  document.body.append(root);
  root.append(link);
  focus.mockImplementationOnce(() => {});
  try {
    await expect(
      focusExternalTaskLink({
        resolveRoot: () => root,
        taskId: "task-1",
        isCurrent: () => true,
        maxFrames: 5,
      })
    ).resolves.toBe(true);
    expect(focus).toHaveBeenCalledTimes(2);
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(link);
  } finally {
    root.remove();
  }
});

it("gives up after the frame budget when the task link never mounts", async () => {
  const root = document.createElement("div");
  await expect(
    focusExternalTaskLink({
      resolveRoot: () => root,
      taskId: "task-missing",
      isCurrent: () => true,
      maxFrames: 1,
    })
  ).resolves.toBe(false);
});
