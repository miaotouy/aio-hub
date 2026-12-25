import { tokenize, TokenType } from "@csstools/css-tokenizer";
import { describe, expect, it, vi } from "vitest";
import { resolveCssResources } from "./cssResources";

describe("resolveCssResources", () => {
  it("replaces logical URLs in nested rules, custom properties and layered backgrounds", () => {
    const source = `@media (width > 30em) {
  .chat {
    /* url(preset://comment) */
    --art: { image: URL(  agent-asset://self/art\t) };
    & .panel {
      content: "🖼 url(preset://literal)";
      background: var(--paper, url( 'preset://paper' /* credit */ )),
        image-set(url(preset://small) 1x, url(https://example.com/large) 2x),
        url(data:image/svg+xml,%3Csvg%3E), url(../local.png);
    }
  }
}`;
    const resolve = vi.fn(
      (ref: string) => `asset://localhost/${ref.split("/").at(-1)}`
    );

    expect(resolveCssResources(source, resolve)).toBe(
      source
        .replace("agent-asset://self/art", '"asset://localhost/art"')
        .replace("'preset://paper'", "'asset://localhost/paper'")
        .replace("preset://small", '"asset://localhost/small"')
    );
    expect(resolve.mock.calls).toEqual([
      ["agent-asset://self/art"],
      ["preset://paper"],
      ["preset://small"],
    ]);
  });

  it("uses a transparent image for a missing reference and keeps the other layers", () => {
    const resolve = vi.fn(() => undefined);
    const result = resolveCssResources(
      ".chat { background: url(preset://missing) no-repeat, url('/paper.png'); }",
      resolve
    );

    const image = result.match(
      /^\.chat \{ background: url\("(data:image\/svg\+xml,[^"]+)"\) no-repeat, url\('\/paper\.png'\); \}$/
    )?.[1];
    expect(image && decodeURIComponent(image.split(",")[1])).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>'
    );
    expect(resolve.mock.calls).toEqual([["preset://missing"]]);
  });

  it("decodes CSS escapes and keeps a resolved URL inside one CSS string", () => {
    const source = String.raw`.chat { background: u\72l(\70 reset://a\ \)  ); }`;
    const url =
      "asset://localhost/雪\\\"');color:red;/*</style>\r\n\f\u0001end";
    const resolve = vi.fn(() => url);

    const result = resolveCssResources(source, resolve);
    expect(resolve.mock.calls).toEqual([["preset://a )"]]);
    const strings = tokenize({ css: result }).filter(
      (token) => token[0] === TokenType.String
    );
    expect(strings.map((token) => token[4].value)).toEqual([url]);
    expect(result).not.toContain("</style>");
    expect(result.endsWith('"  ); }')).toBe(true);
  });

  it("passes through malformed URL arguments and lookalikes while editing", () => {
    const source = String.raw`.chat {
  --lookalikes: #url(preset://hash) 1url(preset://dimension) @url(preset://at) url (preset://space);
  --invalid: url(preset://bad arg) url("preset://bad" unexpected);
  background: url(preset://ok);
  --unfinished: url(preset://escaped-close\)`;
    const resolve = vi.fn(() => "/ok.png");

    expect(resolveCssResources(source, resolve)).toBe(
      source.replace("preset://ok", '"/ok.png"')
    );
    expect(resolve.mock.calls).toEqual([["preset://ok"]]);
  });
});
