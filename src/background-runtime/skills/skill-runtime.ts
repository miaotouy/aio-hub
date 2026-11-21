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

import fs from "node:fs/promises";
import {
  executionEnvironment,
  type ProcessExecutionService,
} from "../host/process-execution";
import type { ToolArguments } from "../../shared/runtime/tools";
import type { CapturedProcess } from "../host/process-runner";
import { skillPath } from "./skill-files";
import type {
  SkillManifest,
  SkillScriptResult,
} from "../../shared/skills/types";

/** Argument tokenization only; shell operators remain literal arguments. */
export function splitSkillArguments(value: string): string[] {
  if (value.includes("\0")) throw new Error("脚本参数包含无效字符");
  // A JSON document is a single literal argv value. Other input keeps the CLI splitting rules.
  if (/^\s*(?:\{|\[)/.test(value)) {
    try {
      JSON.parse(value);
      return [value];
    } catch {
      // Braces and brackets can also be ordinary CLI arguments.
    }
  }
  const result: string[] = [];
  let current = "",
    quote = "",
    started = false;
  for (let index = 0; index < value.length; index++) {
    const c = value[index];
    if (c === "\\" && value[index + 1] === '"' && quote !== "'") {
      current += value[++index];
      started = true;
    } else if (quote) {
      if (c === quote) quote = "";
      else current += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      started = true;
    } else if (/\s/.test(c)) {
      if (started) {
        result.push(current);
        current = "";
        started = false;
      }
    } else {
      current += c;
      started = true;
    }
  }
  if (quote) throw new Error("脚本参数的引号未闭合");
  if (started) result.push(current);
  return result;
}
export async function executeSkillScript(
  manifest: SkillManifest,
  args: Record<string, unknown>,
  run: CapturedProcess,
  signal: AbortSignal,
  execution: ProcessExecutionService,
  settings: Readonly<ToolArguments>,
  variables: Record<string, string>
): Promise<SkillScriptResult> {
  if (typeof args.scriptName !== "string" || !args.scriptName)
    throw new Error("请选择技能脚本");
  const base = await skillPath(manifest.basePath, "scripts");
  const script = await skillPath(base, args.scriptName.replace(/\\/g, "/"));
  if (!(await fs.stat(script)).isFile()) throw new Error("技能脚本不存在");
  const env = executionEnvironment(settings);
  const invocation = await execution.script(script, settings, env);
  // Skill variables apply to this process only, after resolving the executable.
  for (const [key, value] of Object.entries(variables)) {
    if (
      !key ||
      /[=\0]/.test(key) ||
      typeof value !== "string" ||
      value.includes("\0")
    )
      throw new Error("脚本环境变量格式无效");
    const existing =
      process.platform === "win32"
        ? Object.keys(env).find(
            (name) => name.toLowerCase() === key.toLowerCase()
          )
        : key;
    if (existing !== undefined) delete env[existing];
    Object.defineProperty(env, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  const seconds = args.timeoutSecs == null ? 60 : Number(args.timeoutSecs);
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 1800)
    throw new Error("脚本超时需为 1–1800 秒");
  if (args.args != null && typeof args.args !== "string")
    throw new Error("脚本参数需为文本");
  const started = Date.now();
  const result = await execution.run(
    invocation.executable,
    [...invocation.args, ...splitSkillArguments((args.args as string) ?? "")],
    {
      cwd: manifest.basePath,
      env,
      timeoutMs: seconds * 1000,
      maxOutputBytes: 4 * 1024 ** 2,
      signal,
    },
    run
  );
  return {
    success: result.exitCode === 0,
    stdout: result.stdout,
    stderr: result.stderr,
    exitCode: result.exitCode,
    durationMs: Date.now() - started,
  };
}
