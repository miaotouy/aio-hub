// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

/**
 * inject/selector-picker.js - 元素拾取器脚本
 * 注入到子 Webview 中，实现可视化元素选择
 */
(function () {
  if (window.__distillerySelectorPicker) return;

  const style = `
    #distillery-overlay, .distillery-persistent-highlight {
      position: fixed;
      box-sizing: border-box;
      pointer-events: none;
    }
    #distillery-overlay {
      z-index: 2147483647;
      background: rgba(64, 158, 255, 0.2);
      border: 2px solid #409EFF;
      display: none;
    }
    .distillery-persistent-highlight {
      z-index: 2147483646;
      border: 2px dashed;
    }
    .distillery-persistent-highlight.mode-include {
      background: rgba(64, 158, 255, 0.05);
      border-color: rgba(64, 158, 255, 0.5);
    }
    .distillery-persistent-highlight.mode-exclude {
      background: rgba(245, 108, 108, 0.05);
      border-color: rgba(245, 108, 108, 0.5);
    }
    #distillery-overlay.mode-exclude {
      background: rgba(245, 108, 108, 0.15);
      border-color: #F56C6C;
    }
    #distillery-overlay.mode-action {
      background: rgba(103, 194, 58, 0.2);
      border-color: #67C23A;
    }
    #distillery-label {
      position: absolute;
      top: -24px;
      left: 0;
      background: #409EFF;
      color: white;
      padding: 2px 6px;
      font-size: 12px;
      border-radius: 2px;
      white-space: nowrap;
      pointer-events: none;
    }
    #distillery-overlay.mode-exclude #distillery-label {
      background: #F56C6C;
    }
    #distillery-overlay.mode-action #distillery-label {
      background: #67C23A;
    }
  `;

  const container = document.createElement("div");
  const shadow = container.attachShadow({ mode: "open" });

  const styleEl = document.createElement("style");
  styleEl.textContent = style;
  shadow.appendChild(styleEl);

  const overlay = document.createElement("div");
  overlay.id = "distillery-overlay";
  const label = document.createElement("div");
  label.id = "distillery-label";
  overlay.appendChild(label);
  shadow.appendChild(overlay);

  document.body.appendChild(container);

  let lastElement = null;
  let currentOptions = { mode: "include", continuous: true };
  let pointer = null;
  let enabled = false;
  const persistentHighlights = new Map(); // selector -> element

  // fixed 高亮与 getBoundingClientRect 共用视口坐标，边框算在目标尺寸内。
  function placeHighlight(box, rect) {
    box.style.top = rect.top + "px";
    box.style.left = rect.left + "px";
    box.style.width = rect.width + "px";
    box.style.height = rect.height + "px";
  }

  function onViewportChange() {
    if (pointer) updateHover(pointer.x, pointer.y, true);
    if (persistentHighlights.size) updatePersistentHighlights();
  }

  function syncViewportListeners() {
    if (enabled || persistentHighlights.size) {
      window.addEventListener("scroll", onViewportChange, true);
      window.addEventListener("resize", onViewportChange);
    } else {
      window.removeEventListener("scroll", onViewportChange, true);
      window.removeEventListener("resize", onViewportChange);
    }
  }

  function updatePersistentHighlights() {
    // 集中读取后再写样式，避免多个标记交替触发布局。
    const positions = [];
    for (const [selector, box] of persistentHighlights) {
      const target = document.querySelector(selector);
      if (target) positions.push([box, target.getBoundingClientRect()]);
      else removePersistentHighlight(selector);
    }
    for (const [box, rect] of positions) placeHighlight(box, rect);
  }

  function addPersistentHighlight(selector, mode) {
    if (persistentHighlights.has(selector)) return;

    const targetEl = document.querySelector(selector);
    if (!targetEl) return;

    const highlightEl = document.createElement("div");
    highlightEl.className = `distillery-persistent-highlight mode-${mode}`;
    placeHighlight(highlightEl, targetEl.getBoundingClientRect());

    shadow.appendChild(highlightEl);
    persistentHighlights.set(selector, highlightEl);
    syncViewportListeners();
  }

  function removePersistentHighlight(selector) {
    const el = persistentHighlights.get(selector);
    if (el) {
      el.remove();
      persistentHighlights.delete(selector);
      syncViewportListeners();
    }
  }

  function clearAllPersistentHighlights() {
    for (const el of persistentHighlights.values()) {
      el.remove();
    }
    persistentHighlights.clear();
    syncViewportListeners();
  }

  function getSelector(el) {
    if (el.id && !/^\d/.test(el.id)) return "#" + el.id;
    if (el === document.body) return "body";
    if (el === document.documentElement) return "html";

    // 尝试寻找带有 data- 属性的元素
    const dataAttr = Array.from(el.attributes).find(
      (attr) => attr.name.startsWith("data-") && attr.value
    );
    if (dataAttr) {
      return `${el.tagName.toLowerCase()}[${dataAttr.name}="${dataAttr.value}"]`;
    }

    let path = [];
    let current = el;
    while (current && current.parentElement) {
      let selector = current.tagName.toLowerCase();

      // 尝试使用 class，但排除掉过于通用的 class
      if (current.className && typeof current.className === "string") {
        const classes = current.className
          .trim()
          .split(/\s+/)
          .filter((c) => c && !/^(el-|v-|is-|active|selected|hover)/.test(c));
        if (classes.length > 0) {
          selector += "." + classes[0];
        }
      }

      let siblings = Array.from(current.parentElement.children).filter(
        (e) => e.tagName === current.tagName
      );
      if (siblings.length > 1) {
        let index = siblings.indexOf(current) + 1;
        selector += `:nth-of-type(${index})`;
      }
      path.unshift(selector);
      current = current.parentElement;

      // 如果路径已经包含 ID，则停止向上回溯
      if (current && current.id && !/^\d/.test(current.id)) {
        path.unshift("#" + current.id);
        break;
      }
    }
    return path.join(" > ");
  }

  function clearHover() {
    pointer = null;
    lastElement = null;
    overlay.style.display = "none";
  }

  function onMouseMove(e) {
    pointer = { x: e.clientX, y: e.clientY };
    updateHover(pointer.x, pointer.y);
  }

  function updateHover(x, y, viewportChanged = false) {
    const el = document.elementFromPoint(x, y);
    if (!el || el === container) return clearHover();

    if (el === lastElement && !viewportChanged) return;
    placeHighlight(overlay, el.getBoundingClientRect());
    if (el === lastElement) return;
    lastElement = el;
    overlay.style.display = "block";
    const selector = getSelector(el);
    label.textContent =
      (currentOptions.mode === "exclude" ? "- " : "+ ") + selector;

    // 发送 hover 消息
    if (window.__DISTILLERY_BRIDGE__) {
      window.__DISTILLERY_BRIDGE__.send({
        type: "element-hovered",
        data: {
          selector: selector,
          tagName: el.tagName,
          textPreview: (el.innerText ?? el.textContent ?? "").substring(0, 100).trim(),
        },
      });
    }
  }

  function onClick(e) {
    e.preventDefault();
    e.stopPropagation();

    const el = document.elementFromPoint(e.clientX, e.clientY);
    if (el) {
      const selector = getSelector(el);
      if (window.__DISTILLERY_BRIDGE__) {
        window.__DISTILLERY_BRIDGE__.send({
          type: "element-selected",
          data: {
            selector: selector,
            tagName: el.tagName,
            innerText: (el.innerText ?? el.textContent ?? "").substring(0, 100).trim(),
            mode: currentOptions.mode,
          },
        });
      }

      if (!currentOptions.continuous) {
        window.__distillerySelectorPicker.disable();
      }
    }
  }

  function onKeyDown(e) {
    if (e.key === "Escape") {
      window.__distillerySelectorPicker.disable();
      if (window.__DISTILLERY_BRIDGE__) {
        window.__DISTILLERY_BRIDGE__.send({ type: "picker-cancelled" });
      }
    }
  }

  window.__distillerySelectorPicker = {
    enable: (options) => {
      currentOptions = Object.assign(
        { mode: "include", continuous: true },
        options
      );

      // 更新样式类
      overlay.className = "";
      if (currentOptions.mode === "exclude")
        overlay.classList.add("mode-exclude");
      if (currentOptions.mode === "action")
        overlay.classList.add("mode-action");

      enabled = true;
      syncViewportListeners();
      document.addEventListener("mouseleave", clearHover);
      document.addEventListener("mousemove", onMouseMove, true);
      document.addEventListener("click", onClick, true);
      document.addEventListener("keydown", onKeyDown, true);
      clearHover();
      console.log("Distillery Selector Picker Enabled", currentOptions);
    },
    disable: () => {
      document.removeEventListener("mousemove", onMouseMove, true);
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("mouseleave", clearHover);
      enabled = false;
      syncViewportListeners();
      clearHover();
      console.log("Distillery Selector Picker Disabled");
    },
    addHighlight: addPersistentHighlight,
    removeHighlight: removePersistentHighlight,
    clearHighlights: clearAllPersistentHighlights,
    syncHighlights: updatePersistentHighlights,
  };
})();
