// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { VcpToolCallingProtocol } from "./vcp-protocol-core";
import { scanVcpToolRequests } from "./vcp-request-scan";

const protocol = new VcpToolCallingProtocol({ warn() {} });
const call = protocol.formatToolRequest("reader", "read", { path: "file.txt" });

describe("VCP request boundaries", () => {
  it.each([
    ["tilde fence", `~~~text\n${call}\n~~~`],
    ["long fence", `\`\`\`\`text\n${call}\n\`\`\`\``],
    ["HTML code", `<pre><code>\n${call}\n</code></pre>`],
    ["inline code", `\`\`${call}\`\``],
    [
      "escaped marker",
      call.replace("<<<[TOOL_REQUEST]>>>", "\\<<<[TOOL_REQUEST]>>>"),
    ],
  ])(
    "keeps %s literal and resumes at the next executable request",
    (_, example) => {
      const source = `${example}\n\n${call}`;
      const blocks = scanVcpToolRequests(source);
      expect(blocks).toHaveLength(1);
      expect(source.slice(blocks[0].start, blocks[0].end)).toBe(call);
      expect(protocol.parseToolRequests(source)).toMatchObject([
        {
          toolId: "reader",
          methodName: "read",
          args: { path: "file.txt" },
          validation: { isValid: true },
        },
      ]);
    }
  );

  it("preserves indexed request identities after a multi-command block", () => {
    const batch = protocol.formatToolRequest("reader", "read", {
      command1: "one",
      command2: "two",
    });
    expect(
      protocol.parseToolRequests(`${batch}\n${call}`).map((r) => r.requestId)
    ).toEqual(["req_1_1", "req_1_2", "req_2"]);
  });
});
