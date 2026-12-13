// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { parseGuide, renderPage } from "./guide";
import { gettingStarted } from "./gettingStarted";

describe("portable interactive guides", () => {
  it("keeps page and action links intact when sharing a guide", () => {
    const copy = parseGuide(JSON.parse(JSON.stringify(gettingStarted)));
    const targets = copy.pages.flatMap((page) => renderPage(page.body).links);
    expect(targets).toEqual(
      expect.arrayContaining([
        "#local",
        "action:local",
        "action:import",
        "tool:/json-formatter",
      ])
    );
  });
  it("rejects broken references and duplicate page IDs before saving", () => {
    const page = { id: "start", title: "Intro", body: "[next](#next)" };
    expect(() => parseGuide({ title: "Demo", pages: [page] })).toThrow("#next");
    expect(() => parseGuide({ title: "Demo", pages: [page, page] })).toThrow();
  });
  it("treats imported HTML as text and prevents links or images from making browser requests", () => {
    const { html } = renderPage(
      '<img src="https://example.com/a">\n\n![image](https://example.com/b) [visit](https://example.com/c) [jump](#page)'
    );
    const root = document.createElement("div");
    root.innerHTML = html;
    expect(root.querySelector("img,a,[src],[href]")).toBeNull();
    expect(root.querySelector('[data-guide-link="#page"]')?.tagName).toBe(
      "BUTTON"
    );
  });
});
