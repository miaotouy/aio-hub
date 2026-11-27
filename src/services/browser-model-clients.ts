// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
// Browser and development hosts load executors on demand; desktop packages resolve this catalogue to null.
export const browserModelClients = {
  channel: () => import("./browser-channel-client"),
  decision: () => import("./browser-decision-client"),
  embedding: () => import("./browser-embedding-client"),
  modelList: () => import("./browser-model-list-client"),
};
