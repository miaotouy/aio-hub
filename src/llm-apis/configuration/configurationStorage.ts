// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

/** The configuration owner can access only these established files. */
export type LlmConfigurationFile =
  "profiles.json" | "secrets.dat" | "secrets.dat.bak";
export type LlmConfigurationStorage = ChannelFileStorage<LlmConfigurationFile>;

/** Host-neutral transaction port over a fixed set of channel files. */
export interface ChannelFileStorage<Name extends string> {
  transaction<T>(
    operation: (check: () => Promise<void>) => Promise<T>
  ): Promise<T>;
  readOptional(name: Name): Promise<string | undefined>;
  writeAtomic(name: Name, content: string): Promise<void>;
}
