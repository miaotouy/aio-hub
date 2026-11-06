// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

/** The configuration owner can access only these established files. */
export type LlmConfigurationFile =
  "profiles.json" | "secrets.dat" | "secrets.dat.bak";
export interface LlmConfigurationStorage {
  transaction<T>(
    operation: (check: () => Promise<void>) => Promise<T>
  ): Promise<T>;
  readOptional(name: LlmConfigurationFile): Promise<string | undefined>;
  writeAtomic(name: LlmConfigurationFile, content: string): Promise<void>;
}
