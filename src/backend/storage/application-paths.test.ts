// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { expect, it } from "vitest";
import {
  applicationPath,
  applicationDomainPath,
  containedApplicationPath,
  writeAtomic,
} from "../../background-runtime/host/application-files";

it("joins fixed private paths synchronously and rejects lexical escape and reserved names", () => {
  const root = path.join(os.tmpdir(), "aio-fixed-path-contract");
  expect(applicationPath(root, "assets/generated/output.json")).toBe(
    path.join(root, "assets/generated/output.json")
  );
  for (const invalid of [
    "../outside.json",
    "assets/../../outside",
    "assets/NUL.txt",
    "assets/name:stream",
  ])
    expect(() => applicationPath(root, invalid)).toThrow();
});

it("allows a mounted data domain and in-domain links while blocking nested escape links", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "aio-mounted-paths-"));
  try {
    const root = path.join(home, "app"),
      volume = path.join(home, "volume"),
      outside = path.join(home, "outside");
    await Promise.all([fs.mkdir(root), fs.mkdir(volume), fs.mkdir(outside)]);
    const mount = applicationPath(root, "assets");
    await fs.symlink(
      volume,
      mount,
      process.platform === "win32" ? "junction" : "dir"
    );
    const filename = await containedApplicationPath(mount, "images/new.json");
    await writeAtomic(filename, "mounted");
    expect(
      await fs.readFile(path.join(volume, "images/new.json"), "utf8")
    ).toBe("mounted");
    expect(await applicationDomainPath(root, "assets/images/new.json")).toBe(
      filename
    );
    await fs.symlink(
      path.join(volume, "images"),
      path.join(volume, "alias"),
      process.platform === "win32" ? "junction" : "dir"
    );
    expect(
      await fs.readFile(
        await containedApplicationPath(mount, "alias/new.json"),
        "utf8"
      )
    ).toBe("mounted");
    await fs.symlink(
      outside,
      path.join(volume, "escape"),
      process.platform === "win32" ? "junction" : "dir"
    );
    await expect(
      containedApplicationPath(mount, "escape/new/file.json")
    ).rejects.toThrow("超出所属数据目录");
    await expect(
      applicationDomainPath(root, "assets/escape/file.json")
    ).rejects.toThrow("超出所属数据目录");
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});
