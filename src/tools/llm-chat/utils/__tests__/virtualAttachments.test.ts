import { describe, expect, it } from "vitest";
import {
  cloneVirtualAttachments,
  normalizeVirtualAttachments,
  textCharacterCount,
} from "../../../../shared/chat/virtual-attachments";

const attachment = {
  id: "text",
  kind: "text" as const,
  title: "代码\n[材料]",
  text: "  {{literal}}\r\n```js\n😀\n```\n  ",
};

describe("message-owned text materials", () => {
  it("preserves imported source text and creates independent copies with new identities", () => {
    const imported = normalizeVirtualAttachments([attachment]);
    const copied = cloneVirtualAttachments(imported, true);
    expect(imported[0].text).toBe(attachment.text);
    expect(copied[0].id).not.toBe(attachment.id);
    copied[0].text = "changed";
    expect(imported[0].text).toBe(attachment.text);
    expect(textCharacterCount("中😀a")).toBe(3);
    expect(() =>
      normalizeVirtualAttachments([{ ...attachment, text: 123 }])
    ).toThrow();
  });
});
