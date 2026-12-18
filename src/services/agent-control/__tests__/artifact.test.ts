// Copyright 2026 miaotouy(Github@miaotouy) · SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import { ControlDom } from "../dom";
import { registerControlArtifact } from "../artifact";
import frameScript from "../artifact-frame.js?raw";

it("controls only the observed work and rejects recycled controls and replaced snapshots", async () => {
  const frame = document.createElement("iframe");
  const loaded = new Promise<void>(
    (resolve) => (frame.onload = () => resolve())
  );
  document.body.append(frame);
  await loaded;
  const dispose = registerControlArtifact(frame);
  const dom = new ControlDom();
  const child = frame.contentWindow as Window & typeof globalThis;
  const doc = child.document;
  const deadline = Date.now() + 5000;
  try {
    doc.body.innerHTML = `<input aria-label="speed" type="range"><button aria-label="save"></button><button data-sensitive>Private</button>`;
    const slider = doc.querySelector("input")!;
    const button = doc.querySelector("button")!;
    slider.oninput = () =>
      button.setAttribute("aria-label", "save " + slider.value);
    const click = vi.fn();
    button.onclick = click;
    // jsdom has no layout or transferable postMessage. Use the actual frame script and ports.
    const box = new DOMRect(0, 0, 150, 40);
    frame.getBoundingClientRect = () => box;
    for (const el of doc.body.children) {
      Object.defineProperties(el, {
        offsetWidth: { value: 100 },
        offsetHeight: { value: 22 },
        scrollIntoView: { value: () => {} },
      });
    }
    doc.elementFromPoint = () => slider;
    document.elementFromPoint = () => frame;
    child.eval(frameScript);
    child.postMessage = (
      data: unknown,
      _origin: unknown,
      ports?: Transferable[]
    ) => {
      child.dispatchEvent(
        new child.MessageEvent("message", {
          source: child.parent,
          data,
          ports: ports as MessagePort[],
        })
      );
    };
    const scope = dom.observe().elements.find((e) => e.frameScope)?.frameScope;
    expect(scope).toBeTruthy();
    const observe = () => dom.observeWindow({ op: "observe", scope }, deadline);
    const first = await observe();
    expect(first.elements.map((e) => e.name)).toEqual(["speed", "save"]);
    await dom.operate(
      {
        op: "fill",
        ref: first.elements[0].ref,
        snapshotId: first.snapshotId,
        text: "66",
      },
      deadline
    );
    expect(slider.value).toBe("66");
    const old = {
      op: "click",
      ref: first.elements[1].ref,
      snapshotId: first.snapshotId,
    };
    await expect(dom.operate(old, deadline)).rejects.toMatchObject({
      code: "TARGET_CHANGED",
    });
    const next = await observe();
    await expect(dom.operate(old, deadline)).rejects.toMatchObject({
      code: "STALE_SNAPSHOT",
    });
    doc.elementFromPoint = () => button;
    await dom.operate(
      { ...old, ref: next.elements[1].ref, snapshotId: next.snapshotId },
      deadline
    );
    expect(click).toHaveBeenCalledTimes(1);
  } finally {
    dom.reset();
    dispose();
    frame.remove();
    Reflect.deleteProperty(document, "elementFromPoint");
  }
});
