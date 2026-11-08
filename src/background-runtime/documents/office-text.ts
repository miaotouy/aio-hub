// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createDocxParser } from "../../utils/docx-core";
import { parsePptx, parseXlsx } from "../../utils/zipDocumentParser";

/** Keep file reads and converted legacy documents on the same text contract. */
export async function extractOfficeText(
  data: Uint8Array,
  extension: string
): Promise<string> {
  const array = new ArrayBuffer(data.byteLength);
  new Uint8Array(array).set(data);
  if (extension === "docx")
    return (
      await createDocxParser({
        input: (buffer) => ({ buffer: Buffer.from(buffer) }),
        sanitizeHtml: () => "",
      })(array)
    ).text;
  if (extension === "pptx") return (await parsePptx(array)).text;
  if (extension === "xlsx") return (await parseXlsx(array)).text;
  throw new Error("文档格式需为 DOCX、PPTX 或 XLSX");
}
