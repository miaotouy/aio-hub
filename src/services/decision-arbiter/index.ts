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

import { callDecisionApi } from "@/llm-apis/system-one-core";
import { createModuleLogger } from "@/utils/logger";
import {
  createDecisionArbiter as createPortableDecisionArbiter,
  type DecisionArbiterDeps as PortableDeps,
} from "./core";
export type { Arbiter } from "./core";
export type DecisionArbiterDeps = Omit<
  PortableDeps,
  "callSystemOne" | "logger"
> & {
  callSystemOne?: PortableDeps["callSystemOne"];
};
/** Renderer adapter; the backend supplies its own model transport and diagnostics. */
export function createDecisionArbiter(deps: DecisionArbiterDeps) {
  return createPortableDecisionArbiter({
    ...deps,
    callSystemOne: deps.callSystemOne ?? callDecisionApi,
    logger: createModuleLogger("decision-arbiter"),
  });
}

export * from "./types";
export { evaluateArbitration } from "./evaluator";
export { buildJevQuestionnaire } from "./jevQuestionnaire";
export { detectDangerFeatures } from "./dangerFeatures";
export { describeArbitration } from "./presentation";
export type { ArbitrationPresentation } from "./presentation";
export {
  getDecisionChannelSettings,
  loadDecisionChannelSettings,
  saveDecisionChannelSettings,
} from "./channelConfig";
