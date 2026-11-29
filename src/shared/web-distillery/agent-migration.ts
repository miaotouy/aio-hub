// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolCallConfig } from "../agents/types";

const id = "web-distillery";
const fetch = `${id}_fetchPage`;
const aliases = [
  ["quickFetch", "fast"],
  ["smartExtract", "smart"],
  ["jinaFetch", "jina"],
] as const;

/** Fold legacy shortcuts into fetchPage without granting newly reachable engines. */
export function migrateDistilleryAgentConfig(
  config: ToolCallConfig | undefined
): boolean {
  const methods = config?.methodToggles;
  if (!config) return false;
  let changed = false;
  if (
    methods?.[fetch] === false &&
    aliases.some(([name]) =>
      Object.prototype.hasOwnProperty.call(methods, `${id}_${name}`)
    ) &&
    !Object.prototype.hasOwnProperty.call(
      config.toolSettings?.[id] ?? {},
      "allowedEngines"
    )
  ) {
    const allowed = aliases.flatMap(([name, engine]) => {
      const flag = methods[`${id}_${name}`];
      return flag === true || flag === undefined ? [engine] : [];
    });
    if (allowed.length) {
      const settings = (config.toolSettings ??= {});
      settings[id] = { ...settings[id], allowedEngines: allowed };
      changed = true;
      methods[fetch] = true;
      // A dormant fetchPage approval or a shortcut grant cannot approve the merged method.
      if (config.autoApproveMethods) delete config.autoApproveMethods[fetch];
    }
  }
  for (const [name] of aliases) {
    for (const [record, key] of [
      [methods, `${id}_${name}`],
      [config.autoApproveMethods, `${id}_${name}`],
      [config.overrides, `${id}:${name}`],
    ] as const) {
      if (record && Object.prototype.hasOwnProperty.call(record, key)) {
        delete record[key];
        changed = true;
      }
    }
  }
  return changed;
}
