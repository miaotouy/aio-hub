// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { LegacyDocumentText } from "../../background-runtime/documents/legacy-text";
import { DocumentConverter } from "../../background-runtime/documents/document-converter";
import {
  ConversionWorkspaceRetention,
  CONVERSION_WORKSPACE_GRACE_MS,
} from "../../background-runtime/documents/conversion-workspaces";
import { AssetStore } from "../../background-runtime/assets/asset-store";
import type { DocumentProcess } from "../../background-runtime/documents/document-process";

let root: string;
const readers: LegacyDocumentText[] = [];
const signal = () => new AbortController().signal;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-legacy-document-"));
});
afterEach(async () => {
  await Promise.all(readers.splice(0).map((reader) => reader.shutdown()));
  await fs.rm(root, { recursive: true, force: true });
});
async function configure(settings: Record<string, unknown> = {}) {
  await fs.mkdir(path.join(root, "asset-manager"), { recursive: true });
  await fs.writeFile(
    path.join(root, "asset-manager/config.json"),
    JSON.stringify({
      documentConversion: {
        autoConvertLegacyDoc: true,
        preferredProvider: "libreOffice",
        libreOfficePath: "saved-converter",
        ...settings,
      },
    })
  );
}
async function converted(target: string, extension: string) {
  const zip = new JSZip();
  const prefix =
    extension === "docx" ? "word" : extension === "pptx" ? "ppt" : "xl";
  const main =
    prefix === "word"
      ? "word/document.xml"
      : prefix === "ppt"
        ? "ppt/presentation.xml"
        : "xl/workbook.xml";
  const mime =
    prefix === "word"
      ? "wordprocessingml.document"
      : prefix === "ppt"
        ? "presentationml.presentation"
        : "spreadsheetml.sheet";
  zip.file(
    "[Content_Types].xml",
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/${main}" ContentType="application/vnd.openxmlformats-officedocument.${mime}.main+xml"/></Types>`
  );
  zip.file(
    "_rels/.rels",
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="${main}"/></Relationships>`
  );
  zip.file(
    main,
    prefix === "word"
      ? '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Converted document</w:t></w:r></w:p></w:body></w:document>'
      : "<root/>"
  );
  if (prefix === "ppt")
    zip.file(
      "ppt/slides/slide1.xml",
      "<p:sld><a:t>Converted presentation</a:t></p:sld>"
    );
  if (prefix === "xl") {
    zip.file(
      "xl/sharedStrings.xml",
      "<sst><si><t>Converted spreadsheet</t></si></sst>"
    );
    zip.file(
      "xl/worksheets/sheet1.xml",
      '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c></row></sheetData></worksheet>'
    );
  }
  await fs.writeFile(target, await zip.generateAsync({ type: "nodebuffer" }));
}
const conversion: DocumentProcess = async (executable, args) => {
  expect(executable).toBe("saved-converter");
  if (args[0] === "--version")
    return { stdout: "LibreOffice fixture", stderr: "" };
  expect(await fs.readFile(args[args.length - 1], "utf8")).toBe(
    "authorized snapshot"
  );
  const extension = args[args.indexOf("--convert-to") + 1];
  await converted(
    path.join(args[args.indexOf("--outdir") + 1], "input." + extension),
    extension
  );
  return { stdout: "converted", stderr: "" };
};
function reader(run: DocumentProcess = conversion) {
  const owner = new LegacyDocumentText(root, run);
  readers.push(owner);
  return owner;
}
async function workspaces() {
  return fs.readdir(path.join(root, "work/conversions")).catch(() => []);
}

it("converts authorized DOC/PPT/XLS snapshots through saved settings, extracts modern text and removes its workspace", async () => {
  await configure();
  const owner = reader();
  for (const [extension, text] of [
    ["doc", "Converted document"],
    ["ppt", "Converted presentation"],
    ["xls", "Converted spreadsheet"],
  ]) {
    expect(
      await owner.read(
        "原文件." + extension,
        Buffer.from("authorized snapshot"),
        1024 ** 2,
        signal()
      )
    ).toContain(text);
    expect(await workspaces()).toEqual([]);
  }
});
it("honors disabled conversion without launching a process and cleans its staged bytes", async () => {
  await configure({ autoConvertLegacyDoc: false });
  const run = vi.fn(conversion);
  await expect(
    reader(run).read(
      "disabled.doc",
      Buffer.from("authorized snapshot"),
      1024 ** 2,
      signal()
    )
  ).rejects.toThrow("文档转换设置");
  expect(run).not.toHaveBeenCalled();
  expect(await workspaces()).toEqual([]);
});
it("rejects oversized conversion output before parsing and cleans all private artifacts", async () => {
  await configure();
  const run: DocumentProcess = async (executable, args, options) => {
    if (args[0] === "--version") return conversion(executable, args, options);
    await fs.writeFile(
      path.join(args[args.indexOf("--outdir") + 1], "input.docx"),
      Buffer.alloc(2048)
    );
    return { stdout: "", stderr: "" };
  };
  await expect(
    reader(run).read(
      "large.doc",
      Buffer.from("authorized snapshot"),
      1024,
      signal()
    )
  ).rejects.toThrow("大小限制");
  expect(await workspaces()).toEqual([]);
});
it("cancels running conversion, skips queued work and drains cleanup before shutdown resolves", async () => {
  await configure();
  let started!: () => void;
  const running = new Promise<void>((resolve) => {
    started = resolve;
  });
  const run = vi.fn<DocumentProcess>(async (executable, args, options) => {
    if (args[0] === "--version") return conversion(executable, args, options);
    started();
    await new Promise<void>((_, reject) =>
      options.signal!.addEventListener(
        "abort",
        () => reject(options.signal!.reason),
        { once: true }
      )
    );
    return { stdout: "", stderr: "" };
  });
  const owner = reader(run);
  const first = owner.read(
    "running.doc",
    Buffer.from("authorized snapshot"),
    1024 ** 2,
    signal()
  );
  const settledFirst = expect(first).rejects.toThrow();
  await running;
  const next = owner.read(
    "queued.doc",
    Buffer.from("authorized snapshot"),
    1024 ** 2,
    signal()
  );
  const settledNext = expect(next).rejects.toThrow();
  await owner.shutdown();
  await Promise.all([settledFirst, settledNext]);
  expect(run).toHaveBeenCalledTimes(2);
  expect(await workspaces()).toEqual([]);
});
it("preserves cancellation during COM detection and still cleans only its recorded Office instance", async () => {
  await configure({ preferredProvider: "microsoftWord" });
  const controller = new AbortController();
  let cleaned = false;
  const converter = new DocumentConverter({
    root,
    platform: "win32",
    detectMime: async () => "application/msword",
    emit() {},
    run: async (_executable, _args, options) => {
      if (options.env?.AIO_DOCUMENT_PID) {
        expect(options.signal).toBeUndefined();
        expect(options.env.AIO_DOCUMENT_PID).toBe("123456");
        expect(options.env.AIO_DOCUMENT_TICKS).toBe("7890123");
        cleaned = true;
        return { stdout: "", stderr: "" };
      }
      await fs.writeFile(
        options.env!.AIO_DOCUMENT_OWNER,
        JSON.stringify({ pid: 123456, ticks: "7890123" })
      );
      controller.abort(Error("conversion cancelled"));
      throw controller.signal.reason;
    },
  });
  await expect(
    converter.prepare(
      path.join(root, "input.doc"),
      root,
      "input.doc",
      controller.signal
    )
  ).rejects.toThrow("conversion cancelled");
  expect(cleaned).toBe(true);
  expect(await workspaces()).toEqual([]);
});

it("keeps physical conversion scratch pinned through cancellation and shutdown until the converter drains", async () => {
  await configure();
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const owner = reader(async () => {
    entered();
    await gate;
    return { stdout: "LibreOffice fixture", stderr: "" };
  });
  const store = new AssetStore(root);
  await store.selectRoot();
  const retention = new ConversionWorkspaceRetention(root);
  const controller = new AbortController();
  const pending = owner.read(
    "input.doc",
    Buffer.from("authorized snapshot"),
    1024 ** 2,
    controller.signal
  );
  const outcome = pending.catch((error: unknown) => error);
  const now = Date.now() + 2 * CONVERSION_WORKSPACE_GRACE_MS;
  const sweep = async () => {
    let removed = 0;
    for (let i = 0; i < 20; i++) {
      const result = await retention.step(store, now);
      removed += result.removed;
      if (!result.pending) return removed;
    }
    throw Error("Conversion scratch fixture did not finish");
  };
  try {
    await started;
    const active = (await workspaces())[0];
    const orphan = path.join(
      root,
      "work/conversions/read-" + crypto.randomUUID()
    );
    await fs.mkdir(orphan);
    await fs.writeFile(path.join(orphan, "input.doc"), "orphan bytes");
    expect(await sweep()).toBe(1);
    expect(
      await fs.readFile(
        path.join(root, "work/conversions", active, "input.doc"),
        "utf8"
      )
    ).toBe("authorized snapshot");
    controller.abort();
    let stopped = false;
    const stop = owner.shutdown().then(() => {
      stopped = true;
    });
    expect(await sweep()).toBe(0);
    expect(stopped).toBe(false);
    release();
    expect(await outcome).toMatchObject({ name: "AbortError" });
    await stop;
    expect(await workspaces()).toEqual([]);
    const abandoned = path.join(root, "work/conversions", active);
    await fs.mkdir(abandoned);
    await fs.writeFile(path.join(abandoned, "input.doc"), "later scratch");
    expect(await sweep()).toBe(1);
    expect(await workspaces()).toEqual([]);
  } finally {
    release();
    await outcome;
    await retention.reset();
  }
});

it("releases completed nested conversion ownership so later orphan bytes at the same workspace can be reclaimed", async () => {
  await configure();
  let workspace = "";
  const owner = reader(async (executable, args, options) => {
    if (args.includes("--convert-to"))
      workspace = path.dirname(args[args.length - 1]);
    return conversion(executable, args, options);
  });
  expect(
    await owner.read(
      "input.doc",
      Buffer.from("authorized snapshot"),
      1024 ** 2,
      signal()
    )
  ).toContain("Converted document");
  expect(await workspaces()).toEqual([]);
  await fs.mkdir(workspace, { recursive: true });
  await fs.writeFile(path.join(workspace, "input.doc"), "later orphan");
  const store = new AssetStore(root);
  await store.selectRoot();
  const retention = new ConversionWorkspaceRetention(root);
  try {
    let removed = 0;
    for (let i = 0; i < 20; i++) {
      const result = await retention.step(
        store,
        Date.now() + 2 * CONVERSION_WORKSPACE_GRACE_MS
      );
      removed += result.removed;
      if (!result.pending) break;
    }
    expect(removed).toBe(1);
    expect(await workspaces()).toEqual([]);
  } finally {
    await retention.reset();
  }
});
