// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { stableJson } from "../../shared/runtime/json";
import type { JsonValue } from "../../shared/runtime/tools";
import { writeAtomic } from "../../background-runtime/host/application-files";

export interface JsonProjection {
  before: string | null;
  after: string | null;
  beforeStamp?: string;
  /** Explicit refresh retains the imported layout without making a new backup. */
  sourceJsonHash?: string;
}
export const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
export const encodeProjection = (document: object) =>
  JSON.stringify(document, null, 2);
export function parseProjection(raw: string) {
  try {
    return JSON.parse(raw.replace(/^\uFEFF/, ""));
  } catch {
    throw new Error("配置文件无法解析，请检查 JSON 格式并保存文件后重试。");
  }
}

export function importedProjection(raw: string): JsonProjection {
  const digest = hash(raw);
  return {
    before: digest,
    after: digest,
    sourceJsonHash: hash(stableJson(parseProjection(raw))),
  };
}

// An atomic replacement changes file identity. Restoring the old bytes later is
// a new edit, not an interrupted publish of the accepted document.
async function fileStamp(target: string) {
  const stat = await fs.stat(target, { bigint: true });
  return `${stat.ino}:${stat.mtimeNs}`;
}

export async function pendingProjection(
  target: string,
  before: string | null,
  document: object
): Promise<JsonProjection> {
  const after = hash(encodeProjection(document));
  if (!before || before === after) return { before, after };
  return { before, after, beforeStamp: await fileStamp(target) };
}

type ReadMigrationSource = (digest: string) => Promise<string | null>;
interface ProjectedRecord {
  document: object | null;
  projection: JsonProjection;
}

export async function inspectJsonProjection(
  target: string,
  raw: string | null,
  { document, projection }: ProjectedRecord,
  readMigrationSource: ReadMigrationSource
): Promise<{
  state: "current" | "pending" | "conflict";
  observed: string | null;
}> {
  if (raw === null) return { state: "pending", observed: null };
  const observed = hash(raw);
  if (observed === projection.after) return { state: "current", observed };
  if (
    observed === projection.before &&
    (!projection.beforeStamp ||
      projection.beforeStamp === (await fileStamp(target)))
  )
    return { state: "pending", observed };

  // Migration and explicit refresh retain the original file. A rebuild uses
  // the accepted document instead, including defaults added on import.
  let parsed: JsonValue;
  try {
    parsed = parseProjection(raw);
  } catch {
    return { state: "conflict", observed };
  }
  if (isDeepStrictEqual(parsed, document))
    return { state: "current", observed };

  // An imported source can omit defaults. Compare against the actual source,
  // never a freshly normalized file that could mask a field removal.
  const { before, after, sourceJsonHash } = projection;
  if (after && after === before) {
    if (sourceJsonHash) {
      if (hash(stableJson(parsed)) === sourceJsonHash)
        return { state: "current", observed };
    } else if (/^[a-f0-9]{64}$/.test(after)) {
      const source = await readMigrationSource(after);
      if (
        source !== null &&
        hash(source) === after &&
        isDeepStrictEqual(parseProjection(source), parsed)
      )
        return { state: "current", observed };
    }
  }
  return { state: "conflict", observed };
}

/** Reuse the checked digest so a later edit cannot become the next write's base. */
export async function materializeJsonProjection(
  target: string,
  raw: string | null,
  record: ProjectedRecord,
  readMigrationSource: ReadMigrationSource,
  conflict: () => never
) {
  if (!record.document) return null;
  const { state, observed } = await inspectJsonProjection(
    target,
    raw,
    record,
    readMigrationSource
  );
  if (state === "current") return observed;
  if (state === "conflict") return conflict();
  const content = encodeProjection(record.document);
  await writeAtomic(target, content);
  return hash(content);
}
