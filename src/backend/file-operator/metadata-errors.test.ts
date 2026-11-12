// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, expect, it, vi } from "vitest";
import { captureFileMetadata } from "./metadata";

const native = vi.hoisted(() => ({
  captureFileMetadata: vi.fn(),
  assertFileReplacementSupported: vi.fn(),
}));
vi.mock("node:module", () => ({ createRequire: () => () => native }));
beforeEach(() => vi.clearAllMocks());

// Native capture and apply expose the same actionable permission boundary to callers.
it.each(["capture", "apply"])(
  "retains the audit permission error code during %s",
  async (phase) => {
    const denied = Error(
      "FILE_METADATA_AUDIT_ACCESS_REQUIRED: native security descriptor diagnostic"
    );
    native.captureFileMetadata.mockImplementation(async () => {
      if (phase === "capture") throw denied;
      return {
        dispose() {},
        apply: async () => {
          throw denied;
        },
      };
    });
    await expect(
      captureFileMetadata("source").then((saved) => saved.apply("target"))
    ).rejects.toMatchObject({ code: "FILE_METADATA_AUDIT_ACCESS_REQUIRED" });
  }
);
