// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import { containedApplicationPath } from "./application-path";
/** SDK sidecars execute only entries staged with the application, never PATH lookups. */
export async function resolveSdkSidecar(
  root: string,
  program: string
): Promise<string> {
  const missing = () =>
    Object.assign(new Error("应用未注册此 Sidecar 程序：" + program), {
      code: "SIDECAR_NOT_REGISTERED",
    });
  let registry: { version: unknown; programs: Record<string, unknown> };
  try {
    registry = JSON.parse(
      await fs.readFile(path.join(root, "registry.json"), "utf8")
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw missing();
    throw error;
  }
  if (
    registry.version !== 1 ||
    !registry.programs ||
    typeof registry.programs !== "object" ||
    Array.isArray(registry.programs)
  )
    throw new Error("应用 Sidecar 注册数据无效，请重新安装应用");
  const key = program.replaceAll("\\", "/");
  if (!Object.hasOwn(registry.programs, key)) throw missing();
  const executable = await containedApplicationPath(
    root,
    registry.programs[key]
  );
  const stat = await fs.stat(executable).catch(() => {
    throw new Error("Sidecar 程序文件缺失，请重新安装应用：" + program);
  });
  if (!stat.isFile() || !stat.size)
    throw new Error("Sidecar 程序文件无效：" + program);
  return executable;
}
