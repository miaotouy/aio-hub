// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import {
  nativeRecordKind,
  projectRecordFields,
  readRecordArguments,
} from "../nativeRecordDisplay";

describe("native record arguments", () => {
  it("requires the registered tool and method pair", () => {
    expect(nativeRecordKind("vcp:DailyNote", "create")).toBe("diary");
    expect(nativeRecordKind("vcp:DailyNote", "update")).toBe("diary");
    expect(nativeRecordKind("recall-basic", "upsertEntry")).toBe("recall");
    expect(nativeRecordKind("recall-basic", "updateEntryContent")).toBe(
      "recall"
    );
    for (const [tool, method] of [
      [undefined, "create"],
      ["DailyNote", "create"],
      ["vcp:DailyNoteLike", "update"],
      ["vcp:DailyNote", "Create"],
      ["recall-basic", "create"],
    ])
      expect(nativeRecordKind(tool, method)).toBeUndefined();
  });

  it("releases whole escapes and Unicode scalars at every split of a JSON string", () => {
    const encoded = String.raw`a\"\\\/\r\n\t\u7b14\ud83e\udeb6🪶`;
    const final = JSON.parse('"' + encoded + '"') as string;
    let previous = "";
    for (let i = 0; i <= encoded.length; i++) {
      const part = readRecordArguments(
        '{"unknown":{"Content":"nested"},"Content":"' + encoded.slice(0, i)
      );
      const text = part.fields.Content as string;
      expect(part.partialField).toBe("Content");
      expect(text.startsWith(previous) && final.startsWith(text)).toBe(true);
      expect(text).not.toMatch(/[\uD800-\uDBFF]$/);
      previous = text;
    }
    expect(previous).toBe(final);
    expect(
      readRecordArguments('{"Content":"readable\\u0x').fields.Content
    ).toBe("readable");
    expect(
      readRecordArguments('{"Content":"readable", "bad": [oops').fields.Content
    ).toBe("readable");
    expect(
      readRecordArguments('{"other":[{"Content":"nested"}], "Content":').fields
        .Content
    ).toBeUndefined();
  });

  it.each([8191, 8192, 8193, 17000])(
    "retains all %i body code units across partial and final snapshots",
    (length) => {
      const start = '首🪶"\\\n';
      const end = "中🪶" + "文".repeat(Math.floor(length / 2)) + "尾";
      const body =
        start + "字".repeat(length - start.length - end.length) + end;
      const raw = JSON.stringify({ Content: body, fileName: "次序" });
      for (const prefix of [
        raw.slice(0, raw.indexOf('","fileName')),
        raw.slice(0, -1),
        raw,
      ])
        expect(readRecordArguments(prefix).fields.Content).toBe(body);
    }
  );

  it("projects typed Google snapshots without interpreting field-like lines in their display text", () => {
    const raw = "$.content: 首行\n$.replaceWith: 正文的一部分";
    expect(readRecordArguments(raw, true).fields).toEqual({});
    expect(readRecordArguments('{"Content":"一次返回"}', true)).toMatchObject({
      complete: true,
      fields: { Content: "一次返回" },
    });
    const fields = {
      content: "首行\n$.replaceWith: 正文的一部分\ud83e",
      tags: ["甲", "乙"],
      priority: 0,
      enabled: false,
    };
    const preview = readRecordArguments(raw, true, fields, "content");
    expect(preview.fields.content).toBe(fields.content.slice(0, -1));
    expect(readRecordArguments(raw, true, { content: "完整" })).toMatchObject({
      fields: { content: "完整" },
      complete: true,
      partialField: undefined,
    });
    const display = projectRecordFields("recall", "upsertEntry", preview);
    expect(display.body.map((field) => field.text)).toEqual([
      fields.content.slice(0, -1),
    ]);
    expect(display.meta.map((field) => field.text)).toEqual([
      "甲、乙",
      "0",
      "否",
    ]);
  });

  it("keeps partial tags readable while later array elements arrive", () => {
    const raw = '{"key":"entry","replaceTags":["first","sec';
    expect(readRecordArguments(raw)).toMatchObject({
      fields: { key: "entry", replaceTags: ["first", "sec"] },
      partialField: "replaceTags",
    });
    expect(readRecordArguments(raw + 'ond",').fields.replaceTags).toEqual([
      "first",
      "second",
    ]);
  });

  it("keeps the exact diary update target when extracting a dated title", () => {
    const fileName = "2026-12-22-20_35_18-河岸-初雪.txt";
    const update = (fields: Record<string, string>) =>
      projectRecordFields("diary", "update", { fields, complete: true });
    const dated = update({ fileName });
    expect(dated.fileName).toBe(fileName);
    expect(dated.title?.text).toContain("河岸-初雪");
    expect(dated.date?.text).toBe("2026-12-22");
    expect(update({ fileName, Date: "2026-12-21" }).date?.text).toBe(
      "2026-12-21"
    );
    const custom = "2026-12-22-初雪.txt";
    expect(update({ fileName: custom }).title?.text).toContain(custom);
  });

  it("keeps empty replacements distinct from missing or still-open values", () => {
    const raw = '{"target":"old","replace":"';
    const open = readRecordArguments(raw);
    expect(open.partialField).toBe("replace");
    expect(readRecordArguments(raw + '"').partialField).toBeUndefined();
    const update = (args: object) =>
      projectRecordFields(
        "recall",
        "updateEntryContent",
        readRecordArguments(JSON.stringify(args))
      );
    expect(update({ replaceWith: "" }).body).toEqual([
      { key: "replaceWith", label: "替换为", text: "", empty: "删除这段内容" },
    ]);
    expect(
      update({ replaceContent: "整篇" }).body.map((field) => field.key)
    ).toEqual(["replaceContent"]);
    const change = update({
      replaceKey: "新名",
      replaceTags: [],
      replacePriority: 0,
      dryRun: true,
    });
    expect(change.body).toEqual([]);
    expect(change.meta.map((field) => field.text)).toEqual(["新名", "无", "0"]);
  });
});
