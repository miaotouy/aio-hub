// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import type { RenderPreset } from "@/shared/rich-text/types";

export const vcpDailyNotePreset: RenderPreset = {
  id: "vcp-daily-note",
  name: "VCP 日记",
  description: "日记创建、前后对照与旧格式，跟随当前主题展示",
  content: `今天的观察已经整理好了。

<<<[TOOL_REQUEST]>>>
tool_name:「始」DailyNote「末」,
command:「始」create「末」,
maid:「始」Nova「末」,
Date:「始」2026-12-05「末」,
fileName:「始」冬日观察「末」,
folder:「始」日常记录「末」,
Content:「始」## 下午的散步

风比昨天轻了一些。河边的树叶落了大半，阳光照在水面上。

- **发现**：桥下多了几只水鸟。
- **想做的事**：下次带上相机。

> 把这些小事记下来，回头就能想起今天。「末」,
Tag:「始」生活, 观察, 冬天「末」
<<<[END_TOOL_REQUEST]>>>

补充一处记录：

<<<[TOOL_REQUEST]>>>
tool_name:「始」DailyNote「末」,
command:「始」update「末」,
valet:「始」Kerr「末」,
folder:「始」日常记录「末」,
fileName:「始」冬日观察「末」,
target:「始」桥下多了几只水鸟。「末」,
replace:「始」桥下有 **三只白鹭**，停在浅水处。「末」
<<<[END_TOOL_REQUEST]>>>

<<<DailyNoteStart>>>
Maid: Nova
Date: 2026-12-04
Content: 昨天也来过这里。那时风很大，沿河走了一小段就回去了。
<<<DailyNoteEnd>>>`,
};
