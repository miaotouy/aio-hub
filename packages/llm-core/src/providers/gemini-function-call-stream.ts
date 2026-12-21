import type { JsonValue } from "../types/json";

type JsonObject = Record<string, JsonValue>;
type PathSegment = string | number;

export class GeminiFunctionCallStream {
  private pending?: {
    part: JsonObject;
    id?: string;
    name?: string;
    args: JsonObject;
  };

  get hasPending(): boolean {
    return this.pending !== undefined;
  }

  consume(
    part: JsonObject,
    call: JsonObject,
    preview?: (fields: JsonObject, activeField?: string) => void
  ): JsonObject | undefined {
    if (
      !this.pending &&
      !("willContinue" in call) &&
      !("partialArgs" in call)
    ) {
      const args = asObject(call.args);
      if (args) preview?.(args);
      return part;
    }

    const pending = (this.pending ??= {
      part: {},
      args: Object.create(null) as JsonObject,
    });
    const id = typeof call.id === "string" ? call.id : undefined;
    const name = typeof call.name === "string" ? call.name : undefined;
    if (
      (id && pending.id && pending.id !== id) ||
      (name && pending.name && pending.name !== name)
    ) {
      throw new Error("Gemini changed the identity of a partial function call");
    }
    if (id) pending.id = id;
    if (name) pending.name = name;
    pending.part = { ...pending.part, ...part };

    let activeField: string | undefined;
    if (Array.isArray(call.partialArgs)) {
      for (const value of call.partialArgs) {
        const arg = asObject(value);
        if (!arg) throw new Error("Invalid Gemini partial function argument");
        const fragment = readValue(arg);
        if (fragment !== undefined) {
          const path = parsePath(arg.jsonPath);
          setArgument(pending.args, path, fragment);
          activeField = String(path[0]);
        }
      }
    }
    if (call.willContinue === true) {
      preview?.(pending.args, activeField);
      return undefined;
    }
    if (!pending.name) throw new Error("Gemini function call has no name");

    const args = asObject(call.args);
    const finalArgs = args && Object.keys(args).length ? args : pending.args;
    preview?.(finalArgs, activeField);
    this.pending = undefined;
    return {
      ...pending.part,
      functionCall: {
        ...(pending.id ? { id: pending.id } : {}),
        name: pending.name,
        args: finalArgs,
      },
    };
  }
}

function readValue(arg: JsonObject): JsonValue | undefined {
  if (typeof arg.stringValue === "string") return arg.stringValue;
  if (typeof arg.numberValue === "number") return arg.numberValue;
  if (typeof arg.boolValue === "boolean") return arg.boolValue;
  if ("nullValue" in arg) return null;
}

function parsePath(value: JsonValue | undefined): PathSegment[] {
  const path = typeof value === "string" ? value.trim() : "";
  const selector =
    /\.([^\s.[\]*?]+)|\[(\d+|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')\]/gy;
  const segments: PathSegment[] = [];
  let offset = 1;
  if (path.startsWith("$")) {
    while (offset < path.length) {
      selector.lastIndex = offset;
      const match = selector.exec(path);
      if (!match) break;
      offset = selector.lastIndex;
      const [, member, bracket] = match;
      if (member !== undefined) {
        segments.push(member);
      } else if (bracket.startsWith("'")) {
        const quoted = bracket
          .slice(1, -1)
          .replace(/\\'|\\"|"/g, (text) => (text === "\\'" ? "'" : '\\"'));
        segments.push(JSON.parse('"' + quoted + '"'));
      } else if (bracket.startsWith('"')) {
        segments.push(JSON.parse(bracket));
      } else {
        const index = Number(bracket);
        if (index > 10000)
          throw new Error("Gemini argument array is too large");
        segments.push(index);
      }
    }
  }
  if (offset !== path.length || typeof segments[0] !== "string")
    throw new Error("Unsupported Gemini partial function argument path");
  return segments;
}

function setArgument(
  node: JsonObject | JsonValue[],
  [key, ...rest]: PathSegment[],
  value: JsonValue
): void {
  const keyIsIndex = typeof key === "number";
  if (Array.isArray(node) !== keyIsIndex)
    throw new Error("Conflicting Gemini function argument paths");
  const record = node as JsonObject;
  const previous = record[key];
  if (rest.length === 0) {
    record[key] =
      typeof previous === "string" && typeof value === "string"
        ? previous + value
        : value;
    return;
  }
  const next =
    previous ??
    (typeof rest[0] === "number" ? [] : (Object.create(null) as JsonObject));
  if (!Array.isArray(next) && !asObject(next))
    throw new Error("Conflicting Gemini function argument paths");
  setArgument(next as JsonObject | JsonValue[], rest, value);
  record[key] = next;
}

function asObject(value: JsonValue | undefined): JsonObject | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value
    : undefined;
}
