// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

export function createStartupTiming() {
  const start = performance.now();
  const stages: Record<string, { durationMs: number; failed?: true }> = {};

  return {
    async measure<T>(name: string, action: () => T | Promise<T>): Promise<T> {
      const started = performance.now();
      try {
        const result = await action();
        stages[name] = { durationMs: Math.round(performance.now() - started) };
        return result;
      } catch (error) {
        stages[name] = {
          durationMs: Math.round(performance.now() - started),
          failed: true,
        };
        throw error;
      }
    },
    summary() {
      return {
        durationMs: Math.round(performance.now() - start),
        stages: { ...stages },
      };
    },
  };
}
