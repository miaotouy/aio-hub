// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { convertFileSrc } from "../native/core";
import { join, resourceDir } from "../native/path";

export async function bundledRuntimeAssetUrl(
  relativePath: string
): Promise<string> {
  return convertFileSrc(
    await join(await resourceDir(), "background-runtime", relativePath)
  );
}
