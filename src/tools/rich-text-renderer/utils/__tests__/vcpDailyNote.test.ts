// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from "vitest";
import { resolveDailyNoteDisplay } from "../vcpDailyNote";

describe("DailyNote field projection", () => {
  it("infers legacy commands and preserves body whitespace and an empty replacement", () => {
    expect(
      resolveDailyNoteDisplay({
        tool_name: "dailynote",
        command: "",
        args: { Content: "  第一行\r\n第二行  " },
      })
    ).toMatchObject({ command: "create", content: "  第一行\r\n第二行  " });
    expect(
      resolveDailyNoteDisplay({
        tool_name: " DailyNote ",
        command: "",
        args: { target: "原文", replace: "" },
      })
    ).toMatchObject({ command: "update", target: "原文", replace: "" });
  });

  it("keeps other tools, DailyNote commands and results in their existing display", () => {
    for (const request of [
      { tool_name: "Other", command: "create" },
      { tool_name: "DailyNote", command: "remove" },
      { tool_name: "DailyNote", command: "create", isResult: true },
    ])
      expect(
        resolveDailyNoteDisplay({ ...request, args: { Content: "正文" } })
      ).toBeNull();
  });
});
