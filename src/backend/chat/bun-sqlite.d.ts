// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
/** Narrow type surface of the production Bun intrinsic; no renderer global is introduced. */
declare module "bun:sqlite" {
  export const Database: new (
    filename: string,
    options: { create?: boolean; readonly?: boolean }
  ) => import("./database").SessionDatabase;
}
