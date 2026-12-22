// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
// Loaded as raw text, only executed inside the opaque-origin sandbox.
(({ sessionId, base, entry, modules, overrides, capture }) => {
  const send = (type, data = {}) =>
    parent.postMessage(
      { type, sessionId, timestamp: Date.now(), ...data },
      "*"
    );
  const sources = new Map();
  function normalize(value) {
    if (typeof value !== "string") return;
    const text = value.replace(/blob:[^\s)]+/g, (url) => {
      const id = url.replace(/(:\d+){1,2}$/, "");
      return sources.has(id) ? sources.get(id) + url.slice(id.length) : url;
    });
    return text
      .split(location.href)
      .join(entry)
      .split(base)
      .join("")
      .replace(/data:[^\s]{80,}/g, "[内联资源]");
  }
  function report(level, message, details = {}) {
    send("canvas-runtime-error", {
      level,
      message: normalize(message),
      filename: normalize(details.filename),
      lineno: details.lineno,
      colno: details.colno,
      stack: normalize(details.stack),
    });
  }
  function format(value) {
    try {
      return (
        value instanceof Error
          ? value.message
          : typeof value === "object"
            ? JSON.stringify(value)
            : String(value)
      ).slice(0, 8000);
    } catch {
      return "[无法序列化]";
    }
  }
  for (const level of ["log", "warn", "error", "info"]) {
    const original = console[level].bind(console);
    console[level] = (...args) => {
      original(...args);
      if (capture && level !== "warn" && level !== "error") return;
      const values = args.slice(0, 50).map(format);
      if (!capture) send("canvas-console", { level, args: values });
      if (level === "warn" || level === "error")
        report(level, values.join(" "), { stack: args[0]?.stack });
    };
  }
  const failed = new Set();
  document.fonts?.addEventListener("loadingerror", (event) => {
    for (const font of event.fontfaces)
      report("warn", `字体加载失败：${font.family}`);
  });
  function resourceFailed(element) {
    const url =
      element.currentSrc || element.src || element.href || element.localName;
    if (failed.has(url)) return;
    failed.add(url);
    report("warn", `资源加载失败：${url}`, { filename: url });
  }
  addEventListener(
    "error",
    (event) => {
      if (event.target instanceof Element) resourceFailed(event.target);
      else
        report("error", event.message || "页面运行错误", {
          filename: event.filename,
          lineno: event.lineno,
          colno: event.colno,
          stack: event.error?.stack,
        });
    },
    true
  );
  addEventListener("unhandledrejection", (event) =>
    report("error", format(event.reason), { stack: event.reason?.stack })
  );

  // A dynamic URL (for example, a script-created stylesheet) can bypass static
  // resolution. Never certify a frame that loaded a changed file from disk.
  const changed = new Set(overrides);
  function checkResources(resources) {
    for (const resource of resources) {
      if (!resource.name.startsWith(base)) continue;
      const name = resource.name.slice(base.length).split(/[?#]/, 1)[0];
      let path;
      try {
        path = decodeURIComponent(name);
      } catch {
        path = name;
      }
      if (changed.has(path)) {
        send("canvas-mixed", {
          message: `${path} 使用了项目原件，请改用静态引用后重新预览。`,
        });
        return;
      }
    }
  }
  if (changed.size && typeof PerformanceObserver !== "undefined") {
    new PerformanceObserver((list) =>
      checkResources(list.getEntries())
    ).observe({ entryTypes: ["resource"] });
  }
  if (modules.length) {
    // Blob URLs must belong to this sandbox. Browser navigation releases them.
    const imports = {};
    for (const [key, source] of modules) {
      const specifier = "@canvas/" + key;
      if (source === null) {
        // Keep missing dependencies as browser requests under the project base.
        const path = key.split(/[?#]/, 1)[0];
        const encoded = path.split("/").map(encodeURIComponent).join("/");
        imports[specifier] = base + encoded + key.slice(path.length);
        continue;
      }
      const url = URL.createObjectURL(
        new Blob([source], { type: "text/javascript" })
      );
      sources.set(url, key);
      imports[specifier] = url;
    }
    const map = document.createElement("script");
    map.type = "importmap";
    map.textContent = JSON.stringify({ imports });
    document.head.append(map);
  }

  document.addEventListener(
    "DOMContentLoaded",
    () => send("canvas-paintable"),
    { once: true }
  );
  // The host owns the overall deadline. Polling, media and continuous animations
  // must not become pending work. A new frame is required after decoding.
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  addEventListener(
    "load",
    async () => {
      checkResources(performance.getEntriesByType("resource"));
      if (!capture) return;
      await frame();
      const images = Array.from(document.images).filter((image) => {
        const box = image.getBoundingClientRect();
        return (
          (image.currentSrc || image.src) &&
          box.bottom >= 0 &&
          box.top < innerHeight
        );
      });
      await Promise.all([
        document.fonts?.ready,
        ...images.map((image) =>
          image.decode().catch(() => resourceFailed(image))
        ),
      ]);
      await frame();
      while (
        document.querySelector(
          '[data-render-pending]:not([data-render-pending="false"]), [aria-busy="true"][role="img"]'
        )
      )
        await frame();
      await frame();
      checkResources(performance.getEntriesByType("resource"));
      send("canvas-ready");
    },
    { once: true }
  );
})(__CANVAS_PREVIEW_CONFIG__);
