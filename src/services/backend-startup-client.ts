// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { backgroundJsRuntimeBridge } from "./background-js-runtime-bridge";
import type {
  StartupRpc,
  StartupEnableCommand,
} from "../shared/runtime/startup";
export const backendStartupClient = {
  read: () =>
    backgroundJsRuntimeBridge.call<StartupRpc["startup.read"]["result"]>(
      "startup.read",
      null
    ),
  setEnabled: (command: StartupEnableCommand) =>
    backgroundJsRuntimeBridge.call<StartupRpc["startup.setEnabled"]["result"]>(
      "startup.setEnabled",
      command
    ),
};
