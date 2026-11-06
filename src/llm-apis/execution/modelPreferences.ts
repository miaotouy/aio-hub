// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { LlmProxySettings } from "../transports/capabilities";
export interface ModelPreferences {
  proxy: LlmProxySettings;
  vcpWsUrl: string;
}
/** Only fixed, actionable messages cross the task error boundary. */
export class ModelPreferencesError extends Error {
  readonly code = "MODEL_PREFERENCES_INVALID";
  constructor(message: string) {
    super(message);
    this.name = "ModelPreferencesError";
  }
}
