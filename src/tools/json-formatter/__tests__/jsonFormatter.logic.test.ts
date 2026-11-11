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

import { describe, it, expect } from "vitest";
import {
  customJsonStringify,
  formatJson,
  parseJson,
} from "../logic/jsonFormatter.logic";

describe("json-formatter logic", () => {
  describe("parseJson", () => {
    it("应解析标准 JSON 字符串", () => {
      const result = parseJson('{"name":"aio","items":[1,2]}');

      expect(result.success).toBe(true);
      expect(result.data).toEqual({ name: "aio", items: [1, 2] });
    });

    it("空字符串应返回明确错误", () => {
      const result = parseJson("   ");

      expect(result.success).toBe(false);
      expect(result.error).toBe("JSON 字符串为空");
    });

    it("非法 JSON 应返回解析错误而不是抛出", () => {
      const result = parseJson("{name:'aio'}");

      expect(result.success).toBe(false);
      expect(result.error).toContain("JSON 解析错误");
    });
  });

  describe("formatJson", () => {
    it("应按指定缩进格式化对象和数组", () => {
      const result = formatJson('{"name":"aio","items":[1,2]}', {
        expandDepth: 3,
        indentSize: 4,
      });

      expect(result.success).toBe(true);
      expect(result.formatted).toBe(
        '{\n    "name": "aio",\n    "items": [\n        1,\n        2\n    ]\n}'
      );
    });

    it("应根据 expandDepth 压缩深层对象", () => {
      const result = formatJson('{"user":{"name":"aio","tags":["dev"]}}', {
        expandDepth: 1,
        indentSize: 2,
      });

      expect(result.success).toBe(true);
      expect(result.formatted).toBe(
        '{\n  "user": {"name":"aio","tags":["dev"]}\n}'
      );
    });

    it("格式化失败时应保留错误信息", () => {
      const result = formatJson("not json");

      expect(result.success).toBe(false);
      expect(result.formatted).toBe("");
      expect(result.parsed).toBeNull();
      expect(result.error).toContain("JSON 解析错误");
    });
  });

  describe("customJsonStringify", () => {
    it("应处理 null、undefined 和空集合", () => {
      expect(customJsonStringify(null, 3)).toBe("null");
      expect(customJsonStringify(undefined, 3)).toBe("undefined");
      expect(customJsonStringify([], 3)).toBe("[]");
      expect(customJsonStringify({}, 3)).toBe("{}");
    });
  });
});
