// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
/** In-memory ports for the shared execution core; production owners live in src/backend/chat. */
import {
  executeSingleNode,
  type SingleNodeExecutionPorts,
} from "../../../../../backend/chat/execution/single-node-executor";
import {
  runChatOrchestration,
  type ChatOrchestrationPorts,
} from "../../../../../backend/chat/execution/chat-orchestrator";
import {
  createChatResponseHandler,
  type ChatResponsePorts,
} from "../../../../../backend/chat/execution/response-handler";
import { executionNodes } from "@/backend/chat/execution-nodes";
import { DEFAULT_SETTINGS } from "../../../../../shared/chat/default-settings";
import { isAbortError, isTimeoutError } from "@/llm-apis/errors";
import {
  appendStreamingMessageChunk,
  completeAndDisposeStreamingMessageSource,
} from "../../../composables/chat/useStreamingMessageSources";
const logger = { info() {}, warn() {}, debug() {} };
export function responseFixture(ports: Partial<ChatResponsePorts> = {}) {
  return createChatResponseHandler({
    logger,
    getRequestSettings: () => DEFAULT_SETTINGS.requestSettings,
    persistSession: async () => {},
    calculateTokens: async (text) => ({
      count: text.length,
      isEstimated: false,
      tokenizerName: "fixture",
    }),
    processInlineData: async (text) => ({ processedText: text, newAssets: [] }),
    importAssetFromBytes: async () => {
      throw Error("Unexpected generated asset import");
    },
    publishDelta() {},
    appendStreamChunk: appendStreamingMessageChunk,
    completeStream: completeAndDisposeStreamingMessageSource,
    scheduleFrame: (callback) => requestAnimationFrame(callback),
    cancelFrame: (handle) => cancelAnimationFrame(handle as number),
    isCancelled: () => false,
    isAbortError,
    isTimeoutError,
    reportError() {},
    ...ports,
  });
}
export function singleNodeFixture(
  ports: Partial<SingleNodeExecutionPorts> = {}
) {
  const response = responseFixture();
  const host: SingleNodeExecutionPorts = {
    getSettings: () => DEFAULT_SETTINGS,
    getSessionIndex: () => undefined,
    getProfileById: () => undefined,
    buildEffectiveParameters: () => ({}),
    getAvailableAnchors: () => [],
    loadWorldbooks: async () => undefined,
    getAssetById: async () => null,
    ensureTranscriptions: async (assets) =>
      new Map(assets.map((asset) => [asset.id, asset])),
    executePipeline: async () => {},
    sendRequest: async () => {
      throw Error("Unexpected model request");
    },
    ...response,
    checkAndCompress: async () => undefined,
    isAbortError,
    nodes: executionNodes,
    snapshots: {
      loadSettings: async () => ({ enabled: false, saveTextPreview: false }),
      prepare: async () => {
        throw Error("Unexpected snapshot preparation");
      },
      reportError() {},
      createRecorder: () => {
        throw Error("Unexpected snapshot capture");
      },
    },
    logger,
    ...ports,
  };
  return {
    execute: (params: Parameters<typeof executeSingleNode>[0]) =>
      executeSingleNode(params, host),
  };
}
export function orchestrationFixture(
  ports: Partial<ChatOrchestrationPorts> = {}
) {
  const single = singleNodeFixture();
  const response = responseFixture();
  const host: ChatOrchestrationPorts = {
    executeSingleNode: single.execute,
    parseRequests: () => [],
    processCycle: async () => {
      throw Error("Unexpected tool cycle");
    },
    formatCycleResults: () => "tool result",
    waitForContextCompression: async () => false,
    getNodePath: executionNodes.getNodePath,
    updateActiveLeaf: executionNodes.updateActiveLeaf,
    persistSession: async () => {},
    generateSessionTopic() {},
    handleNodeError: response.handleNodeError,
    logger,
    ...ports,
  };
  return {
    orchestrate: (params: Parameters<typeof runChatOrchestration>[0]) =>
      runChatOrchestration(params, host),
  };
}
