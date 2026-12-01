// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { parse } from "dotenv";
import { skillPath, readSkillText } from "./skill-files";
import {
  parseEnvExample,
  serializeEnvFile,
  type EnvVarDefinition,
} from "../../shared/skills/env-example";
import type { SkillEnvironmentSnapshot } from "../../shared/runtime/skill-environment";
import type { SkillManifest } from "../../shared/skills/types";
import { ToolRuntimeError } from "../../backend/tools/types";
async function optional(
  manifest: Pick<SkillManifest, "basePath">,
  relative: string
): Promise<string | null> {
  try {
    return await readSkillText(await skillPath(manifest.basePath, relative));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}
export async function readSkillEnvironment(
  manifest: Pick<SkillManifest, "basePath">
): Promise<SkillEnvironmentSnapshot> {
  const [env, example] = await Promise.all([
    optional(manifest, ".env"),
    optional(manifest, ".env.example"),
  ]);
  const defaults = example === null ? {} : parse(example);
  const definitions =
    example === null
      ? []
      : parseEnvExample(example).map((def) => ({
          ...def,
          defaultValue: defaults[def.key] ?? "",
        }));
  return {
    variables: env === null ? {} : parse(env),
    exists: env !== null,
    example: { exists: example !== null, definitions },
    revision: createHash("sha256")
      .update(JSON.stringify([manifest.basePath, env, example]))
      .digest("hex"),
  };
}
export function serializeSkillEnvironment(
  value: unknown,
  definitions: EnvVarDefinition[]
): string {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length > 10000
  )
    throw new ToolRuntimeError("SKILL_ENV_INVALID", "环境变量需要键值对象");
  const values = Object.fromEntries([
    ...definitions.map((def) => [def.key, def.defaultValue]),
    ...Object.entries(value),
  ]);
  const encoded: Record<string, string> = Object.create(null);
  for (const [key, data] of Object.entries(values)) {
    if (
      !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) ||
      typeof data !== "string" ||
      data.includes("\0")
    )
      throw new ToolRuntimeError(
        "SKILL_ENV_INVALID",
        "请检查环境变量名称和值的格式"
      );
    const candidates = [
      data,
      "'" + data + "'",
      '"' + data + '"',
      "`" + data + "`",
    ];
    const chosen = candidates.find((candidate) => {
      const read = parse(key + "=" + candidate + "\n");
      return Object.keys(read).length === 1 && read[key] === data;
    });
    if (chosen === undefined)
      throw new ToolRuntimeError(
        "SKILL_ENV_INVALID",
        "环境变量包含无法保存到 .env 的引号组合，请调整后重试"
      );
    encoded[key] = chosen;
  }
  const content = serializeEnvFile(encoded, definitions);
  const verified = parse(content);
  if (
    Object.keys(verified).length !== Object.keys(values).length ||
    Object.entries(values).some(([key, data]) => verified[key] !== data)
  )
    throw new ToolRuntimeError(
      "SKILL_ENV_INVALID",
      "环境变量格式无法完整保存，请检查后重试"
    );
  return content;
}
