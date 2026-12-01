import { PresetConfigurationError } from "@aiohub/agent-preset-core";
import { ContextDependencyError } from "../../../../../shared/chat/context-errors";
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

import { beforeEach, describe, expect, it, vi } from "vitest";

import { executeContextPipeline } from "../../../../../backend/chat/pipeline/executeContextPipeline";
const mocks = { handleError: vi.fn(async () => {}) };
const ports = {
  logger: { info() {}, debug() {}, warn() {}, error() {} },
  reportProcessorError: mocks.handleError,
};
const execute = (context: PipelineContext, processors: ContextProcessor[]) =>
  executeContextPipeline(context, processors, ports);
import type {
  PipelineContext,
  ContextProcessor,
} from "../../../../../shared/chat/pipeline/types";

describe("Shared context pipeline", () => {
  const createMockContext = (): PipelineContext => ({
    messages: [],
    index: {
      id: "test",
      name: "test",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } as any,
    detail: { id: "test" } as any,
    sharedData: new Map(),
    logs: [],
    agentConfig: {
      id: "test",
      name: "test",
      createdAt: new Date().toISOString(),
      modelId: "test",
      profileId: "test",
    },
    settings: {
      theme: "system",
      fontSize: 14,
      showTokenCount: true,
    } as any,
    timestamp: Date.now(),
  });

  it("should execute processors in order without Pinia/Vue", async () => {
    const executionOrder: string[] = [];

    const processorA: ContextProcessor = {
      id: "processor-a",
      name: "Processor A",
      description: "Test A",
      priority: 10,
      execute: async (ctx) => {
        executionOrder.push("A");
        ctx.sharedData.set("a", true);
      },
    };

    const processorB: ContextProcessor = {
      id: "processor-b",
      name: "Processor B",
      description: "Test B",
      priority: 20,
      execute: async (ctx) => {
        executionOrder.push("B");
        ctx.sharedData.set("b", ctx.sharedData.get("a"));
      },
    };

    const context = createMockContext();

    await execute(context, [processorA, processorB]);

    expect(executionOrder).toEqual(["A", "B"]);
    expect(context.sharedData.get("b")).toBe(true);
  });

  beforeEach(() => {
    mocks.handleError.mockReset();
  });

  it("reports a failed processor and continues with the remaining processors", async () => {
    const executionOrder: string[] = [];
    const failure = new Error("processor failed");
    const failingProcessor: ContextProcessor = {
      id: "failing-processor",
      name: "Failing Processor",
      description: "Fails for the test",
      priority: 10,
      execute: async () => {
        executionOrder.push("failing");
        throw failure;
      },
    };
    const followingProcessor: ContextProcessor = {
      id: "following-processor",
      name: "Following Processor",
      description: "Runs after a failure",
      priority: 20,
      execute: async (context) => {
        executionOrder.push("following");
        context.sharedData.set("continued", true);
      },
    };
    const context = createMockContext();

    const result = await execute(context, [
      failingProcessor,
      followingProcessor,
    ]);

    expect(result).toBe(context);
    expect(executionOrder).toEqual(["failing", "following"]);
    expect(context.sharedData.get("continued")).toBe(true);
    expect(mocks.handleError).toHaveBeenCalledWith(failure, failingProcessor);
  });
  it("stops before downstream request assembly when a preset configuration is invalid", async () => {
    const following = vi.fn();
    const failure = new PresetConfigurationError("invalid preset selection");
    const processors: ContextProcessor[] = [
      {
        id: "primary:injection-assembler",
        name: "Presets",
        description: "Presets",
        priority: 1,
        execute: async () => {
          throw failure;
        },
      },
      {
        id: "downstream",
        name: "Downstream",
        description: "Downstream",
        priority: 2,
        execute: following,
      },
    ];
    await expect(execute(createMockContext(), processors)).rejects.toBe(
      failure
    );
    expect(following).not.toHaveBeenCalled();
  });
  it("records a failed context dependency and prevents downstream dispatch", async () => {
    const failure = new ContextDependencyError("附件读取失败");
    const downstream = vi.fn();
    const ctx = createMockContext();
    const processor: ContextProcessor = {
      id: "asset-resolver",
      name: "附件解析",
      description: "",
      priority: 1,
      execute: async () => {
        throw failure;
      },
    };
    await expect(
      execute(ctx, [
        processor,
        { ...processor, id: "dispatch", execute: downstream },
      ])
    ).rejects.toBe(failure);
    expect(mocks.handleError).toHaveBeenCalledExactlyOnceWith(
      failure,
      processor
    );
    expect(ctx.logs).toContainEqual(
      expect.objectContaining({ processorId: "asset-resolver", level: "error" })
    );
    expect(downstream).not.toHaveBeenCalled();
  });
});
