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
  applyFilter,
  applyPlainTextFilter,
} from "../../../shared/tools/data-filter";

const sampleData = {
  data: {
    items: [
      { id: 1, name: "alpha", title: "Draft", active: true, score: 88 },
      { id: 2, name: "beta", title: "Published", active: false, score: 61 },
      { id: 3, name: "gamma", title: "Published", active: true, score: 95 },
    ],
  },
};

describe("data-filter logic", () => {
  describe("applyPlainTextFilter", () => {
    it("按固定种子随机删除指定数量的非空行并保留顺序", () => {
      const input = "a\n\nb\nc\n";
      const options = {
        method: "random-remove" as const,
        removeMode: "count" as const,
        removeCount: 1,
        ignoreEmptyLines: true,
        seed: 42,
      };
      const result = applyPlainTextFilter(input, options);

      expect(result.total).toBe(4);
      expect(result.removed).toBe(1);
      expect(result.filtered).toBe(3);
      expect(result.text.endsWith("\n")).toBe(true);
      expect(result.text.split("\n")).toContain("");
      expect(result.text).toBe(applyPlainTextFilter(input, options).text);
    });

    it("按目标保留行数随机保留指定数量并删除其余行", () => {
      const input = "1\n2\n3\n4\n5";
      const options = {
        method: "random-remove" as const,
        removeMode: "keep" as const,
        keepCount: 2,
        seed: 99,
      };
      const result = applyPlainTextFilter(input, options);

      expect(result.total).toBe(5);
      expect(result.filtered).toBe(2);
      expect(result.removed).toBe(3);
      expect(result.text.split("\n")).toHaveLength(2);
      expect(result.text).toBe(applyPlainTextFilter(input, options).text);
    });

    it("目标保留行数超过实际行数时应全部保留", () => {
      const result = applyPlainTextFilter("a\nb\nc", {
        method: "random-remove",
        removeMode: "keep",
        keepCount: 10,
      });

      expect(result.removed).toBe(0);
      expect(result.filtered).toBe(3);
      expect(result.text).toBe("a\nb\nc");
    });

    it("目标保留行数为负数时应返回错误", () => {
      const result = applyPlainTextFilter("a\nb", {
        method: "random-remove",
        removeMode: "keep",
        keepCount: -1,
      });

      expect(result.removed).toBe(0);
      expect(result.error).toContain("大于等于 0");
    });

    it("保留关键字命中的行始终不删除", () => {
      const result = applyPlainTextFilter("keep-a\nb\nc\nkeep-b", {
        method: "random-remove",
        removeMode: "ratio",
        removeRatio: 100,
        keepKeywords: ["keep"],
        seed: 5,
      });

      expect(result.removed).toBe(2);
      expect(result.filtered).toBe(2);
      expect(result.text).toBe("keep-a\nkeep-b");
    });

    it("停用保留关键字后关键字行也参与删除", () => {
      const result = applyPlainTextFilter("keep-a\nb\nkeep-b\nc", {
        method: "random-remove",
        removeMode: "ratio",
        removeRatio: 100,
        keepKeywords: ["keep"],
        keepKeywordsEnabled: false,
      });

      expect(result.removed).toBe(4);
      expect(result.filtered).toBe(0);
      expect(result.text).toBe("");
    });

    it("按比例删除并校验范围", () => {
      const result = applyPlainTextFilter("1\r\n2\r\n3\r\n4", {
        method: "random-remove",
        removeMode: "ratio",
        removeRatio: 50,
        seed: 7,
      });
      expect(result.removed).toBe(2);
      expect(result.filtered).toBe(2);
      expect(result.text).toContain("\r\n");
      expect(result.text.split("\r\n")).toHaveLength(2);
      expect(
        applyPlainTextFilter("a\nb", {
          method: "random-remove",
          removeMode: "ratio",
          removeRatio: 101,
        }).error
      ).toContain("0 到 100");
    });
  });

  describe("applyFilter", () => {
    it("应按 dataPath 定位深层数组并用 AND 条件过滤", () => {
      const result = applyFilter(sampleData, {
        dataPath: "data.items",
        conditions: [
          { key: "active", operator: "eq", value: true },
          { key: "score", operator: "ge", value: 90 },
        ],
      });

      expect(result.error).toBeUndefined();
      expect(result.total).toBe(3);
      expect(result.filtered).toBe(1);
      expect(result.data).toEqual([
        { id: 3, name: "gamma", title: "Published", active: true, score: 95 },
      ]);
    });

    it("同一条件中的多键应使用 OR 逻辑", () => {
      const result = applyFilter(sampleData.data.items, {
        conditions: [
          { key: "name,title", operator: "contains", value: "Draft" },
        ],
      });

      expect(result.filtered).toBe(1);
      expect(result.data[0].id).toBe(1);
    });

    it("应跳过禁用条件并支持反向保留未匹配项", () => {
      const result = applyFilter(sampleData.data.items, {
        conditions: [
          { key: "active", operator: "eq", value: true },
          { key: "score", operator: "gt", value: 90, enabled: false },
        ],
        keepUnmatched: true,
      });

      expect(result.total).toBe(3);
      expect(result.filtered).toBe(1);
      expect(result.data).toEqual([
        { id: 2, name: "beta", title: "Published", active: false, score: 61 },
      ]);
    });

    it("应执行自定义脚本条件", () => {
      const result = applyFilter(sampleData.data.items, {
        conditions: [
          {
            key: "",
            operator: "custom",
            value: 80,
            customScript: "item.score > value && item.title === 'Published'",
          },
        ],
      });

      expect(result.filtered).toBe(1);
      expect(result.data[0].id).toBe(3);
    });

    it("自定义脚本异常时应保留原数据", () => {
      const result = applyFilter(sampleData.data.items, {
        conditions: [
          { key: "", operator: "custom", customScript: "item.missing(" },
        ],
      });

      expect(result.filtered).toBe(3);
    });

    it("目标路径不是数组时应返回明确错误", () => {
      const result = applyFilter(sampleData, {
        dataPath: "data",
        conditions: [],
      });

      expect(result.error).toBe("目标路径不是一个数组");
      expect(result.total).toBe(0);
    });
  });
});
