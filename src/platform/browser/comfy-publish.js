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
  const pick = document.createElement("button");
  pick.textContent = "从资产库选图";
  pick.title = "先选中一个加载图像（LoadImage）节点";
  const collect = document.createElement("button");
  collect.textContent = "收录输出";
  collect.title = "选择启用工具栏后在本页提交的任务";
  const close = document.createElement("button");
  close.textContent = "×";
  close.title = "关闭 AIO 工具栏";
  close.setAttribute("aria-label", close.title);
  const status = document.createElement("span");
  status.setAttribute("role", "status");
  bar.append(publish, pick, collect, close);
  root.append(style, bar, status);
  document.body.append(host);

  /** @type {string | undefined} */
  let pending;
  let timer = 0;
  let sequence = 0;
  /** @type {{id: string, graph: any, node: any, widget: any, initial: unknown} | undefined} */
  let target;
  const finishPick = () => {
    target = undefined;
    pick.disabled = false;
  };
  const clear = () => {
    pending = undefined;
    window.clearTimeout(timer);
    publish.disabled = false;
    publish.textContent = "发布到 AIO";
  };
  // Keep only receipts returned to this document, never the shared server queue.
  const api = page.app.api;
  const originalQueue = api?.queuePrompt;
  /** @type {{promptId: string, clientId: string, created: number}[]} */
  const jobs = [];
  /** @this {any} @param {any[]} args */
  async function queue(...args) {
    const clientId = api.clientId;
    const result = await originalQueue.apply(this, args);
    const promptId = result?.prompt_id;
    if (
      host.isConnected &&
      here() &&
      typeof clientId === "string" &&
      clientId &&
      typeof promptId === "string" &&
      /^[\w-]{1,128}$/.test(promptId)
    ) {
      jobs.unshift({ promptId, clientId, created: Date.now() });
      if (jobs.length > 20) jobs.pop();
    }
    return result;
  }
  if (typeof originalQueue === "function") {
    try {
      api.queuePrompt = queue;
    } catch {
      /* Read-only editor API. */
    }
  }
  const dispose = () => {
    if (api?.queuePrompt === queue) api.queuePrompt = originalQueue;
    jobs.length = 0;
    clear();
    finishPick();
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
  const graph = () => page.app.canvas?.graph ?? page.app.graph;
  /** @param {any} node */
  const imageWidget = (node) => {
    if (
      (node?.comfyClass ?? node?.type) !== "LoadImage" ||
      node.inputs?.some(
        /** @param {any} input */ (input) =>
          input.name === "image" && input.link != null
      )
    )
      return;
    return node.widgets?.find(
      /** @param {any} widget */ (widget) => widget.name === "image"
    );
  };
  // The main window checks the original widget before upload, then returns just
  // the ComfyUI input name. An empty name releases a cancelled request.
  /** @param {string} id @param {string | null} filename */
  take.image = (id, filename) => {
    if (!target || target.id !== id) return false;
    const { node, widget, initial } = target;
    if (filename === "") {
      finishPick();
      status.textContent = "";
      return true;
    }
    if (
      !host.isConnected ||
      !compatible() ||
      graph() !== target.graph ||
      graph().getNodeById(node.id) !== node ||
      imageWidget(node) !== widget ||
      widget.value !== initial
    ) {
      finishPick();
      status.textContent = "画布或图片输入已变更，请重新选图。";
      return false;
    }
    if (filename === null) return true;
    finishPick();
    try {
      const values = widget.options?.values;
      if (Array.isArray(values) && !values.includes(filename))
        values.push(filename);
      widget.value = filename;
      widget.callback?.(filename);
      graph().change?.();
      node.setDirtyCanvas?.(true, true);
      status.textContent = "";
      return true;
    } catch {
      status.textContent = "图片已上传，请在节点中手动选择。";
      return false;
    }
  };
  page[key] = take;
  host.addEventListener("aio-dispose", dispose, { once: true });
  close.onclick = dispose;
  window.addEventListener("pagehide", dispose);
  window.addEventListener("hashchange", checkPage);
  window.addEventListener("popstate", checkPage);
  const signal = () => {
    timer = window.setTimeout(() => {
      status.textContent = "未连接到 AIO，请在主窗口重新启用工具栏。";
      finishPick();
      clear();
    }, 8000);
    // The host denies the popup. Only the signal travels in its URL.
    window.open("https://aiohub.invalid/comfy-publish/" + token, "_blank");
  };
  collect.onclick = () => {
    if (publish.disabled || pick.disabled || pending || !host.isConnected)
      return;
    if (!compatible()) return dispose();
    if (!jobs.length) {
      status.textContent =
        api?.queuePrompt === queue && api.clientId
          ? "请先在本页运行工作流，完成后再收录图片。"
          : "编辑器未连接或版本不支持收录，请检查连接后重新启用工具栏。";
      return;
    }
    status.textContent = "";
    pending = "outputs:" + JSON.stringify(jobs);
    signal();
  };
  pick.onclick = () => {
    if (publish.disabled || pick.disabled || pending || !host.isConnected)
      return;
    if (!compatible()) return dispose();
    const nodes = Object.values(page.app.canvas?.selected_nodes ?? {});
    const node = nodes[0];
    const widget = imageWidget(node);
    if (
      nodes.length !== 1 ||
      !widget ||
      graph().getNodeById?.(node.id) !== node
    ) {
      status.textContent = "请选中一个可直接选图的加载图像（LoadImage）节点。";
      return;
    }
    pending = `pick:${token}:${++sequence}`;
    target = {
      id: pending,
      graph: graph(),
      node,
      widget,
      initial: widget.value,
    };
    pick.disabled = true;
    status.textContent = "请在 AIO 主窗口选图。";
    signal();
  };
  publish.onclick = async () => {
    if (pick.disabled || publish.disabled || pending || !host.isConnected)
      return;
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
      signal();
    } catch {
      status.textContent = "读取工作流失败，请检查画布和所需节点后重试。";
      clear();
    }
  };
  return true;
}
