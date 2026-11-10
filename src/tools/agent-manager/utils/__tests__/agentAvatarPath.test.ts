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

import { describe, expect, it } from "vitest";
import {
  getAgentStorageSubdirectory,
  resolveAgentAvatarPath,
} from "../agentAssetUtils";

describe("agent avatar path", () => {
  it("uses the decoupled agent storage directory", () => {
    expect(getAgentStorageSubdirectory("agent-1")).toBe(
      "agent-manager/agents/agent-1"
    );
    expect(getAgentStorageSubdirectory("agent-1", "\\assets\\nested\\")).toBe(
      "agent-manager/agents/agent-1/assets/nested"
    );
    expect(resolveAgentAvatarPath({ id: "agent-1", icon: "avatar.png" })).toBe(
      "appdata://agent-manager/agents/agent-1/avatar.png"
    );
  });

  it("resolves saved nested resource avatars after repository canonicalization", () => {
    expect(
      resolveAgentAvatarPath({
        id: "agent-1",
        icon: "assets/import-batch/assets/avatar.png",
      })
    ).toBe(
      "appdata://agent-manager/agents/agent-1/assets/import-batch/assets/avatar.png"
    );
  });

  it("redirects the legacy llm-chat protocol path", () => {
    expect(
      resolveAgentAvatarPath({
        id: "agent-1",
        icon: "appdata://llm-chat/agents/agent-1/avatar.png",
      })
    ).toBe("appdata://agent-manager/agents/agent-1/avatar.png");
  });

  it("preserves non-file avatar values", () => {
    expect(resolveAgentAvatarPath({ id: "agent-1", icon: "✨" })).toBe("✨");
    expect(
      resolveAgentAvatarPath({
        id: "agent-1",
        icon: "https://example.com/avatar.png",
      })
    ).toBe("https://example.com/avatar.png");
  });
});
