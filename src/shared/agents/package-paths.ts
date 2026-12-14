// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
/** Relative package names, shared by desktop ZIP/directory and mobile ZIP readers. */
export function agentConfigPaths(names: Iterable<string>) {
  return [...names].filter((name) => {
    if (!/\.agent\.(json|ya?ml)$/i.test(name)) return false;
    const parts = name.split("/");
    const stem = parts.pop()!.replace(/\.agent\.(?:json|ya?ml)$/i, "");
    // A role named “assets” may itself own assets/assets.agent.yaml.
    if (parts.length === 1 && parts[0] === stem) return true;
    return !parts.some((part) => part === "assets" || part === "worldbooks");
  });
}

export function agentPackagePaths(
  config: string,
  configCount: number,
  members: { has(path: string): boolean }
) {
  const base = config.slice(0, config.lastIndexOf("/") + 1);
  const stem = config.replace(/\.agent\.(?:json|ya?ml)$/i, "");
  const privateBase = !base && configCount > 1 ? `${stem}/` : base;
  return {
    privateBase,
    bookBase: base,
    resource(relative: string) {
      const candidates = [
        privateBase + relative,
        privateBase + "assets/" + relative,
      ];
      if (base && configCount === 1)
        candidates.push(relative, "assets/" + relative);
      return candidates.find((name) => members.has(name));
    },
    book(relative: string) {
      const path = base + relative;
      if (members.has(path)) return path;
      if (base && members.has(relative)) return relative;
    },
  };
}
