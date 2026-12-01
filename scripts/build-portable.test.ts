// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const script = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "build-portable.ts"
);
const directories: string[] = [];

function runFixture(
  local: boolean,
  fail = false,
  missingRuntime = false,
  fromRelease = false,
  prepareOutput?: (directory: string, portable: string) => void
) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "aiohub-portable-"));
  directories.push(directory);
  fs.writeFileSync(
    path.join(directory, "package.json"),
    JSON.stringify({
      version: "1.2.3-rc.1",
      scripts: { "tauri:build": "bun fake-build.ts" },
    })
  );
  for (const resource of ["canvases", "skills", "agent-presets"]) {
    const source = path.join(directory, "public", resource);
    fs.mkdirSync(source, { recursive: true });
    fs.writeFileSync(path.join(source, "resource.txt"), resource);
  }
  fs.writeFileSync(
    path.join(directory, "fake-build.ts"),
    `
    import fs from "node:fs";
    const args = process.argv.slice(2);
    fs.writeFileSync("build-args.json", JSON.stringify(args));
    if (!args.includes("--no-bundle")) throw new Error("Portable builds must skip installers");
    if (${fail}) process.exit(17);
    fs.writeFileSync("src-tauri/target/release/aiohub.exe", "fresh portable executable");
    const runtime = ".tmp/tauri-js-runtime-bundle";
    fs.mkdirSync(runtime, { recursive: true });
    fs.writeFileSync(runtime + "/bun.exe", "fresh Bun executable");
    if (!${missingRuntime}) fs.writeFileSync(runtime + "/worker.cjs", "fresh Worker bundle");
    fs.mkdirSync(runtime + "/ocr-runtime/languages", { recursive: true });
    fs.writeFileSync(runtime + "/ocr-runtime/languages/eng.traineddata.gz", "bundled language pack");
  `
  );
  const release = path.join(
    directory,
    fromRelease
      ? "src-tauri/target/x86_64-pc-windows-msvc/release"
      : "src-tauri/target/release"
  );
  fs.mkdirSync(release, { recursive: true });
  // A failed build must never export a previously built executable.
  fs.writeFileSync(path.join(release, "aiohub.exe"), "stale executable");
  const portable = fromRelease
    ? path.join(directory, "portable-stage")
    : path.join(release, "portable");
  if (fromRelease) {
    fs.writeFileSync(
      path.join(release, "aiohub.exe"),
      "already-built executable"
    );
    const runtime = path.join(directory, ".tmp/tauri-js-runtime-bundle");
    fs.mkdirSync(runtime, { recursive: true });
    fs.writeFileSync(path.join(runtime, "bun.exe"), "Bun executable");
    fs.writeFileSync(path.join(runtime, "worker.cjs"), "Worker bundle");
  }
  prepareOutput?.(directory, portable);
  const result = spawnSync(
    "bun",
    [
      script,
      ...(local ? ["--local"] : []),
      ...(fromRelease
        ? ["--from-release", release, "--out-dir", portable]
        : []),
    ],
    {
      cwd: directory,
      encoding: "utf8",
      timeout: 15000,
      env: {
        ...process.env,
        // Log capture is covered by build-log.test.ts; isolate these fixtures.
        AIO_BUILD_LOG_FILE: path.join(directory, "build.log"),
        GIT_CEILING_DIRECTORIES: directory,
      },
    }
  );
  if (result.error) throw result.error;
  const buildArgs = path.join(directory, "build-args.json");
  return {
    result,
    args: fs.existsSync(buildArgs)
      ? (JSON.parse(fs.readFileSync(buildArgs, "utf8")) as string[])
      : null,
    portable,
  };
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    const target = path.resolve(directory);
    if (
      path.dirname(target) !== path.resolve(os.tmpdir()) ||
      !path.basename(target).startsWith("aiohub-portable-")
    ) {
      throw new Error("Unexpected fixture path");
    }
    fs.rmSync(target, { recursive: true, force: true });
  }
});

describe("portable build", () => {
  it.each([false, true])(
    "exports a fresh executable, Worker resources and portable flag without bundling (local=%s)",
    (local) => {
      const { result, args, portable } = runFixture(local);
      expect(result.status, result.stderr).toBe(0);
      expect(args).toContain("--no-bundle");
      expect(args?.includes("--local")).toBe(local);
      const files = fs.readdirSync(portable);
      const executable = files.find((name) => name.endsWith("-Portable.exe"));
      expect(executable).toMatch(/^AIO-Hub-v1\.2\.3-rc\.1.*-Portable\.exe$/);
      expect(fs.readFileSync(path.join(portable, executable!), "utf8")).toBe(
        "fresh portable executable"
      );
      expect(
        fs.readFileSync(
          path.join(portable, "background-runtime", "bun.exe"),
          "utf8"
        )
      ).toBe("fresh Bun executable");
      expect(
        fs.readFileSync(
          path.join(portable, "background-runtime", "worker.cjs"),
          "utf8"
        )
      ).toBe("fresh Worker bundle");
      expect(
        fs.readFileSync(
          path.join(
            portable,
            "background-runtime/ocr-runtime/languages/eng.traineddata.gz"
          ),
          "utf8"
        )
      ).toBe("bundled language pack");
      expect(
        fs.readFileSync(path.join(portable, "portable.flag"), "utf8")
      ).toBe("This file enables portable mode for AIO Hub.");
    }
  );

  it("stages an existing release with its sibling resources without rebuilding", () => {
    const { result, args, portable } = runFixture(false, true, false, true);
    expect(result.status, result.stderr).toBe(0);
    expect(args).toBeNull();
    expect(
      fs.readFileSync(
        path.join(portable, "AIO-Hub-v1.2.3-rc.1-Portable.exe"),
        "utf8"
      )
    ).toBe("already-built executable");
    expect(
      fs.readFileSync(
        path.join(portable, "background-runtime/worker.cjs"),
        "utf8"
      )
    ).toBe("Worker bundle");
    for (const resource of ["canvases", "skills", "agent-presets"])
      expect(
        fs.readFileSync(path.join(portable, resource, "resource.txt"), "utf8")
      ).toBe(resource);
    expect(fs.existsSync(path.join(portable, "portable.flag"))).toBe(true);
  });

  it("rejects an incomplete runtime before exporting the portable executable", () => {
    const { result, portable } = runFixture(false, false, true);
    expect(result.status).toBe(1);
    expect(fs.existsSync(portable)).toBe(false);
  });

  it("replaces bundled skill templates in a reused output directory while keeping portable user data", () => {
    const { result, portable } = runFixture(
      false,
      false,
      false,
      false,
      (_directory, output) => {
        fs.mkdirSync(path.join(output, "skills", "retired-skill"), {
          recursive: true,
        });
        fs.writeFileSync(
          path.join(output, "skills", "retired-skill", "SKILL.md"),
          "retired template"
        );
        fs.mkdirSync(path.join(output, "data", "skills", "custom"), {
          recursive: true,
        });
        fs.writeFileSync(
          path.join(output, "data", "skills", "custom", ".env"),
          "FIXTURE=user-value\n"
        );
      }
    );
    expect(result.status, result.stderr).toBe(0);
    expect(fs.readdirSync(path.join(portable, "skills"))).toEqual([
      "resource.txt",
    ]);
    expect(
      fs.readFileSync(
        path.join(portable, "data", "skills", "custom", ".env"),
        "utf8"
      )
    ).toBe("FIXTURE=user-value\n");
  });

  it("rejects an output skill directory pointing at the source before removing templates", () => {
    let templatesSource = "";
    const { result } = runFixture(
      false,
      false,
      false,
      false,
      (directory, output) => {
        templatesSource = path.join(directory, "public", "skills");
        fs.mkdirSync(output, { recursive: true });
        fs.symlinkSync(
          templatesSource,
          path.join(output, "skills"),
          "junction"
        );
      }
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("便携版输出技能目录与源码目录重叠");
    expect(
      fs.readFileSync(path.join(templatesSource, "resource.txt"), "utf8")
    ).toBe("skills");
  });

  it("stops exporting when the build fails, even if an old executable exists", () => {
    const { result, portable } = runFixture(false, true);
    expect(result.status).toBe(1);
    expect(fs.existsSync(portable)).toBe(false);
  });
});
