// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import { styleVariables } from "@/tools/rich-text-renderer/utils/styleUtils";
import { messageStyle } from "../messageStyle";

it("keeps custom user messages independent when the profile layer is paused", () => {
  const agent = { strong: { color: "orange", inherit: true } };
  const user = {
    richTextStyleBehavior: "custom" as const,
    richTextStyleOptions: { globalEnabled: false, strong: { color: "blue" } },
  };
  const global = { strong: { color: "teal" } };
  const color = (style: ReturnType<typeof messageStyle>) =>
    styleVariables(style)["--md-strong-color"];
  expect(color(messageStyle(undefined, agent, user))).toBeUndefined();
  expect(
    color(messageStyle({ ...global, globalEnabled: false }, agent, user))
  ).toBeUndefined();
  expect(color(messageStyle(global, agent, user))).toBe("teal");
  expect(
    color(
      messageStyle(global, agent, {
        ...user,
        richTextStyleBehavior: "follow_agent",
      })
    )
  ).toBe("orange");
  expect(color(messageStyle(global, agent, {}))).toBe("orange");
  user.richTextStyleOptions.globalEnabled = true;
  expect(color(messageStyle(global, agent, user))).toBe("blue");
});
