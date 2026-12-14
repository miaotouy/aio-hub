import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ControlDom } from "../dom";
import { LayoutRecorder } from "../recorder";
import { redactOutput } from "../redact";
import { mount } from "@vue/test-utils";
import { ElPopover } from "element-plus";

beforeEach(() => {
  document.body.innerHTML = "";
  sessionStorage.clear();
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    x: 10,
    y: 10,
    width: 100,
    height: 30,
    top: 10,
    left: 10,
    right: 110,
    bottom: 40,
    toJSON: () => ({}),
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("production controller observations", () => {
  it("enumerates every control across scoped pages and resolves a later-page ref", () => {
    document.body.innerHTML =
      '<button>outside</button><section id="workspace">' +
      Array.from(
        { length: 205 },
        (_, index) =>
          `<button data-testid="action-${index}">action ${index}</button>`
      ).join("") +
      "</section>";
    const dom = new ControlDom();
    const pages = [0, 100, 200].map((offset) =>
      dom.observe(100, offset, "#workspace")
    );
    expect(pages.map((page) => page.elements.length)).toEqual([100, 100, 5]);
    expect(pages.map((page) => page.nextOffset)).toEqual([100, 200, null]);
    expect(pages.every((page) => page.total === 205)).toBe(true);
    const controls = pages.flatMap((page) => page.elements);
    expect(new Set(controls.map((control) => control.testId)).size).toBe(205);
    expect(controls[204]).toMatchObject({
      ref: "e205",
      tag: "button",
      name: "action 204",
    });
    expect(
      dom.resolve({ op: "click", ref: "e205", snapshotId: pages[2].snapshotId })
    ).toBe(document.querySelector('[data-testid="action-204"]'));
    expect(() =>
      dom.resolve({ op: "click", ref: "e1", snapshotId: pages[0].snapshotId })
    ).toThrow(/过期/);
  });

  it("distinguishes missing and ambiguous targets and supports scoped CSS", () => {
    document.body.innerHTML =
      '<div id="first"><button>one</button></div><div id="second"><button>two</button></div>';
    const dom = new ControlDom();
    expect(() => dom.resolve({ op: "click", css: ".missing" })).toThrowError(
      expect.objectContaining({ code: "TARGET_NOT_FOUND" })
    );
    expect(() => dom.resolve({ op: "click", css: "button" })).toThrowError(
      expect.objectContaining({ code: "TARGET_AMBIGUOUS" })
    );
    expect(
      dom.resolve({ op: "click", css: "button", scope: "#second" })?.textContent
    ).toBe("two");
    expect(() => dom.observe(100, -1)).toThrowError(
      expect.objectContaining({ code: "INVALID_OBSERVATION" })
    );
    expect(() => dom.observe(1.5)).toThrowError(
      expect.objectContaining({ code: "INVALID_OBSERVATION" })
    );
    expect(dom.observe(100, 20).nextOffset).toBeNull();
  });
  it("protects sensitive subtrees and form values even when observing their parent or external labels", async () => {
    document.body.innerHTML = `<section id="root"><button aria-labelledby="secret-label">safe action</button><span id="secret-label" data-sensitive>private-example-key</span><div data-sensitive title="private-title"><button aria-label="private-label">private-content</button></div><input aria-label="account" value="private-input"><textarea>private-textarea</textarea><div data-control-ignore><button>private-ignored</button></div><button aria-label="public-action">public</button></section>`;
    const dom = new ControlDom();
    const observation = dom.observe();
    const inspection = await dom.operate(
      { op: "inspect", css: "#root" },
      Date.now() + 1000
    );
    const output = JSON.stringify({ observation, inspection });
    expect(output).toContain("public-action");
    expect(output).toContain("safe action");
    expect(output).not.toMatch(
      /private-(example-key|title|label|content|input|textarea|ignored)/
    );
    expect(
      await dom.operate(
        { op: "inspect", css: "#secret-label" },
        Date.now() + 1000
      )
    ).toEqual({ sensitive: true });
  });
  it("exposes visible Element Plus switches through their labelled wrapper and finds teleported options", () => {
    document.body.innerHTML =
      '<div class="el-switch"><input type="checkbox" aria-label="enable control" checked></div><div role="listbox"><div role="option">remote option</div></div>';
    const observation = new ControlDom().observe();
    expect(observation.elements).toContainEqual(
      expect.objectContaining({
        role: "switch",
        name: "enable control",
        checked: true,
      })
    );
    expect(observation.elements).toContainEqual(
      expect.objectContaining({ role: "option", name: "remote option" })
    );
  });
  it("observes an Element Plus select as one actionable combobox instead of its hidden input", () => {
    document.body.innerHTML =
      '<div class="el-select"><div role="combobox"><input aria-label="choose model"><span>selected model</span></div></div>';
    const observation = new ControlDom().observe();
    const controls = observation.elements.filter(
      (element) => element.role === "combobox"
    );
    expect(controls).toHaveLength(1);
    expect(controls[0].name).toBe("choose model");
  });
  it("refuses refs from a replaced snapshot and recycled controls with a changed meaning", () => {
    document.body.innerHTML = '<button aria-label="first">first</button>';
    const dom = new ControlDom();
    const first = dom.observe();
    const second = dom.observe();
    expect(() =>
      dom.resolve({
        op: "click",
        ref: first.elements[0].ref,
        snapshotId: first.snapshotId,
      })
    ).toThrow(/过期/);
    document
      .querySelector("button")!
      .setAttribute("aria-label", "different action");
    expect(() =>
      dom.resolve({
        op: "click",
        ref: second.elements[0].ref,
        snapshotId: second.snapshotId,
      })
    ).toThrow(/语义/);
  });
  it("inspects scroll geometry without moving the failing view", async () => {
    document.body.innerHTML = '<div class="sessions-list">rows</div>';
    const element = document.querySelector<HTMLElement>(".sessions-list")!;
    element.scrollTop = 123;
    const scrollIntoView = vi.fn();
    element.scrollIntoView = scrollIntoView;
    const result = (await new ControlDom().operate(
      { op: "inspect", css: ".sessions-list" },
      Date.now() + 1000
    )) as { scroll: { top: number } };
    expect(result.scroll.top).toBe(123);
    expect(element.scrollTop).toBe(123);
    expect(scrollIntoView).not.toHaveBeenCalled();
  });
  it("redacts nested configuration secrets with an explicit API-key presence bit", () => {
    expect(
      redactOutput({
        model: {
          apiKey: "private",
          headers: { Authorization: "private", "x-api-key": "private" },
          label: "model",
        },
      })
    ).toEqual({
      model: {
        hasApiKey: true,
        headers: { Authorization: "[redacted]", "x-api-key": "[redacted]" },
        label: "model",
      },
    });
  });
});
describe("production controller page operations", () => {
  const originalScroll = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "scrollIntoView"
  );
  const originalHitTest = Object.getOwnPropertyDescriptor(
    document,
    "elementFromPoint"
  );
  beforeEach(() => {
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: vi.fn(),
    });
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: vi.fn(),
    });
  });
  afterEach(() => {
    if (originalScroll)
      Object.defineProperty(
        HTMLElement.prototype,
        "scrollIntoView",
        originalScroll
      );
    else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    if (originalHitTest)
      Object.defineProperty(document, "elementFromPoint", originalHitTest);
    else Reflect.deleteProperty(document, "elementFromPoint");
  });

  it("opens a real Element Plus hover popover and closes it when moving to another region", async () => {
    vi.useFakeTimers();
    const wrapper = mount(
      {
        components: { ElPopover },
        template:
          '<div><el-popover trigger="hover" :show-after="0" :hide-after="0" :persistent="false"><template #reference><button id="trigger"><span id="trigger-child">Details</span></button></template><button id="copy-hash">Copy</button></el-popover><div id="elsewhere">Elsewhere</div></div>',
      },
      { attachTo: document.body, global: { stubs: { transition: false } } }
    );
    const dom = new ControlDom();
    let hit: Element = document.querySelector("#trigger-child")!;
    vi.spyOn(document, "elementFromPoint").mockImplementation(() => hit);
    try {
      const pending = dom.operate(
        { op: "hover", css: "#trigger-child" },
        Date.now() + 1000
      );
      await vi.advanceTimersByTimeAsync(50);
      await pending;
      expect(dom.observe().elements).toContainEqual(
        expect.objectContaining({ name: "Copy" })
      );
      hit = document.querySelector("#elsewhere")!;
      const leaving = dom.operate(
        { op: "hover", css: "#elsewhere" },
        Date.now() + 1000
      );
      await vi.advanceTimersByTimeAsync(50);
      await leaving;
      await vi.advanceTimersByTimeAsync(300);
      expect(
        dom.observe().elements.some((element) => element.name === "Copy")
      ).toBe(false);
    } finally {
      wrapper.unmount();
      dom.reset();
    }
  });

  it("waits for a delayed scoped control while preserving focus and scroll", async () => {
    vi.useFakeTimers();
    document.body.innerHTML = '<input id="focused"><div id="workspace"></div>';
    const focused = document.querySelector<HTMLInputElement>("#focused")!;
    focused.focus();
    const dom = new ControlDom();
    setTimeout(
      () =>
        document
          .querySelector("#workspace")!
          .insertAdjacentHTML("beforeend", "<button>Ready</button>"),
      10
    );
    const pending = dom.operate(
      { op: "wait", css: "button", scope: "#workspace", timeoutMs: 500 },
      Date.now() + 1000
    );
    await vi.advanceTimersByTimeAsync(60);
    expect(await pending).toEqual({ visible: true });
    expect(document.activeElement).toBe(focused);
    expect(HTMLElement.prototype.scrollIntoView).not.toHaveBeenCalled();
  });

  it("stops waiting at the command deadline", async () => {
    vi.useFakeTimers();
    const failure = expect(
      new ControlDom().operate(
        { op: "wait", css: ".missing", timeoutMs: 500 },
        Date.now() + 80
      )
    ).rejects.toMatchObject({ code: "COMMAND_TIMEOUT" });
    await vi.advanceTimersByTimeAsync(80);
    await failure;
  });

  it("opens the target context menu without activating its primary click action", async () => {
    document.body.innerHTML = '<button id="target">Item</button>';
    const target = document.querySelector<HTMLButtonElement>("#target")!;
    const click = vi.fn();
    target.addEventListener("click", click);
    target.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      expect(event.button).toBe(2);
      document.body.insertAdjacentHTML(
        "beforeend",
        '<div role="menu"><button>Copy path</button></div>'
      );
    });
    vi.spyOn(document, "elementFromPoint").mockReturnValue(target);
    const dom = new ControlDom();
    expect(
      await dom.operate(
        { op: "contextmenu", css: "#target" },
        Date.now() + 1000
      )
    ).toMatchObject({ dispatched: true, inputBackend: "dom" });
    expect(dom.observe().elements).toContainEqual(
      expect.objectContaining({ name: "Copy path" })
    );
    expect(click).not.toHaveBeenCalled();
  });
});
describe("layout evidence", () => {
  it("distinguishes layout, resource and script errors while keeping error content private", () => {
    const recorder = new LayoutRecorder();
    recorder.start();
    try {
      window.dispatchEvent(
        new ErrorEvent("error", {
          message:
            "ResizeObserver loop completed with undelivered notifications.",
        })
      );
      const image = document.createElement("img");
      image.src = "https://example.test/private-image?token=private-key";
      document.body.append(image);
      image.dispatchEvent(new Event("error"));
      window.dispatchEvent(
        new ErrorEvent("error", {
          message: "private-error-text",
          filename: "https://example.test/private-script",
        })
      );
      const errors = recorder.read().entries.filter((e) => e.kind === "error");
      expect(errors.map((e) => e.data)).toEqual([
        { type: "window-error", category: "resize-observer" },
        { type: "window-error", category: "resource", resourceType: "img" },
        { type: "window-error", category: "script" },
      ]);
      expect(JSON.stringify(errors)).not.toContain("private-");
    } finally {
      recorder.stop();
    }
  });

  it("only checkpoints new layout evidence and flushes pending changes on pagehide", () => {
    vi.useFakeTimers();
    document.body.innerHTML = '<div class="sessions-list"></div>';
    const list = document.querySelector<HTMLElement>(".sessions-list")!;
    const recorder = new LayoutRecorder();
    const writes = vi.spyOn(Storage.prototype, "setItem");
    recorder.start();
    try {
      vi.advanceTimersByTime(2000);
      expect(writes).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(10000);
      expect(writes).toHaveBeenCalledTimes(1);

      list.scrollTop = 20;
      vi.advanceTimersByTime(2000);
      expect(writes).toHaveBeenCalledTimes(2);
      list.scrollTop = 40;
      recorder.sample();
      window.dispatchEvent(new Event("pagehide"));
      expect(writes).toHaveBeenCalledTimes(3);
      const saved = JSON.parse(writes.mock.calls[2][1]);
      expect(saved.entries.at(-1).data[0].top).toBe(40);
      vi.advanceTimersByTime(2000);
      expect(writes).toHaveBeenCalledTimes(3);
    } finally {
      recorder.stop();
    }
  });

  it("bounds an active recording and restores the recent geometry after a document reload", () => {
    vi.useFakeTimers();
    document.body.innerHTML =
      '<div class="sessions-list"><div>private-conversation-title</div></div>';
    const element = document.querySelector<HTMLElement>(".sessions-list")!;
    const recorder = new LayoutRecorder();
    recorder.start();
    for (let i = 0; i < 620; i++) {
      element.scrollTop = i;
      recorder.sample();
    }
    const before = recorder.mark();
    expect(before.entries).toHaveLength(600);
    expect(before.dropped).toBeGreaterThan(0);
    expect(JSON.stringify(before)).not.toContain("private-conversation-title");
    recorder.stop(false);
    const reloaded = new LayoutRecorder();
    reloaded.start();
    expect(
      reloaded
        .read()
        .entries.some(
          (entry) =>
            entry.kind === "layout" &&
            JSON.stringify(entry.data).includes('"top":619')
        )
    ).toBe(true);
    reloaded.stop();
    expect(sessionStorage.length).toBe(0);
  });
});
