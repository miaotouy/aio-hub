// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { CookieEntry, CookieProfile } from "./types";
import { isEntityId } from "../runtime/entity-id";
export const MAX_COOKIE_PROFILES = 100;
export const MAX_PROFILE_COOKIES = 200;
export const COOKIE_PROFILE_FIELDS = [
  "id",
  "name",
  "domain",
  "domainAliases",
  "cookies",
  "localStorage",
  "notes",
  "isActive",
  "createdAt",
  "updatedAt",
  "lastUsedAt",
] as const;
export const COOKIE_FIELDS = [
  "name",
  "value",
  "domain",
  "path",
  "expires",
  "httpOnly",
  "secure",
  "sameSite",
] as const;
export const COOKIE_EDIT_FIELDS = [
  "id",
  "name",
  "domain",
  "domainAliases",
  "cookies",
  "localStorage",
  "notes",
] as const;
export type CookieProfileInput = Pick<
  CookieProfile,
  | "id"
  | "name"
  | "domain"
  | "cookies"
  | "domainAliases"
  | "localStorage"
  | "notes"
>;
export interface CookieProfileSnapshot {
  profile: CookieProfile;
  revision: string;
}
export interface CookieCatalogSnapshot {
  items: CookieProfileSnapshot[];
  revision: string;
  encrypted: boolean;
}
export interface CookieReceipt {
  revision: string;
  entities: Array<{ id: string; revision: string | null }>;
}
export type CookieMutation = {
  operationId: string;
  expectedRevision: string | null;
} & (
  | { type: "save"; profile: CookieProfileInput }
  | { type: "delete"; id: string }
  | { type: "activate"; id: string; active: boolean }
  | { type: "import"; profiles: CookieProfileInput[] }
);
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const invalid = (): never => {
  throw Error("Cookie 身份格式无效，请检查名称、域名和 Cookie 后重试");
};
const text = (value: unknown, max: number): string => {
  if (typeof value !== "string" || value.length > max || value.includes("\0"))
    return invalid();
  return value;
};
export function normalizeCookieProfile(
  value: unknown,
  input = false
): CookieProfile {
  if (
    !object(value) ||
    !isEntityId(value.id) ||
    (input &&
      Object.keys(value).some(
        (key) => !(COOKIE_EDIT_FIELDS as readonly string[]).includes(key)
      ))
  )
    invalid();
  const v = value as Record<string, unknown>;
  const name = text(v.name, 256),
    domain = text(v.domain, 512);
  if (!name.trim() || !domain.trim() || /[\s/\\?#@]/.test(domain)) invalid();
  if (!Array.isArray(v.cookies) || v.cookies.length > MAX_PROFILE_COOKIES)
    invalid();
  const cookies = (v.cookies as unknown[]).map((value) => {
    if (
      !object(value) ||
      (input &&
        Object.keys(value).some(
          (key) => !(COOKIE_FIELDS as readonly string[]).includes(key)
        ))
    )
      return invalid();
    const cookie: CookieEntry = {
      name: text(value.name, 1024),
      value: text(value.value, 4 * 1024 ** 2),
      domain: text(value.domain ?? domain, 512),
      path: text(value.path ?? "/", 8192),
    };
    if (!cookie.name.trim()) invalid();
    if (value.expires !== undefined) {
      cookie.expires = text(value.expires, 64);
      if (cookie.expires && !Number.isFinite(Date.parse(cookie.expires)))
        invalid();
    }
    for (const key of ["secure", "httpOnly"] as const)
      if (value[key] !== undefined) {
        const flag = value[key];
        if (typeof flag !== "boolean") return invalid();
        cookie[key] = flag;
      }
    if (value.sameSite !== undefined) {
      if (!["Strict", "Lax", "None"].includes(value.sameSite as string))
        invalid();
      cookie.sameSite = value.sameSite as CookieEntry["sameSite"];
    }
    return cookie;
  });
  const profile: CookieProfile = {
    id: v.id as string,
    name,
    domain,
    cookies,
    isActive: false,
    createdAt: "",
    updatedAt: "",
  };
  if (v.domainAliases !== undefined) {
    if (!Array.isArray(v.domainAliases) || v.domainAliases.length > 100)
      invalid();
    profile.domainAliases = (v.domainAliases as unknown[]).map((value) => {
      const alias = text(value, 512);
      if (!alias.trim() || /[\s/\\?#@]/.test(alias)) invalid();
      return alias;
    });
  }
  if (v.localStorage !== undefined) {
    if (!object(v.localStorage) || Object.keys(v.localStorage).length > 2048)
      invalid();
    profile.localStorage = Object.fromEntries(
      Object.entries(v.localStorage as Record<string, unknown>).map(
        ([key, value]) => [text(key, 4096), text(value, 4 * 1024 ** 2)]
      )
    );
  }
  if (v.notes !== undefined) profile.notes = text(v.notes, 65536);
  if (!input) {
    if (v.isActive !== undefined && typeof v.isActive !== "boolean") invalid();
    profile.isActive = (v.isActive as boolean | undefined) ?? false;
    for (const key of ["createdAt", "updatedAt", "lastUsedAt"] as const)
      if (v[key] !== undefined) {
        const date = text(v[key], 64);
        if (date && !Number.isFinite(Date.parse(date))) invalid();
        profile[key] = date;
      }
  }
  return profile;
}
export function cookieProfileInput(value: unknown): CookieProfileInput {
  const data = normalizeCookieProfile(value, true);
  return Object.fromEntries(
    Object.entries(data).filter(([key]) =>
      (COOKIE_EDIT_FIELDS as readonly string[]).includes(key)
    )
  ) as unknown as CookieProfileInput;
}

export interface CookieProfileReadSnapshot extends CookieProfileSnapshot {
  catalogRevision: string;
  encrypted: boolean;
}
export const COOKIE_REPOSITORY_METHODS = [
  "distilleryCookies.list",
  "distilleryCookies.get",
  "distilleryCookies.match",
  "distilleryCookies.matching",
  "distilleryCookies.mutate",
  "distilleryCookies.touch",
] as const;
