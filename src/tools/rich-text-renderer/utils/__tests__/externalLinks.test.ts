// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { afterEach, expect, it, vi } from "vitest";
import { openExternalUrl } from "@/platform/modules/opener";
import { handleExternalLinkClick } from "../externalLinks";

const { handleError } = vi.hoisted(() => ({ handleError: vi.fn() }));
vi.mock("@/platform/modules/opener", () => ({
  openExternalUrl: vi.fn(async () => {}),
}));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ handle: handleError }),
}));

afterEach(() => vi.clearAllMocks());

function click(
  href: string,
  options: MouseEventInit = {},
  type = "click",
  download = false
) {
  const link = document.createElement("a");
  link.href = href;
  if (download) link.download = "image.png";
  link.addEventListener(type, (event) => {
    void handleExternalLinkClick(event as MouseEvent);
  });
  const event = new MouseEvent(type, { cancelable: true, ...options });
  link.dispatchEvent(event);
  return event;
}

it("routes modified clicks and middle clicks through the external opener", () => {
  expect(click("https://example.org", { ctrlKey: true }).defaultPrevented).toBe(
    true
  );
  expect(
    click("https://example.org", { button: 1 }, "auxclick").defaultPrevented
  ).toBe(true);
  expect(openExternalUrl).toHaveBeenCalledTimes(2);
});

it("preserves local anchors, downloads, context menus and handled interactions", () => {
  expect(click("#section").defaultPrevented).toBe(false);
  expect(
    click("https://example.org/image.png", {}, "click", true).defaultPrevented
  ).toBe(false);
  expect(
    click("https://example.org", { button: 2 }, "auxclick").defaultPrevented
  ).toBe(false);
  const handledLink = document.createElement("a");
  handledLink.href = "https://example.org";
  handledLink.addEventListener("click", (event) => {
    event.preventDefault();
    void handleExternalLinkClick(event);
  });
  handledLink.dispatchEvent(new MouseEvent("click", { cancelable: true }));
  expect(openExternalUrl).not.toHaveBeenCalled();
});

it("keeps host-only links out of the system browser, including in an embedded preview", () => {
  expect(
    click("http://asset.localhost/C%3A%2Fwork%2Fdemo.svg").defaultPrevented
  ).toBe(true);
  expect(click("asset://local/a.png").defaultPrevented).toBe(true);
  expect(openExternalUrl).not.toHaveBeenCalled();
  click("https://asset.localhost.example.org/a");
  expect(openExternalUrl).toHaveBeenCalledWith(
    "https://asset.localhost.example.org/a"
  );
});

it("reports opener failures while keeping the original navigation cancelled", async () => {
  const error = new Error("opener failed");
  vi.mocked(openExternalUrl).mockRejectedValueOnce(error);
  expect(click("https://example.org").defaultPrevented).toBe(true);
  await Promise.resolve();
  expect(handleError).toHaveBeenCalledWith(
    error,
    expect.objectContaining({ userMessage: expect.any(String) })
  );
});
