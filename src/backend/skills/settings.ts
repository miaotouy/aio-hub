// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { JsonSettingsRepository, documentHash } from "../storage/json-document";
import { readSkillConfig, validateSkillConfig } from "./config";
export class SkillSettingsRepository extends JsonSettingsRepository<
  ReturnType<typeof readSkillConfig>
> {
  constructor(
    root: string,
    private changed?: () => void
  ) {
    super({
      root,
      file: "skill-manager/config.json",
      code: "SKILL_SETTINGS",
      label: "技能配置",
      limit: 1024 ** 2,
      normalize: (value, full) =>
        full ? validateSkillConfig(value) : readSkillConfig(value),
      changed,
    });
  }
  /** Skill publication includes the prepared configuration in its file rollback set. */
  async transact<T>(
    mutate: (
      config: ReturnType<typeof readSkillConfig>
    ) => void | Promise<void>,
    commit: (config?: { relative: string; content: string }) => Promise<T>
  ): Promise<T> {
    let result!: T;
    await this.file.transact(
      async (value) => {
        const before = readSkillConfig(value);
        const config = structuredClone(before);
        await mutate(config);
        const normalized = validateSkillConfig(config);
        return {
          result: null,
          ...(documentHash(normalized) === documentHash(before)
            ? {}
            : {
                next: {
                  ...value,
                  ...normalized,
                  version: value.version ?? "1.0.0",
                },
              }),
        };
      },
      {
        publish: async (prepared) => {
          result = await commit(prepared);
        },
        committed: this.changed,
      }
    );
    return result;
  }
}
