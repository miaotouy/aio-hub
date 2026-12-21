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
import { buildEffectiveParameters } from "../../../../shared/chat/parameter-config";
import type { LlmParameters } from "../../../../shared/chat/llm";

describe("parameter-config", () => {
  describe("buildEffectiveParameters", () => {
    it("should filter parameters not in enabledParameters list", () => {
      const params: LlmParameters = {
        temperature: 0.8,
        maxTokens: 1000,
        topP: 0.5,
        enabledParameters: ["temperature", "maxTokens"],
      } as any;

      const result = buildEffectiveParameters(params);

      expect(result.temperature).toBe(0.8);
      expect(result.maxTokens).toBe(1000);
      expect(result.topP).toBeUndefined();
    });

    it("should include all standard parameters if enabledParameters is not provided", () => {
      const params: LlmParameters = {
        temperature: 0.8,
        maxTokens: 1000,
      } as any;

      const result = buildEffectiveParameters(params);

      expect(result.temperature).toBe(0.8);
      expect(result.maxTokens).toBe(1000);
    });

    it("should unwrap enabled custom parameters and let them override standard values", () => {
      const params: LlmParameters = {
        temperature: 0.8,
        enabledParameters: ["temperature"],
        custom: {
          enabled: true,
          params: {
            temperature: 0.5,
            extra_body: { google: { safety_settings: [] } },
          },
        },
      };

      const result = buildEffectiveParameters(params);

      expect(result.temperature).toBe(0.5);
      expect(result.extra_body).toEqual({
        google: { safety_settings: [] },
      });
    });

    it("should ignore disabled wrapped custom parameters", () => {
      const result = buildEffectiveParameters({
        custom: { enabled: false, params: { extra_param: "value" } },
      });

      expect(result.extra_param).toBeUndefined();
    });

    it("should preserve legacy flat custom parameters", () => {
      const result = buildEffectiveParameters({
        custom: {
          temperature: 0.5,
          extra_param: "value",
        },
      } as any);

      expect(result.temperature).toBe(0.5);
      expect(result.extra_param).toBe("value");
    });

    it("should skip undefined values", () => {
      const params: LlmParameters = {
        temperature: undefined,
        maxTokens: 1000,
      } as any;

      const result = buildEffectiveParameters(params);

      expect(result).not.toHaveProperty("temperature");
      expect(result.maxTokens).toBe(1000);
    });
  });
});
