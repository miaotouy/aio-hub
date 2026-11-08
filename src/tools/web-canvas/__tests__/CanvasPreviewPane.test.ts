// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { it, expect } from "vitest";
import { mount } from "@vue/test-utils";
import CanvasPreviewPane from "../components/window/CanvasPreviewPane.vue";
it("accepts only the current render from its sandboxed iframe, including startup errors before load", () => {
  const wrapper = mount(CanvasPreviewPane, {
    props: {
      previewSrc: "",
      previewSrcdoc: "<html></html>",
      sessionId: "new",
      isRefreshing: false,
    },
    attachTo: document.body,
  });
  const source = wrapper.get("iframe").element.contentWindow;
  const send = (sessionId: string, origin = "null", windowSource = source) =>
    window.dispatchEvent(
      new MessageEvent("message", {
        source: windowSource,
        origin,
        data: {
          sessionId,
          type: "canvas-runtime-error",
          level: "error",
          message: "startup",
          timestamp: 1,
        },
      })
    );
  send("old");
  send("new", "https://other.test");
  send("new", "null", window);
  expect(wrapper.emitted("console-message")).toBeUndefined();
  send("new");
  expect(wrapper.emitted("console-message")?.[0]?.[0]).toMatchObject({
    sessionId: "new",
    message: "startup",
  });
  wrapper.unmount();
});
