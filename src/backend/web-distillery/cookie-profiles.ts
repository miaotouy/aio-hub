// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { isEntityId } from "../../shared/runtime/entity-id";
import {
  activeCookieProfile,
  matchingCookieProfiles,
} from "../../shared/web-distillery/cookie-match";
import {
  COOKIE_FIELDS,
  COOKIE_PROFILE_FIELDS,
  MAX_COOKIE_PROFILES,
  cookieProfileInput,
  normalizeCookieProfile,
  type CookieMutation,
  type CookieProfileInput,
  type CookieProfileSnapshot,
  type CookieReceipt,
} from "../../shared/web-distillery/cookie-profiles";
import type { CookieProfile } from "../../shared/web-distillery/types";
import { assertJson } from "../tools/types";
import { DistilleryCookieCrypto, type CookieCryptoPort } from "./cookie-crypto";
import {
  JsonDocumentFile,
  dataObject,
  dataRevision,
  documentHash,
} from "../storage/json-document";
interface Row {
  raw: Record<string, unknown>;
  profile: CookieProfile;
}
/** Saved identity authority. Receipts contain revisions only; secret values stay in the direct domain path. */
export class DistilleryCookieRepository {
  private file: JsonDocumentFile;
  private closing?: Promise<void>;
  constructor(
    root: string,
    private changed?: () => void,
    private crypto: CookieCryptoPort = new DistilleryCookieCrypto()
  ) {
    this.file = new JsonDocumentFile({
      root,
      file: "web-distillery/cookie-profiles.json",
      code: "DISTILLERY_COOKIES",
      label: "Cookie 身份",
    });
  }
  withRepositoryRestore<T>(action: () => Promise<T>): Promise<T> {
    return this.crypto.withRepositoryRestore
      ? this.crypto.withRepositoryRestore(action)
      : action();
  }
  archiveScope<T>(action: () => Promise<T>, restoring: boolean) {
    return this.file.archiveScope(action, restoring, this.changed);
  }
  validateArchive(paths?: readonly string[]) {
    return this.file.validateArchive(paths, (value) => this.views(value));
  }
  async call(method: string, payload: unknown): Promise<unknown> {
    if (method === "distilleryCookies.list") {
      if (payload !== null) this.file.fail("INVALID", "身份列表查询无需参数");
      return this.list();
    }
    if (method === "distilleryCookies.mutate") return this.mutate(payload);
    if (!dataObject(payload))
      this.file.fail("INVALID", "Cookie 身份查询参数无效");
    const fields =
      method === "distilleryCookies.match"
        ? ["url", "id"]
        : method === "distilleryCookies.matching"
          ? ["url"]
          : ["id"];
    if (Object.keys(payload).some((key) => !fields.includes(key)))
      this.file.fail("INVALID", "Cookie 身份查询包含无效字段");
    if (
      method === "distilleryCookies.get" ||
      method === "distilleryCookies.touch"
    ) {
      if (typeof payload.id !== "string")
        this.file.fail("INVALID", "请选择有效的 Cookie 身份");
      return method === "distilleryCookies.get"
        ? this.get(payload.id)
        : this.touch(payload.id);
    }
    if (
      typeof payload.url !== "string" ||
      (payload.id !== undefined && typeof payload.id !== "string")
    )
      this.file.fail("INVALID", "Cookie 身份匹配参数无效");
    if (method === "distilleryCookies.match")
      return this.match(payload.url, payload.id as string | undefined);
    if (method === "distilleryCookies.matching")
      return this.matching(payload.url);
    return this.file.fail("INVALID", "Cookie 身份操作无效");
  }
  private invalid(): never {
    return this.file.fail(
      "INVALID",
      "Cookie 身份文件格式无效，原文件已保留，请检查后重新加载"
    );
  }
  private views(document: Record<string, unknown>) {
    if (
      (document.encrypted !== undefined &&
        typeof document.encrypted !== "boolean") ||
      (document.profiles !== undefined &&
        (!Array.isArray(document.profiles) ||
          document.profiles.length > MAX_COOKIE_PROFILES))
    )
      this.invalid();
    const rows: Row[] = ((document.profiles ?? []) as unknown[]).map(
      (raw, index) => {
        if (!dataObject(raw)) return this.invalid();
        try {
          return {
            raw,
            profile: normalizeCookieProfile({
              ...raw,
              id: raw.id ?? "legacy-" + documentHash([index, raw]).slice(0, 32),
            }),
          };
        } catch {
          return this.invalid();
        }
      }
    );
    if (new Set(rows.map((row) => row.profile.id)).size !== rows.length)
      this.invalid();
    return { rows, encrypted: document.encrypted === true };
  }
  private async loaded(document: Record<string, unknown>) {
    const view = this.views(document);
    const decoded = await this.decoded(view.rows, view.encrypted);
    view.rows.forEach((row, index) => (row.profile = decoded[index]));
    return view;
  }
  private revision(row: Row): string {
    const {
      lastUsedAt: _usage,
      createdAt: _created,
      updatedAt: _updated,
      ...stable
    } = normalizeCookieProfile(row.profile);
    return documentHash(stable);
  }
  private catalogRevision(rows: Row[]) {
    return documentHash(
      rows.map((row) => [row.profile.id, this.revision(row)])
    );
  }
  private async decoded(
    rows: Row[],
    encrypted: boolean
  ): Promise<CookieProfile[]> {
    const profiles = rows.map((row) => structuredClone(row.profile));
    if (encrypted) {
      const values = profiles.flatMap((profile) =>
        profile.cookies.map((cookie) => cookie.value)
      );
      if (values.length) {
        const decoded = await this.crypto.decrypt(values);
        if (
          decoded.length !== values.length ||
          decoded.some((value) => typeof value !== "string")
        )
          this.file.fail(
            "DECRYPT_FAILED",
            "Cookie 身份解密失败，原文件已保留，请检查系统凭证服务后重试"
          );
        let index = 0;
        for (const profile of profiles)
          for (const cookie of profile.cookies) cookie.value = decoded[index++];
      }
    }
    return profiles;
  }
  async list() {
    const { rows, encrypted } = await this.loaded(
      (await this.file.read()).value
    );
    const profiles = rows.map((row) => structuredClone(row.profile));
    return {
      items: profiles.map((profile, index): CookieProfileSnapshot => ({
        profile,
        revision: this.revision(rows[index]),
      })),
      revision: this.catalogRevision(rows),
      encrypted,
    };
  }
  async get(id: string) {
    if (!isEntityId(id)) this.file.fail("INVALID", "请选择有效的 Cookie 身份");
    const { rows, encrypted } = await this.loaded(
        (await this.file.read()).value
      ),
      row = rows.find((row) => row.profile.id === id);
    if (!row) return null;
    return {
      profile: structuredClone(row.profile),
      revision: this.revision(row),
      catalogRevision: this.catalogRevision(rows),
      encrypted,
    };
  }
  private url(value: string) {
    try {
      const target = new URL(value);
      if (
        value.length > 8192 ||
        !["http:", "https:"].includes(target.protocol) ||
        target.username ||
        target.password
      )
        throw Error();
      return target.href;
    } catch {
      return this.file.fail(
        "INVALID",
        "请输入有效的 HTTP 或 HTTPS 身份匹配地址"
      );
    }
  }
  async match(url: string, id?: string) {
    url = this.url(url);
    if (id !== undefined && !isEntityId(id))
      this.file.fail("INVALID", "请选择有效的 Cookie 身份");
    const { rows, encrypted } = await this.loaded(
      (await this.file.read()).value
    );
    const profiles = rows.map((row) => row.profile);
    const selected =
      profiles.find((profile) => profile.id === id) ??
      activeCookieProfile(profiles, url);
    if (!selected) return null;
    const row = rows.find((row) => row.profile.id === selected.id)!;
    return {
      profile: structuredClone(row.profile),
      revision: this.revision(row),
      catalogRevision: this.catalogRevision(rows),
      encrypted,
    };
  }
  async matching(url: string) {
    url = this.url(url);
    const { rows, encrypted } = await this.loaded(
      (await this.file.read()).value
    );
    const matching = matchingCookieProfiles(
      rows.map((row) => row.profile),
      url
    );
    const selected = rows.filter((row) =>
      matching.some((profile) => profile.id === row.profile.id)
    );
    const profiles = selected.map((row) => structuredClone(row.profile));
    return {
      items: profiles.map((profile, index) => ({
        profile,
        revision: this.revision(selected[index]),
      })),
      revision: this.catalogRevision(rows),
      encrypted,
    };
  }
  private savedRow(input: CookieProfileInput, before?: Row): Row {
    const now = new Date().toISOString();
    const profile: CookieProfile = {
      ...input,
      isActive:
        before?.profile.domain === input.domain && !!before.profile.isActive,
      createdAt: before?.profile.createdAt || now,
      updatedAt: now,
      ...(before?.profile.lastUsedAt
        ? { lastUsedAt: before.profile.lastUsedAt }
        : {}),
    };
    const future = Object.fromEntries(
      Object.entries(before?.raw ?? {}).filter(
        ([key]) => !(COOKIE_PROFILE_FIELDS as readonly string[]).includes(key)
      )
    );
    const oldCookies = (before?.raw.cookies ?? []) as Record<string, unknown>[];
    const cookies = profile.cookies.map((cookie) => {
      const index =
        before?.profile.cookies.findIndex(
          (old) =>
            old.name === cookie.name &&
            old.domain === cookie.domain &&
            old.path === cookie.path
        ) ?? -1;
      const extra = Object.fromEntries(
        Object.entries(oldCookies[index] ?? {}).filter(
          ([key]) => !(COOKIE_FIELDS as readonly string[]).includes(key)
        )
      );
      return { ...extra, ...cookie };
    });
    return { profile, raw: { ...future, ...profile, cookies } };
  }
  private command(value: unknown): CookieMutation {
    assertJson(value);
    if (
      !dataObject(value) ||
      !isEntityId(value.operationId) ||
      !(
        value.expectedRevision === null || dataRevision(value.expectedRevision)
      ) ||
      !["save", "delete", "activate", "import"].includes(value.type as string)
    )
      this.file.fail("INVALID", "请完整加载 Cookie 身份后再操作");
    const fields =
      value.type === "save"
        ? ["profile"]
        : value.type === "import"
          ? ["profiles"]
          : value.type === "activate"
            ? ["id", "active"]
            : ["id"];
    if (
      Object.keys(value).some(
        (key) =>
          !["type", "operationId", "expectedRevision", ...fields].includes(key)
      )
    )
      this.file.fail("INVALID", "Cookie 身份操作包含无效字段");
    const command = structuredClone(value) as unknown as CookieMutation;
    try {
      if (command.type === "save")
        command.profile = cookieProfileInput(command.profile);
      else if (command.type === "import") {
        if (
          !Array.isArray(command.profiles) ||
          command.profiles.length > MAX_COOKIE_PROFILES
        )
          throw Error();
        command.profiles = command.profiles.map(cookieProfileInput);
        if (
          new Set(command.profiles.map((profile) => profile.id)).size !==
          command.profiles.length
        )
          throw Error();
      } else if (
        !isEntityId(command.id) ||
        (command.type === "activate" && typeof command.active !== "boolean")
      )
        throw Error();
    } catch {
      this.file.fail(
        "INVALID",
        "Cookie 身份格式无效，请检查名称、域名和 Cookie 后重试"
      );
    }
    return command;
  }
  async mutate(value: unknown): Promise<CookieReceipt> {
    const command = this.command(value);
    const fingerprint = documentHash([
      command.type,
      command.expectedRevision,
      command.type === "save"
        ? command.profile
        : command.type === "import"
          ? command.profiles
          : command.type === "activate"
            ? [command.id, command.active]
            : command.id,
    ]);
    return this.file.transact(
      async (document) => {
        const { rows, encrypted } = await this.loaded(document);
        const existingKey =
          encrypted &&
          rows.some((row) =>
            (row.raw.cookies as Record<string, unknown>[]).some(
              (cookie) =>
                typeof cookie.value === "string" &&
                cookie.value.startsWith("enc:")
            )
          );
        const catalog = this.catalogRevision(rows);
        const id =
          command.type === "save"
            ? command.profile.id
            : command.type !== "import"
              ? command.id
              : null;
        const index = rows.findIndex((row) => row.profile.id === id),
          before = rows[index];
        const expected =
          command.type === "activate" || command.type === "import"
            ? catalog
            : before
              ? this.revision(before)
              : null;
        if (expected !== command.expectedRevision)
          this.file.fail(
            "CONFLICT",
            "Cookie 身份已更新，请保留当前草稿并重新加载"
          );
        if (
          (command.type === "delete" || command.type === "activate") &&
          !before
        )
          this.file.fail("MISSING", "Cookie 身份已删除，请重新加载列表");
        const changed = new Set<string>(),
          removed = new Set<string>();
        const upsert = (profile: CookieProfileInput) => {
          const index = rows.findIndex((row) => row.profile.id === profile.id),
            row = this.savedRow(profile, rows[index]);
          if (index >= 0) rows[index] = row;
          else rows.push(row);
          changed.add(profile.id);
        };
        if (command.type === "save") upsert(command.profile);
        else if (command.type === "import") command.profiles.forEach(upsert);
        else if (command.type === "delete") {
          rows.splice(index, 1);
          removed.add(command.id);
        } else {
          for (const row of rows)
            if (row.profile.domain === before.profile.domain) {
              const active =
                row.profile.id === command.id ? command.active : false;
              if (row.profile.isActive !== active) {
                row.profile.isActive = active;
                row.raw = {
                  ...row.raw,
                  isActive: active,
                  updatedAt: new Date().toISOString(),
                };
                if (active) row.raw.lastUsedAt = row.raw.updatedAt;
                changed.add(row.profile.id);
              }
            }
        }
        if (rows.length > MAX_COOKIE_PROFILES)
          this.file.fail("LIMIT", "身份卡片数量已达上限，请整理后重试");
        // Legacy imports could retain several active rows; preserve the original first-match execution choice.
        const activeDomains = new Set<string>();
        for (const row of rows)
          if (row.profile.isActive) {
            if (activeDomains.has(row.profile.domain)) {
              row.profile.isActive = false;
              row.raw = {
                ...row.raw,
                isActive: false,
                updatedAt: new Date().toISOString(),
              };
              changed.add(row.profile.id);
            } else activeDomains.add(row.profile.domain);
          }
        let storedEncrypted = encrypted;
        if (command.type === "save" || command.type === "import") {
          const selected = rows.filter(
            (row) => !encrypted || changed.has(row.profile.id)
          );
          const values = selected.flatMap((row) =>
            row.profile.cookies.map((cookie) => cookie.value)
          );
          const encoded = values.length
            ? await this.crypto.encrypt(values, undefined, existingKey)
            : [];
          if (
            encoded.length !== values.length ||
            encoded.some(
              (value) =>
                typeof value !== "string" ||
                !/^enc:[A-Za-z0-9+/]+={0,2}$/.test(value)
            )
          )
            this.file.fail(
              "ENCRYPT_FAILED",
              "Cookie 身份加密失败，原文件已保留，请检查系统凭证服务后重试"
            );
          let index = 0;
          for (const row of selected)
            row.raw = {
              ...row.raw,
              cookies: (row.raw.cookies as Record<string, unknown>[]).map(
                (cookie) => ({ ...cookie, value: encoded[index++] })
              ),
            };
          storedEncrypted = true;
        }
        const result: CookieReceipt = {
          revision: this.catalogRevision(rows),
          entities: [
            ...new Set([...changed, ...removed, ...(id ? [id] : [])]),
          ].map((id) => {
            const row = rows.find((row) => row.profile.id === id);
            return {
              id,
              revision: row ? this.revision(row) : null,
            };
          }),
        };
        return {
          result,
          next: {
            ...document,
            encrypted: storedEncrypted,
            profiles: rows.map((row) => ({ ...row.raw, id: row.profile.id })),
          },
        };
      },
      {
        committed: this.changed,
        operation: { id: command.operationId, fingerprint },
      }
    );
  }
  async touch(id: string): Promise<null> {
    if (!isEntityId(id)) this.file.fail("INVALID", "请选择有效的 Cookie 身份");
    return this.file.transact(
      (document) => {
        const { rows } = this.views(document),
          row = rows.find((row) => row.profile.id === id);
        if (!row) return { result: null };
        row.raw = { ...row.raw, lastUsedAt: new Date().toISOString() };
        return {
          result: null,
          next: {
            ...document,
            profiles: rows.map((row) => ({ ...row.raw, id: row.profile.id })),
          },
        };
      },
      { committed: this.changed }
    );
  }
  shutdown(): Promise<void> {
    return (this.closing ??= (async () => {
      await this.file.shutdown();
      await this.crypto.shutdown();
    })());
  }
}
