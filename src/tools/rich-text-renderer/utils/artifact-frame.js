// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
// Installed before the work's scripts. The host owns the only timeout.
(() => {
  const send = (type, message) => parent.postMessage({ type, message }, "*");
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const failed = new WeakSet();
  function resourceError(element) {
    if (failed.has(element)) return;
    failed.add(element);
    const label =
      element.alt ||
      element.getAttribute("src") ||
      element.getAttribute("href") ||
      "";
    const name = /^(data|blob):/i.test(label)
      ? "内嵌资源"
      : label.split(/[?#]/)[0].slice(0, 100);
    send(
      "artifact-warning",
      `${element.localName === "img" ? "图片" : "资源"}加载失败：${name}`
    );
  }
  addEventListener(
    "error",
    (event) => {
      if (event.target instanceof Element) resourceError(event.target);
    },
    true
  );
  document.addEventListener(
    "DOMContentLoaded",
    () => {
      send("artifact-paintable");
    },
    { once: true }
  );
  addEventListener(
    "load",
    async () => {
      await frame();
      // Allow chart entry points to finish the initial layout without waiting for animations.
      while (
        document.querySelector(
          '[data-render-pending="true"], [aria-busy="true"][role="img"], .mermaid[data-processed="true"]:empty'
        )
      )
        await frame();
      await Promise.all([
        document.fonts?.ready,
        ...Array.from(document.images, async (image) => {
          if (!image.currentSrc && !image.src) return;
          try {
            await image.decode();
          } catch {
            resourceError(image);
          }
        }),
      ]);
      await frame();
      await frame();
      send("artifact-ready");
    },
    { once: true }
  );
})();
