// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import { runToolScript } from "./tool-script";

it("bounds parallel work and lets an isolated guest filter the ordered results", async () => {
  let active = 0,
    peak = 0;
  const value = await runToolScript(
    `
 const rows=await Promise.all([3,1,4,2,5].map(id=>call("read",{id})));
 return {ids:rows.filter(row=>row.id>2).map(row=>row.id),host:[typeof process,typeof require,typeof Bun,typeof fetch]};
 `,
    async (_, args) => {
      peak = Math.max(peak, ++active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active--;
      return args;
    },
    new AbortController().signal,
    true
  );
  expect(peak).toBe(3);
  expect(JSON.parse(value)).toEqual({
    ids: [3, 4, 5],
    host: Array(4).fill("undefined"),
  });
});

it("interrupts runaway guest code without dispatching queued actions", async () => {
  const invoke = vi.fn();
  await expect(
    runToolScript(
      'call("write",{}); while(true){}',
      invoke,
      new AbortController().signal,
      false
    )
  ).rejects.toThrow();
  expect(invoke).not.toHaveBeenCalled();
  expect(
    await runToolScript(
      "return 42",
      invoke,
      new AbortController().signal,
      false
    )
  ).toBe("42");
});
