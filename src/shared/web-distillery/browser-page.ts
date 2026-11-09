// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ActionStep, ScrollConfig } from "./types";
export interface BrowserPagePlan {
  actions: ActionStep[];
  scroll: ScrollConfig;
  waitFor?: string;
  waitTimeout: number;
}
export function browserPagePlan(value: {
  actions?: ActionStep[];
  scroll?: ScrollConfig;
  waitFor?: string;
  waitTimeout?: number;
}): BrowserPagePlan {
  const text = (s: unknown, max: number) => {
    if (typeof s !== "string" || s.length > max || s.includes("\0"))
      throw Error("网页配方参数无效");
    return s;
  };
  const ms = (n: unknown, fallback: number, max = 30000) => {
    if (n === undefined) return fallback;
    if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0 || n > max)
      throw Error("网页配方等待参数无效");
    return n;
  };
  if (
    value.actions !== undefined &&
    (!Array.isArray(value.actions) || value.actions.length > 64)
  )
    throw Error("网页配方动作过多");
  const actions = (value.actions ?? []).map((step): ActionStep => {
    switch (step.type) {
      case "click":
      case "hover":
      case "remove":
        return { type: step.type, selector: text(step.selector, 2048) };
      case "input":
        return {
          type: "input",
          selector: text(step.selector, 2048),
          value: text(step.value, 16384),
        };
      case "wait":
        return {
          type: "wait",
          selector:
            step.selector === undefined ? undefined : text(step.selector, 2048),
          value: ms(step.value, 1000),
          timeout: ms(step.timeout, 10000),
        };
      case "wait-idle":
        return { type: "wait-idle", timeout: ms(step.timeout, 2000) };
      case "scroll":
        if (step.toBottom !== undefined && typeof step.toBottom !== "boolean")
          throw Error("网页滚动参数无效");
        return {
          type: "scroll",
          selector:
            step.selector === undefined ? undefined : text(step.selector, 2048),
          distance: ms(step.distance, 500, 100000),
          toBottom: step.toBottom,
        };
      default:
        throw Error("网页配方动作无效");
    }
  });
  const scroll = value.scroll ?? {};
  if (scroll.disabled !== undefined && typeof scroll.disabled !== "boolean")
    throw Error("网页滚动参数无效");
  return {
    actions,
    scroll: {
      disabled: scroll.disabled,
      maxScrolls: ms(scroll.maxScrolls, 3, 100),
      delay: ms(scroll.delay, 800, 10000),
    },
    waitFor:
      value.waitFor === undefined ? undefined : text(value.waitFor, 2048),
    waitTimeout: ms(value.waitTimeout, 15000, 60000),
  };
}
/** Self-contained page kernel. Only data from the accepted plan is interpolated. */
function pageCapture(plan: BrowserPagePlan, key: string, requestedUrl: string) {
  const state = globalThis as unknown as Record<string, unknown>;
  if (state[key]) return;
  state[key] = { state: "running" };
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => setTimeout(resolve, ms));
  const select = (selector?: string) =>
    selector ? document.querySelector(selector) : null;
  const waitFor = async (selector: string | undefined, timeout: number) => {
    if (!selector) return;
    const until = Date.now() + timeout;
    while (!select(selector)) {
      if (Date.now() >= until) throw Error("selector");
      await sleep(100);
    }
  };
  let leaving = false;
  addEventListener("beforeunload", () => {
    leaving = true;
  });
  addEventListener("pagehide", () => {
    leaving = true;
  });
  const execute = async () => {
    // Progress survives same-origin navigations; each native page owns an ephemeral session.
    let index = 0;
    try {
      index = Number(sessionStorage.getItem(key + ":step")) || 0;
    } catch {}
    for (; index < plan.actions.length; index++) {
      const action = plan.actions[index];
      if (action.type === "click") {
        try {
          sessionStorage.setItem(key + ":step", String(index + 1));
        } catch {}
      }
      const element =
        "selector" in action
          ? (select(action.selector) as HTMLElement | null)
          : null;
      switch (action.type) {
        case "click":
          element?.click();
          break;
        case "hover":
          element?.dispatchEvent(
            new MouseEvent("mouseover", { bubbles: true })
          );
          break;
        case "remove":
          element?.remove();
          break;
        case "input":
          if (element) {
            (element as HTMLInputElement).value = action.value;
            element.dispatchEvent(new Event("input", { bubbles: true }));
            element.dispatchEvent(new Event("change", { bubbles: true }));
          }
          break;
        case "scroll":
          if (element) element.scrollIntoView();
          else if (action.toBottom)
            window.scrollTo(0, document.documentElement.scrollHeight);
          else window.scrollBy(0, action.distance ?? 500);
          break;
        case "wait":
          await sleep(action.value ?? 1000);
          await waitFor(action.selector, action.timeout ?? 10000);
          break;
        case "wait-idle":
          await sleep(action.timeout ?? 2000);
          break;
      }
      // Yield so navigation and reactive handlers can publish their next document/DOM.
      await sleep(action.type === "click" ? 50 : 0);
      if (leaving) return await new Promise<never>(() => {});
      try {
        sessionStorage.setItem(key + ":step", String(index + 1));
      } catch {}
    }
    if (!plan.scroll.disabled)
      for (let i = 0; i < (plan.scroll.maxScrolls ?? 3); i++) {
        window.scrollTo(0, document.documentElement.scrollHeight);
        await sleep(plan.scroll.delay ?? 800);
      }
    await waitFor(plan.waitFor, plan.waitTimeout);
    const html = document.documentElement.outerHTML;
    if (new TextEncoder().encode(html).length > 8 * 1024 ** 2)
      throw Error("size");
    state[key] = {
      state: "complete",
      result: {
        html,
        title: document.title.slice(0, 8192),
        url:
          (globalThis as unknown as { __DISTILLERY_TARGET_URL__?: string })
            .__DISTILLERY_TARGET_URL__ || requestedUrl,
      },
    };
  };
  const start = () => {
    void execute().catch(() => {
      state[key] = { state: "failed" };
    });
  };
  if (document.readyState === "loading")
    document.addEventListener("DOMContentLoaded", start, { once: true });
  else start();
}
export function browserPageScript(
  plan: BrowserPagePlan,
  resultKey: string,
  url: string
): string {
  return `(${pageCapture.toString()})(${JSON.stringify(plan)},${JSON.stringify(resultKey)},${JSON.stringify(url)});`;
}
