// Copyright 2026 miaotouy(Github@miaotouy) · SPDX-License-Identifier: Apache-2.0
import type { ControlCommand } from "./protocol";
import { sensitiveSelector, redactText } from "./redact";

const frames = new WeakSet<HTMLIFrameElement>();
let serial = 0;
export function registerControlArtifact(frame: HTMLIFrameElement) {
  frames.add(frame);
  frame.dataset.controlArtifact = `work-${++serial}`;
  return () => {
    frames.delete(frame);
    delete frame.dataset.controlArtifact;
  };
}
export function artifactScope(el: Element) {
  if (
    el instanceof HTMLIFrameElement &&
    frames.has(el) &&
    !el.closest(sensitiveSelector)
  )
    return `iframe[data-control-artifact=${el.dataset.controlArtifact}]`;
}
const failure = (code: string) => Object.assign(new Error(code), { code });

// The port belongs to the observed document, even if the iframe navigates later.
// Only numeric slider input and short refs cross into the work.
export class ArtifactControls {
  private port: MessagePort;
  private closed = false;
  private readonly onLoad = () => this.close();
  constructor(private frame: HTMLIFrameElement) {
    const { port1, port2 } = new MessageChannel();
    this.port = port1;
    frame.addEventListener("load", this.onLoad);
    frame.contentWindow!.postMessage("aio:observe-artifact", "*", [port2]);
  }
  close() {
    this.closed = true;
    this.frame.removeEventListener("load", this.onLoad);
    this.port.close();
  }
  private request(payload: object, expiresAt: number, signal?: AbortSignal) {
    if (signal?.aborted) throw failure("CONTROL_DISABLED");
    if (Date.now() >= expiresAt) throw failure("COMMAND_TIMEOUT");
    if (this.closed || !this.frame.isConnected || !artifactScope(this.frame))
      throw failure("TARGET_CHANGED");
    if (this.frame.closest('[hidden],[inert],[aria-hidden="true"]'))
      throw failure("TARGET_HIDDEN");
    const deadline = Math.min(expiresAt, Date.now() + 2000);
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        this.port.onmessage = null;
      };
      const stop = (code: string) => {
        cleanup();
        this.close();
        reject(failure(code));
      };
      const abort = () => stop("CONTROL_DISABLED");
      const timer = setTimeout(
        () => stop("COMMAND_TIMEOUT"),
        deadline - Date.now()
      );
      signal?.addEventListener("abort", abort, { once: true });
      this.port.onmessage = ({ data }) => {
        cleanup();
        if (this.closed) reject(failure("TARGET_CHANGED"));
        else if (typeof data?.error === "string") reject(failure(data.error));
        else resolve(data);
      };
      this.port.postMessage({ ...payload, expiresAt: deadline });
    });
  }
  async observe(
    limit: number,
    offset: number,
    expiresAt: number,
    signal?: AbortSignal
  ) {
    const reply = await this.request(
      { op: "observe", limit, offset },
      expiresAt,
      signal
    );
    if (!Array.isArray(reply.elements) || !Number.isSafeInteger(reply.total))
      throw failure("TARGET_CHANGED");
    const total = Number(reply.total);
    const elements = reply.elements.slice(0, limit).map((item, index) => ({
      ref: `a${offset + index + 1}`,
      ...describe(item),
    }));
    return {
      elements,
      total,
      offset,
      nextOffset:
        offset + elements.length < total ? offset + elements.length : null,
      truncated: offset > 0 || elements.length < total,
      frameScope: artifactScope(this.frame),
    };
  }
  async operate(
    { op, ref, text }: ControlCommand,
    expiresAt: number,
    signal?: AbortSignal
  ) {
    if (
      !ref ||
      !/^a\d+$/.test(ref) ||
      !["click", "fill", "inspect"].includes(op)
    )
      throw failure("UNSUPPORTED_TARGET");
    const value = op === "fill" && text?.trim() ? Number(text) : undefined;
    if (op === "fill" && !Number.isFinite(value))
      throw failure("UNSUPPORTED_TARGET");
    const info = describe(
      await this.request(
        { op: op === "inspect" ? "inspect" : "prepare", ref },
        expiresAt,
        signal
      )
    );
    if (op === "inspect") return info;
    const rect = this.frame.getBoundingClientRect();
    const { x, y, width, height } = info.bounds;
    if (
      document.elementFromPoint(
        rect.x + x + width / 2,
        rect.y + y + height / 2
      ) !== this.frame
    )
      throw failure("TARGET_OBSCURED");
    const result = await this.request({ op, ref, value }, expiresAt, signal);
    return op === "fill"
      ? { filled: result.filled === true }
      : { clicked: result.clicked === true };
  }
}

// Frame messages are untrusted. Project only the documented control fields.
function describe(item: Record<string, unknown>) {
  const b = item.bounds as Record<string, number>;
  return {
    role: String(item.role).slice(0, 24),
    name: redactText(String(item.name).slice(0, 160)),
    tag: String(item.tag).slice(0, 12),
    disabled: item.disabled === true,
    checked: typeof item.checked === "boolean" ? item.checked : undefined,
    ...(item.role === "slider"
      ? {
          min: Number(item.min),
          max: Number(item.max),
          step: item.step === "any" ? "any" : Number(item.step),
        }
      : {}),
    bounds: {
      x: Number(b.x),
      y: Number(b.y),
      width: Number(b.width),
      height: Number(b.height),
    },
  };
}
