// Copyright 2026 miaotouy(Github@miaotouy) · SPDX-License-Identifier: Apache-2.0
// Runs inside an opaque-origin work. A new port owns one page of live DOM refs.
(() => {
  const selector =
    'button,[role="button"],input[type="range"],input[type="checkbox"],input[type="radio"]';
  const excluded =
    '[data-control-ignore],[data-sensitive],[hidden],[inert],[aria-hidden="true"],input[type="password"],[contenteditable]';
  function visible(el) {
    return (
      el.isConnected &&
      el.matches(selector) &&
      !el.closest(excluded) &&
      el.offsetWidth &&
      el.offsetHeight &&
      getComputedStyle(el).visibility === "visible"
    );
  }
  function label(el) {
    const source = el.labels?.[0] ?? el;
    const text =
      source.closest(excluded) ||
      source.querySelector(`${excluded},textarea,select,script,style`)
        ? ""
        : source.innerText;
    return (el.getAttribute("aria-label") || el.title || text || el.id || "")
      .trim()
      .slice(0, 160);
  }
  function describe(el) {
    const { x, y, width, height } = el.getBoundingClientRect();
    const type = el instanceof HTMLInputElement ? el.type : "button";
    return {
      role: type === "range" ? "slider" : type,
      name: label(el),
      tag: el.localName,
      disabled: el.matches(':disabled,[aria-disabled="true"]'),
      checked: type === "checkbox" || type === "radio" ? el.checked : undefined,
      ...(type === "range"
        ? { min: el.min || "0", max: el.max || "100", step: el.step || "1" }
        : {}),
      bounds: { x, y, width, height },
    };
  }
  window.addEventListener("message", (event) => {
    if (
      event.source !== parent ||
      event.data !== "aio:observe-artifact" ||
      !event.ports[0]
    )
      return;
    event.stopImmediatePropagation();
    const port = event.ports[0];
    const refs = new Map();
    function run({ op, limit, offset, ref, value, expiresAt }) {
      if (Date.now() >= expiresAt) return { error: "COMMAND_TIMEOUT" };
      if (op === "observe") {
        const all = Array.from(document.querySelectorAll(selector)).filter(
          visible
        );
        const elements = all.slice(offset, offset + limit).map((el, i) => {
          const key = `a${offset + i + 1}`;
          const info = describe(el);
          refs.set(key, { el, name: info.name, role: info.role });
          return info;
        });
        return { elements, total: all.length };
      }
      const stored = refs.get(ref);
      if (!stored || !visible(stored.el)) return { error: "TARGET_CHANGED" };
      const { el } = stored;
      if (op === "prepare")
        el.scrollIntoView({
          block: "nearest",
          inline: "nearest",
          behavior: "instant",
        });
      const info = describe(el);
      if (info.name !== stored.name || info.role !== stored.role)
        return { error: "TARGET_CHANGED" };
      if (op === "inspect" || op === "prepare") return info;
      if (info.disabled) return { error: "TARGET_DISABLED" };
      const { x, y, width, height } = info.bounds;
      if (
        !el.contains(document.elementFromPoint(x + width / 2, y + height / 2))
      )
        return { error: "TARGET_OBSCURED" };
      if (op === "click" && info.role !== "slider") {
        el.click();
        return { clicked: true };
      }
      if (op === "fill" && info.role === "slider" && Number.isFinite(value)) {
        el.valueAsNumber = value;
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
        return { filled: true };
      }
      return { error: "UNSUPPORTED_TARGET" };
    }
    port.onmessage = ({ data }) => port.postMessage(run(data));
  });
})();
