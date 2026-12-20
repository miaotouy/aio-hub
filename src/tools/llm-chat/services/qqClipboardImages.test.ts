// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from "vitest";
import { getQqClipboardImagePaths } from "./qqClipboardImages";

describe("getQqClipboardImagePaths", () => {
  it("returns a batch of QQ chat image paths in paste order", () => {
    const cache =
      "file:///D:/Tencent%20Files/10001/nt_qq/nt_data/Pic/2026-12/Thumb";
    const names = Array.from({ length: 19 }, (_, index) => `图片 ${index}.jpg`);
    const images = names.map(
      (name) => `<img src="${cache}/${encodeURIComponent(name)}">`
    );

    expect(getQqClipboardImagePaths(`<div>${images.join("")}</div>`)).toEqual(
      names.map(
        (name) =>
          `D:\\Tencent Files\\10001\\nt_qq\\nt_data\\Pic\\2026-12\\Thumb\\${name}`
      )
    );
  });

  it("keeps local cache images when the copied content also contains other links", () => {
    const cache = "file:///D:/nt_qq/nt_data/Pic";
    expect(
      getQqClipboardImagePaths(
        `<div>文字 <img src="${cache}/one.jpg">
          <img src="https://example.test/nt_qq/nt_data/Pic/remote.jpg">
          <img src="file://server/nt_qq/nt_data/Pic/share.jpg">
          <img src="file:///D:/Documents/other.jpg">
          <img src="${cache}/folder%5C..%5C..%5Csecret.jpg">
          <img src="${cache}/notes.txt">
          <img src="${cache}/two.png">
        </div>`
      )
    ).toEqual([
      "D:\\nt_qq\\nt_data\\Pic\\one.jpg",
      "D:\\nt_qq\\nt_data\\Pic\\two.png",
    ]);
  });
});
