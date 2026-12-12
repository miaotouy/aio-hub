// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import type { ToolRegistry } from "@/services/types";

export default class TranslatorRegistry implements ToolRegistry {
  public readonly id = "translator";
  public readonly runMode = "any";
  public readonly name = "翻译工作台";
  public readonly description = "多渠道文本翻译对比，批量翻译 TXT、Markdown 和字幕文件";
}
