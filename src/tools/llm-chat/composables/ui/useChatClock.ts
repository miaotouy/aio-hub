// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createSharedComposable, useNow } from "@vueuse/core";

export const useChatClock = createSharedComposable(() =>
  useNow({ interval: 30_000 })
);
