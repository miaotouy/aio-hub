// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { computed } from "vue";
import HtmlInteractiveViewer from "../HtmlInteractiveViewer.vue";
import { openExternalUrl } from "@/platform/modules/opener";

vi.mock("@/platform/modules/opener", () => ({
  openExternalUrl: vi.fn(async () => {}),
}));

// Keep srcdoc generation and scheduling real; isolate application theme/storage.
vi.mock("@/composables/useIframeTheme", () => ({
  useIframeTheme: (content: () => string) => ({
    themedContent: computed(content),
  }),
}));
vi.mock("@/utils/customMessage", () => ({
  customMessage: { success: vi.fn() },
}));

let wrapper: ReturnType<typeof mount> | undefined;
const page = (value: string) =>
  `<!doctype html><html><head></head><body><p>${value}</p></body></html>`;
const preview = () => wrapper!.get("iframe").attributes("srcdoc");
function start(content = page("initial")) {
  wrapper = mount(HtmlInteractiveViewer, {
    props: { content, showToolbar: false, enableCdnLocalizer: false },
  });
  return wrapper;
}
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  wrapper?.unmount();
  wrapper = undefined;
  vi.useRealTimers();
  vi.mocked(openExternalUrl).mockClear();
});

it("opens preview links externally after each load and releases listeners on unmount", async () => {
  const viewer = start();
  const frame = viewer.get("iframe");
  // jsdom does not load srcdoc; provide a separate document as the browser does.
  const doc = document.implementation.createHTMLDocument("preview");
  doc.body.innerHTML =
    '<a href="https://example.org/paper" target="_top"><b>source</b></a>';
  Object.defineProperty(frame.element, "contentDocument", {
    configurable: true,
    value: doc,
  });
  await frame.trigger("load");
  await frame.trigger("load");
  const event = new MouseEvent("click", { bubbles: true, cancelable: true });
  doc.querySelector("b")!.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  expect(openExternalUrl).toHaveBeenCalledExactlyOnceWith(
    "https://example.org/paper"
  );

  viewer.unmount();
  wrapper = undefined;
  doc.querySelector("a")!.removeAttribute("target");
  const afterUnmount = new MouseEvent("click", {
    bubbles: true,
    cancelable: true,
  });
  doc.querySelector("b")!.dispatchEvent(afterUnmount);
  expect(afterUnmount.defaultPrevented).toBe(false);
  expect(openExternalUrl).toHaveBeenCalledTimes(1);
});

it("shows the latest burst value during a pause within one refresh interval", async () => {
  const viewer = start();
  expect(preview()).toContain("<p>initial</p>");
  await vi.advanceTimersByTimeAsync(120);
  await viewer.setProps({ content: page("middle") });
  await vi.advanceTimersByTimeAsync(120);
  await viewer.setProps({ content: page("latest") });
  await vi.advanceTimersByTimeAsync(759);
  expect(preview()).toContain("<p>initial</p>");
  await vi.advanceTimersByTimeAsync(1);
  expect(preview()).toContain("<p>latest</p>");
});

it("limits continuous updates while eventually displaying the last value", async () => {
  const viewer = start();
  for (let i = 1; i <= 4; i++) {
    await vi.advanceTimersByTimeAsync(200);
    await viewer.setProps({ content: page(String(i)) });
    expect(preview()).toContain("<p>initial</p>");
  }
  await vi.advanceTimersByTimeAsync(200);
  expect(preview()).toContain("<p>4</p>");
  await vi.advanceTimersByTimeAsync(100);
  await viewer.setProps({ content: page("last") });
  await vi.advanceTimersByTimeAsync(899);
  expect(preview()).toContain("<p>4</p>");
  await vi.advanceTimersByTimeAsync(1);
  expect(preview()).toContain("<p>last</p>");
});

it("commits immediate content and cancels the pending streamed refresh", async () => {
  const viewer = start();
  await vi.advanceTimersByTimeAsync(100);
  await viewer.setProps({ content: page("pending") });
  await vi.advanceTimersByTimeAsync(100);
  await viewer.setProps({ content: page("final"), immediate: true });
  expect(preview()).toContain("<p>final</p>");
  expect(vi.getTimerCount()).toBe(0);
  await vi.advanceTimersByTimeAsync(1500);
  expect(preview()).toContain("<p>final</p>");
});

it("keeps stable content across a partial script and catches up when it closes", async () => {
  const viewer = start();
  await vi.advanceTimersByTimeAsync(100);
  const partial = page("changed").replace("</body>", "<script>void 0;");
  await viewer.setProps({ content: partial });
  await vi.advanceTimersByTimeAsync(1100);
  expect(preview()).toContain("<p>initial</p>");
  await viewer.setProps({ content: partial + "</script>" });
  await vi.advanceTimersByTimeAsync(1000);
  expect(preview()).toContain("<p>changed</p>");
});

it("clears scheduled work on unmount and starts a new viewer with current content", async () => {
  const viewer = start();
  await vi.advanceTimersByTimeAsync(100);
  await viewer.setProps({ content: page("pending") });
  expect(vi.getTimerCount()).toBe(1);
  viewer.unmount();
  wrapper = undefined;
  expect(vi.getTimerCount()).toBe(0);
  start(page("new viewer"));
  await vi.advanceTimersByTimeAsync(1500);
  expect(preview()).toContain("<p>new viewer</p>");
});

it.each([
  [page("form"), "\n"],
  [page("form"), "\r\n"],
  ['<svg><circle><animate attributeName="r" dur="5s" /></circle></svg>', "\n"],
])(
  "preserves an already-rendered document when closing only removes its fence newline (%s, %j)",
  async (html, newline) => {
    const viewer = start(html + newline);
    const original = preview();
    await viewer.setProps({ content: html, immediate: true });
    expect(preview()).toBe(original);
    await vi.advanceTimersByTimeAsync(1500);
    expect(preview()).toBe(original);
    await viewer.setProps({ content: page("changed") });
    expect(preview()).toContain("<p>changed</p>");
  }
);

it("flushes the final document when completion changes content beyond its final newline", async () => {
  const viewer = start(page("initial") + "\n");
  await viewer.setProps({ content: page("final"), immediate: true });
  expect(preview()).toContain("<p>final</p>");
});

it("retains meaningful trailing whitespace for incomplete and fragment documents", async () => {
  const html = '<pre style="white-space:pre">text</pre>\n';
  const viewer = start(html);
  const original = preview();
  await viewer.setProps({ content: html.slice(0, -1), immediate: true });
  expect(preview()).not.toBe(original);
});
