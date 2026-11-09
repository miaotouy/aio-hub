// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { CookieProfile } from "./types";
type MatchableProfile = Pick<
  CookieProfile,
  "domain" | "domainAliases" | "isActive"
>;
const local = (hostname: string) =>
  hostname === "localhost" || /^\d+\.\d+\.\d+\.\d+$/.test(hostname);
const rootDomain = (hostname: string) =>
  local(hostname) ? hostname : hostname.split(".").slice(-2).join(".");
const matches = (hostname: string, domain: string) =>
  hostname === domain || (!local(hostname) && hostname.endsWith("." + domain));
export function extractDomainIdentifier(url: string): string {
  try {
    const target = new URL(url);
    return local(target.hostname)
      ? target.port && target.port !== "80" && target.port !== "443"
        ? `${target.hostname}:${target.port}`
        : target.hostname
      : rootDomain(target.hostname);
  } catch {
    return "unknown";
  }
}
/** Preserve the workbench's root-domain, subdomain, alias and localhost-port precedence. */
export function matchingCookieProfiles<T extends MatchableProfile>(
  profiles: T[],
  url: string
): T[] {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return [];
  }
  const host = target.hostname,
    domain = extractDomainIdentifier(url);
  return profiles.filter(
    (p) =>
      p.domain === domain ||
      (domain !== host && p.domain === host) ||
      (!local(host) &&
        (p.domain === rootDomain(host) ||
          matches(host, p.domain) ||
          p.domainAliases?.some((alias) => matches(host, alias))))
  );
}
export function activeCookieProfile<T extends MatchableProfile>(
  profiles: T[],
  url: string
): T | null {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return null;
  }
  const active = profiles.filter((profile) => profile.isActive),
    host = target.hostname;
  return (
    active.find((p) => p.domain === extractDomainIdentifier(url)) ??
    active.find((p) => p.domain === host) ??
    (!local(host)
      ? (active.find((p) => p.domain === rootDomain(host)) ??
        active.find((p) => matches(host, p.domain)) ??
        active.find((p) =>
          p.domainAliases?.some((alias) => matches(host, alias))
        ))
      : null) ??
    null
  );
}
