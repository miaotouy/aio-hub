// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { nanoid } from "nanoid";
import { distilleryCookiesClient } from "@/services/backend-distillery-cookies-client";
import {
  COOKIE_EDIT_FIELDS,
  cookieProfileInput,
  MAX_COOKIE_PROFILES,
  MAX_PROFILE_COOKIES,
  type CookieProfileInput,
  type CookieMutation,
  type CookieCatalogSnapshot,
  type CookieProfileSnapshot,
} from "@/shared/web-distillery/cookie-profiles";
import { extractDomainIdentifier } from "@/shared/web-distillery/cookie-match";
import type { CookieEntry, CookieProfile } from "../types";
export { extractDomainIdentifier };
const absoluteUrl = (url: string) =>
  url.includes("://") ? url : `https://${url}`;
export const MAX_PROFILES = MAX_COOKIE_PROFILES;
export const MAX_COOKIES_PER_PROFILE = MAX_PROFILE_COOKIES;
export type CookieProjection = CookieProfile & {
  revision: string;
  catalogRevision: string;
};
const hydrate = (
  item: CookieProfileSnapshot,
  catalogRevision: string
): CookieProjection => ({
  ...item.profile,
  revision: item.revision,
  catalogRevision,
});
export function browserCookies(text: string, url: string): CookieEntry[] {
  const domain = new URL(absoluteUrl(url)).hostname;
  return text.split(";").flatMap((pair) => {
    const i = pair.indexOf("=");
    const name = pair.slice(0, i).trim();
    return i < 0 || !name
      ? []
      : [{ name, value: pair.slice(i + 1).trim(), domain, path: "/" }];
  });
}
/** Window command/projection adapter. Every read comes from the saved backend snapshot. */
export class CookieProfileStore {
  async list(url?: string) {
    const saved: CookieCatalogSnapshot =
      url === undefined
        ? await distilleryCookiesClient.list()
        : await distilleryCookiesClient.matching(absoluteUrl(url));
    return {
      profiles: saved.items.map((item) => hydrate(item, saved.revision)),
      revision: saved.revision,
      encrypted: saved.encrypted,
    };
  }
  async getAll() {
    return (await this.list()).profiles;
  }
  async getById(id: string): Promise<CookieProjection | null> {
    const saved = await distilleryCookiesClient.get(id);
    return saved ? hydrate(saved, saved.catalogRevision) : null;
  }
  async resolveProfileForUrl(
    url: string,
    id?: string
  ): Promise<CookieProjection | null> {
    const saved = await distilleryCookiesClient.match(absoluteUrl(url), id);
    return saved ? hydrate(saved, saved.catalogRevision) : null;
  }
  getActiveProfileForUrl(url: string) {
    return this.resolveProfileForUrl(url);
  }
  async getMatchingProfilesForUrl(url: string) {
    return (await this.list(url)).profiles;
  }
  editable(profile: CookieProfileInput | CookieProfile): CookieProfileInput {
    const data = Object.fromEntries(
      Object.entries(profile).filter(([key]) =>
        (COOKIE_EDIT_FIELDS as readonly string[]).includes(key)
      )
    );
    return cookieProfileInput(JSON.parse(JSON.stringify(data)));
  }
  saveCommand(
    profile: CookieProfileInput,
    expectedRevision: string | null
  ): CookieMutation {
    return {
      type: "save",
      operationId: crypto.randomUUID(),
      expectedRevision,
      profile: this.editable(profile),
    };
  }
  deleteCommand(profile: CookieProjection): CookieMutation {
    return {
      type: "delete",
      operationId: crypto.randomUUID(),
      id: profile.id,
      expectedRevision: profile.revision,
    };
  }
  activationCommand(
    profile: CookieProjection,
    active: boolean
  ): CookieMutation {
    return {
      type: "activate",
      operationId: crypto.randomUUID(),
      id: profile.id,
      expectedRevision: profile.catalogRevision,
      active,
    };
  }
  importCommand(data: unknown, expectedRevision: string): CookieMutation {
    const rows = Array.isArray(data) ? data : [data];
    const profiles = rows.map((item) => {
      if (!item || typeof item !== "object")
        throw Error("身份格式无效，请检查导入内容");
      return this.editable({
        ...item,
        id: item.id ?? nanoid(),
        cookies: item.cookies ?? [],
      });
    });
    return {
      type: "import",
      operationId: crypto.randomUUID(),
      expectedRevision,
      profiles,
    };
  }
  browserDraft(
    text: string,
    url: string,
    localStorage?: Record<string, string>
  ): CookieProfileInput {
    const domain = extractDomainIdentifier(absoluteUrl(url));
    return {
      id: nanoid(),
      name: domain + " — " + new Date().toLocaleDateString("sv-SE"),
      domain,
      cookies: browserCookies(text, url),
      ...(localStorage ? { localStorage } : {}),
    };
  }
  netscapeDraft(
    text: string,
    name: string,
    domain: string
  ): CookieProfileInput {
    if (!text.trim()) throw Error("请输入 Netscape Cookie 文件内容");
    const cookies: CookieEntry[] = [];
    for (const raw of text.split("\n")) {
      const line = raw.trim();
      if (!line || (line.startsWith("#") && !line.startsWith("#HttpOnly_")))
        continue;
      const parts = line.replace(/^#HttpOnly_/, "").split("\t");
      if (parts.length < 7)
        throw Error("Netscape Cookie 行格式无效，请检查后重试");
      const [host, , cookiePath, secure, expires, cookieName, value] = parts;
      const seconds = Number(expires);
      cookies.push({
        name: cookieName.trim(),
        value: value.trim(),
        domain: host.trim().replace(/^\./, ""),
        path: cookiePath || "/",
        secure: secure.toUpperCase() === "TRUE",
        ...(line.startsWith("#HttpOnly_") ? { httpOnly: true } : {}),
        ...(Number.isFinite(seconds) && seconds > 0
          ? { expires: new Date(seconds * 1000).toISOString() }
          : {}),
      });
    }
    return this.editable({ id: nanoid(), name, domain, cookies });
  }
  async captureCommand(
    text: string,
    url: string,
    localStorage?: Record<string, string>
  ) {
    const current = await this.resolveProfileForUrl(url);
    const profile = current
      ? this.editable(current)
      : this.browserDraft("", url);
    const merged = new Map(
      profile.cookies.map((cookie) => [cookie.name, cookie])
    );
    for (const cookie of browserCookies(text, url))
      merged.set(cookie.name, {
        ...(merged.get(cookie.name) ?? cookie),
        value: cookie.value,
      });
    profile.cookies = [...merged.values()];
    if (localStorage && Object.keys(localStorage).length)
      profile.localStorage = localStorage;
    return {
      command: this.saveCommand(profile, current?.revision ?? null),
      activate: !current,
    };
  }
  mutate(command: CookieMutation) {
    return distilleryCookiesClient.mutate(command);
  }
  touch(id: string) {
    return distilleryCookiesClient.touch(id);
  }
  async exportAsJson(id: string) {
    const profile = await this.required(id);
    return JSON.stringify(profile, null, 2);
  }
  async exportAllAsJson() {
    const { profiles } = await this.list();
    return JSON.stringify(
      profiles.map((profile) => this.exportProfile(profile)),
      null,
      2
    );
  }
  private exportProfile({
    revision: _revision,
    catalogRevision: _catalogRevision,
    ...profile
  }: CookieProjection): CookieProfile {
    return profile;
  }
  private async required(id: string) {
    const profile = await this.getById(id);
    if (!profile) throw Error("身份卡片已删除，请重新加载");
    return this.exportProfile(profile);
  }
  async exportAsCurlHeader(id: string) {
    const profile = await this.required(id);
    return (
      '-H "Cookie: ' +
      profile.cookies.map((c) => c.name + "=" + c.value).join("; ") +
      '"'
    );
  }
  async exportAsNetscape(id: string) {
    const profile = await this.required(id);
    const lines = [
      "# Netscape HTTP Cookie File",
      "# Exported from AIO Hub - Profile: " + profile.name,
      "# Domain: " + profile.domain,
      "",
    ];
    for (const c of profile.cookies)
      lines.push(
        [
          c.domain.startsWith(".") ? c.domain : "." + c.domain,
          "TRUE",
          c.path || "/",
          c.secure ? "TRUE" : "FALSE",
          c.expires ? Math.floor(Date.parse(c.expires) / 1000).toString() : "0",
          c.name,
          c.value,
        ].join("\t")
      );
    return lines.join("\n");
  }
}
export const cookieProfileStore = new CookieProfileStore();
