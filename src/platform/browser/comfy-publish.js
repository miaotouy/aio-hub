// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
/**
 * Runs only in the selected editor document. Both hosts embed this function as
 * source; keep it self-contained and leave the application IPC out of the page.
 * @param {string} entry
 * @param {string} token
 */
export default function installComfyPublish(entry, token) {
  const expected = new URL(entry);
  const here = () =>
    location.origin === expected.origin &&
    location.pathname.replace(/\/+$/, "") ===
      expected.pathname.replace(/\/+$/, "") &&
    !location.search &&
    !location.hash;
  const page = /** @type {any} */ (globalThis);
  const compatible = () =>
    here() && page.app?.graph && typeof page.app.graphToPrompt === "function";
  if (!compatible()) return false;

  const key = "__aioPublish_" + token;
  const id = "aio-comfy-publisher";
  document.getElementById(id)?.dispatchEvent(new Event("aio-dispose"));
  const host = document.createElement("div");
  host.id = id;
  host.style.cssText =
    "position:fixed;top:56px;right:16px;z-index:10000;max-width:calc(100vw - 32px)";
  const root = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = `
    :host { color-scheme: light dark; font: 13px/1.4 system-ui, sans-serif; }
    div { display:flex;align-items:center;background:Canvas;color:CanvasText;border:1px solid GrayText;border-radius:7px; }
    button { cursor:pointer;padding:6px 10px;background:transparent;color:inherit;font:inherit;border:0;border-radius:6px; }
    button:hover { background:color-mix(in srgb, CanvasText 10%, transparent); }
    button:disabled { opacity:.7;cursor:wait; }
    span { display:block;max-width:270px;background:Canvas;color:CanvasText; }
    span:not(:empty) { margin-top:4px;padding:6px;border-radius:4px; }
  `;
  const bar = document.createElement("div");
  const publish = document.createElement("button");
  publish.textContent = "发布到 AIO";
  const close = document.createElement("button");
  close.textContent = "×";
  close.title = "关闭发布入口";
  close.setAttribute("aria-label", close.title);
  const status = document.createElement("span");
  status.setAttribute("role", "status");
  bar.append(publish, close);
  root.append(style, bar, status);
  document.body.append(host);

  /** @type {string | undefined} */
  let pending;
  let timer = 0;
  const clear = () => {
    pending = undefined;
    window.clearTimeout(timer);
    publish.disabled = false;
    publish.textContent = "发布到 AIO";
  };
  const dispose = () => {
    clear();
    host.remove();
    if (page[key] === take) delete page[key];
    window.removeEventListener("pagehide", dispose);
    window.removeEventListener("hashchange", checkPage);
    window.removeEventListener("popstate", checkPage);
  };
  const checkPage = () => {
    if (!here()) dispose();
  };
  const take = () => {
    const value = host.isConnected && compatible() ? pending : null;
    clear();
    return value ?? null;
  };
  page[key] = take;
  host.addEventListener("aio-dispose", dispose, { once: true });
  close.onclick = dispose;
  window.addEventListener("pagehide", dispose);
  window.addEventListener("hashchange", checkPage);
  window.addEventListener("popstate", checkPage);
  publish.onclick = async () => {
    if (publish.disabled || !host.isConnected) return;
    status.textContent = "";
    publish.disabled = true;
    publish.textContent = "正在读取画布…";
    try {
      if (!compatible()) return dispose();
      const { workflow, output } = await page.app.graphToPrompt();
      if (!host.isConnected || !compatible()) return dispose();
      const content = JSON.stringify({ workflow, output });
      if (new TextEncoder().encode(content).length > 4 * 1024 * 1024) {
        status.textContent = "画布和执行图超过 4 MiB，请改用文件导入。";
        return clear();
      }
      pending = content;
      timer = window.setTimeout(() => {
        status.textContent = "未连接到 AIO，请在主窗口重新启用发布。";
        clear();
      }, 8000);
      // The host denies the popup. Only the signal travels in its URL.
      window.open("https://aiohub.invalid/comfy-publish/" + token, "_blank");
    } catch {
      status.textContent = "读取工作流失败，请检查画布和所需节点后重试。";
      clear();
    }
  };
  return true;
}
