// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { backendToolsClient } from "./backend-tools-client";
import { createBackendCanvasProjectsClient } from "@/shared/canvas/project-client";
export const backendCanvasProjectsClient =
  createBackendCanvasProjectsClient(backendToolsClient);
