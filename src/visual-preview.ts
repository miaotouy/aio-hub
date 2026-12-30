// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createApp, h, nextTick } from "vue";
import ElementPlus from "element-plus";
import { createPinia } from "pinia";
import "element-plus/dist/index.css";
import "element-plus/theme-chalk/dark/css-vars.css";
import "./styles/index.css";
import type { VisualPreviewJob } from "./shared/runtime/visual-preview";

const id = new URLSearchParams(location.search).get("id");
const channel = new BroadcastChannel(`visual-preview:${id}`);
const root = document.getElementById("preview")!;
const fail = (error: unknown) =>
  channel.postMessage({
    type: "failed",
    error: error instanceof Error ? error.message : String(error),
  });
const frame = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
async function mount(job: VisualPreviewJob) {
  const { width, height, content } = job;
  if (Math.abs(innerWidth - width) > 1 || Math.abs(innerHeight - height) > 1)
    throw new Error(
      `预览视口尺寸与请求不符（${innerWidth} × ${innerHeight}），请调整尺寸后重试`
    );
  Object.assign(document.body.style, {
    margin: "0",
    overflow: "hidden",
    background: "var(--container-bg)",
  });
  root.style.width = `${width}px`;
  if (content.kind !== "canvas") {
    document.documentElement.classList.toggle(
      "dark",
      content.kind === "appearance" ? content.dark : content.environment.dark
    );
    for (const [name, value] of Object.entries(content.themeVariables))
      document.documentElement.style.setProperty(name, value);
  }
  const handlers = {
    onFailed: fail,
    onPaintable: () =>
      channel.postMessage({
        type: "paintable",
        height: content.kind === "canvas" ? height : root.scrollHeight,
      }),
    async onReady(result: { height: number; warnings: string[] }) {
      await nextTick();
      await frame();
      await frame();
      channel.postMessage({
        type: "ready",
        height: result.height,
        warnings: [...result.warnings],
      });
    },
  };
  const component =
    content.kind === "appearance"
      ? h((await import("./appearance/VisualAppearanceSample.vue")).default, {
          ...handlers,
          width,
          height,
          dark: content.dark,
          sample: content.sample,
        })
      : content.kind === "canvas"
        ? h(
            (
              await import("./tools/web-canvas/components/CanvasVisualPreview.vue")
            ).default,
            {
              ...handlers,
              width,
              height,
              canvasId: content.canvasId,
              revision: content.revision,
            }
          )
        : h(
            (
              await import("./tools/llm-chat/components/message/ChatVisualPreview.vue")
            ).default,
            {
              ...handlers,
              width,
              artifact: content.artifact,
              environment: content.environment,
            }
          );
  const app = createApp({ render: () => component });
  app.config.errorHandler = fail;
  app.use(createPinia());
  app.use(ElementPlus);
  app.mount(root);
  window.addEventListener(
    "pagehide",
    () => {
      app.unmount();
      channel.close();
    },
    { once: true }
  );
}
channel.onmessage = ({ data }) => {
  if (!id || data?.id !== id) return;
  channel.onmessage = null;
  void mount(data).catch(fail);
};
channel.postMessage({ type: "connected" });
