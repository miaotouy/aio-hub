// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import type { RichTextRendererStyleOptions as Style } from "@/shared/rich-text/types";
import type { UserProfile } from "@/shared/user-profiles/types";
import { mergeStyleOptions } from "@/tools/rich-text-renderer/utils/styleUtils";

// 先选发言人的配置，再合并。自定义档案暂停时，空结果也是最终结果。
export function messageStyle(
  global: Style | undefined,
  agent: Style | undefined,
  user?: Pick<
    UserProfile,
    "richTextStyleBehavior" | "richTextStyleOptions"
  > | null
) {
  return mergeStyleOptions(
    global,
    user?.richTextStyleBehavior === "custom" ? user.richTextStyleOptions : agent
  );
}
