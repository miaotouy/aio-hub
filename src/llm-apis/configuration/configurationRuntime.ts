// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { isDeepStrictEqual } from "node:util";
import {
  decodeObfuscatedPayload,
  encodeObfuscatedPayload,
} from "../../utils/llm-secret/codec";
import {
  createLlmSecretRevision,
  createLlmSecretVaultRuntime,
} from "../../utils/llm-secret/vault";
import {
  extractLlmSecrets,
  mergeLlmSecrets,
  stripLlmSecrets,
} from "../../utils/llm-secret/profiles";
import { normalizeLlmProfile, type LlmProfilesSnapshot } from "./profiles";
import type { LlmProfile } from "../../types/llm-profiles";
import type { LlmConfigurationStorage } from "./configurationStorage";

interface ProfilesConfig {
  profiles: LlmProfile[];
  secretRevision?: string;
  version?: string;
}

const invalidConfiguration = (message: string) =>
  Object.assign(new Error(message), { code: "LLM_CONFIG_INVALID" });

function profilesFrom(value: unknown): LlmProfile[] {
  if (!Array.isArray(value))
    throw invalidConfiguration("渠道配置格式无效，请检查配置文件");
  const ids = new Set<string>();
  return value.map((item: unknown) => {
    if (!item || typeof item !== "object" || Array.isArray(item))
      throw invalidConfiguration("渠道配置格式无效");
    const profile = item as Record<string, unknown>;
    if (typeof profile.id !== "string" || !profile.id || ids.has(profile.id))
      throw invalidConfiguration("渠道标识缺失或重复，请检查配置文件");
    ids.add(profile.id);
    return normalizeLlmProfile(profile);
  });
}

/** Application-owned profile/vault transactions. Renderer and future Agent hosts share this owner. */
export class LlmConfiguration {
  private pending = new Set<Promise<unknown>>();
  private stopping?: Promise<void>;
  private archiveCheck?: () => Promise<void>;
  constructor(private storage: LlmConfigurationStorage) {}
  get hasPendingOperations() {
    return this.pending.size > 0;
  }
  shutdown(): Promise<void> {
    return (this.stopping ??= Promise.allSettled([...this.pending]).then(
      () => {}
    ));
  }
  private transaction<T>(
    operation: (check: () => Promise<void>) => Promise<T>
  ): Promise<T> {
    if (this.stopping)
      return Promise.reject(new Error("应用正在退出，请稍后重试"));
    const task = this.storage.transaction(operation);
    this.pending.add(task);
    const settled = () => {
      this.pending.delete(task);
    };
    void task.then(settled, settled);
    return task;
  }
  archiveScope<T>(action: () => Promise<T>): Promise<T> {
    return this.transaction(async (check) => {
      this.archiveCheck = check;
      try {
        return await action();
      } finally {
        this.archiveCheck = undefined;
      }
    });
  }
  async validateArchive(paths?: readonly string[]): Promise<void> {
    if (
      paths &&
      !paths.some((path) =>
        /^llm-service\/(?:profiles\.json|secrets\.dat(?:\.bak)?)$/i.test(path)
      )
    )
      return;
    if (!this.archiveCheck) throw new Error("渠道配置归档作用域尚未持有");
    const current = await this.read(this.archiveCheck);
    if (
      current.config.secretRevision &&
      current.loaded.revision !== current.config.secretRevision
    )
      throw new Error("渠道配置与凭据版本不匹配，请检查配置包后重试");
  }
  private vault(check: () => Promise<void>, expectedRevision?: string) {
    const decode = (content: string): unknown => {
      const value = decodeObfuscatedPayload(content);
      if (value === null)
        throw new Error("渠道凭据文件无法解码，请恢复可用备份后重试");
      return value;
    };
    return createLlmSecretVaultRuntime({
      load: async () => {
        let primaryError: unknown;
        try {
          const primary = await this.storage.readOptional("secrets.dat");
          if (primary !== undefined) return decode(primary);
        } catch (error) {
          primaryError = error;
        }
        const backup = await this.storage.readOptional("secrets.dat.bak");
        if (backup !== undefined) return decode(backup);
        if (primaryError) throw primaryError;
        if (expectedRevision)
          throw new Error("渠道凭据文件与备份缺失，请恢复后重试");
        return {};
      },
      save: async (value) => {
        await check();
        const primary = await this.storage.readOptional("secrets.dat");
        if (primary !== undefined && decodeObfuscatedPayload(primary) !== null)
          await this.storage.writeAtomic("secrets.dat.bak", primary);
        await check();
        await this.storage.writeAtomic(
          "secrets.dat",
          encodeObfuscatedPayload(value)
        );
      },
    });
  }
  private async read(check: () => Promise<void>) {
    const content = await this.storage.readOptional("profiles.json");
    // Parse failures are actionable: never convert unreadable configuration into empty credentials.
    let config: ProfilesConfig = { profiles: [] };
    if (content !== undefined) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(content);
      } catch {
        throw new Error("渠道配置文件无法解析，请修复 profiles.json 后重试");
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
        throw new Error("渠道配置文件格式无效");
      config = parsed as ProfilesConfig;
      if (
        config.secretRevision !== undefined &&
        (typeof config.secretRevision !== "string" || !config.secretRevision)
      )
        throw new Error("渠道凭据版本无效，请检查配置文件");
    }
    const normalized = profilesFrom(config.profiles);
    const vault = this.vault(check, config.secretRevision);
    const loaded = await vault.load(config.secretRevision ?? null);
    if (content === undefined && Object.keys(loaded.secrets).length > 0)
      throw new Error("渠道结构文件缺失，请恢复 profiles.json 后重试");
    const reconciled = mergeLlmSecrets(normalized, loaded.secrets);
    return {
      config,
      vault,
      loaded,
      profiles: reconciled.profiles,
      rewrite:
        !config.secretRevision ||
        loaded.needsRewrite ||
        reconciled.changed ||
        JSON.stringify(stripLlmSecrets(normalized)) !==
          JSON.stringify(stripLlmSecrets(config.profiles)),
    };
  }
  private async commit(
    profiles: LlmProfile[],
    current: Awaited<ReturnType<LlmConfiguration["read"]>>,
    check: () => Promise<void>
  ): Promise<LlmProfilesSnapshot> {
    const revision = createLlmSecretRevision();
    await check();
    await current.vault.stage({
      revision,
      secrets: extractLlmSecrets(profiles),
      previousRevision: current.loaded.revision,
      previousSecrets: current.loaded.secrets,
    });
    await check();
    await this.storage.writeAtomic(
      "profiles.json",
      JSON.stringify(
        {
          ...current.config,
          profiles: stripLlmSecrets(profiles),
          secretRevision: revision,
          version: "1.0.0",
        },
        null,
        2
      )
    );
    return { profiles, revision };
  }
  load(): Promise<LlmProfilesSnapshot> {
    return this.transaction(async (check) => {
      const current = await this.read(check);
      return current.rewrite
        ? this.commit(current.profiles, current, check)
        : {
            profiles: current.profiles,
            revision: current.config.secretRevision!,
          };
    });
  }
  save(
    value: unknown,
    expectedRevision: unknown
  ): Promise<LlmProfilesSnapshot> {
    // Clone and validate synchronously, before waiting behind any other writer.
    let profiles: LlmProfile[];
    try {
      profiles = profilesFrom(structuredClone(value));
    } catch (error) {
      return Promise.reject(error);
    }
    return this.transaction(async (check) => {
      const current = await this.read(check);
      // Hydration/default normalization can produce an identical save in another view.
      // A no-op keeps the current revision; a stale content change still conflicts.
      if (!current.rewrite && isDeepStrictEqual(profiles, current.profiles))
        return {
          profiles: current.profiles,
          revision: current.config.secretRevision!,
        };
      if (
        typeof expectedRevision !== "string" ||
        expectedRevision !== current.config.secretRevision
      )
        throw Object.assign(new Error("渠道配置已更新，请刷新窗口后重新保存"), {
          code: "LLM_CONFIG_CONFLICT",
        });
      return this.commit(profiles, current, check);
    });
  }
}
