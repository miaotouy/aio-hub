// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
/** VCP expands aliases, variables and memory directives after accepting a request. */
export function vcpPlaceholders(text: string): string[] {
  return [
    ...new Set(
      text.match(
        /\{\{[a-zA-Z0-9_:@#%&^+\-\u2e80-\u2fff\u3040-\u9fff=]+\}\}|\[\[[^\]\r\n]*(?:日记本|知识库|VCP元思考|AIMemo=True|VCPTimeLine)[^\]\r\n]*\]\]|<<[^>\r\n]*日记本[^>\r\n]*>>|《《[^》\r\n]*(?:日记本|知识库)[^》\r\n]*》》/g
      ) ?? []
    ),
  ];
}
