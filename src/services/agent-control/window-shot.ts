import { invoke } from "@/platform/native/core";
import {
  redactScreenshot,
  screenshotPlan,
} from "@/dev/control/screenshot-page";
import type { ControlCommand } from "./protocol";
import { sensitiveSelector } from "./redact";
import { shotError, startShot } from "./shot-transfer";

export async function windowShot(
  id: string,
  { selector, mask }: ControlCommand,
  signal: AbortSignal,
  expiresAt: number
) {
  for (const css of [selector, mask]) {
    if (css === undefined) continue;
    if (typeof css !== "string" || !css.trim()) shotError("INVALID_SELECTOR");
    try {
      document.querySelector(css);
    } catch {
      shotError("INVALID_SELECTOR");
    }
  }
  const input = {
    target: selector ? { css: selector } : undefined,
    mask: mask ? [sensitiveSelector, mask] : [sensitiveSelector],
  };
  const checkDeadline = () => {
    if (signal.aborted || Date.now() >= expiresAt) shotError("COMMAND_TIMEOUT");
  };
  const url = location.href;
  const dpr = devicePixelRatio;
  const plan = screenshotPlan(input);
  let raw: string | null;
  try {
    raw = await invoke<string | null>("agent_control_capture_viewport", { id });
  } catch {
    checkDeadline();
    shotError("SCREENSHOT_FAILED");
  }
  checkDeadline();
  if (raw === null) shotError("SCREENSHOT_UNAVAILABLE");
  if (raw.length > 64 * 1024 * 1024) shotError("SHOT_SIZE");
  if (
    location.href !== url ||
    devicePixelRatio !== dpr ||
    JSON.stringify(screenshotPlan(input)) !== JSON.stringify(plan)
  )
    shotError("SCREENSHOT_CHANGED");
  const { png, ...geometry } = await redactScreenshot({ png: raw, plan }).catch(
    () => shotError("SCREENSHOT_FAILED")
  );
  checkDeadline();
  return {
    ...startShot(png, () => location.href === url),
    ...geometry,
    kind: selector ? "element" : "viewport",
    viewport: plan.viewport,
    crop: plan.crop,
  };
}
