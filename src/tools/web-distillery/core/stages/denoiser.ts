// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { Denoiser as SharedDenoiser } from "../../../../shared/web-distillery/stages/denoiser";
import { browserExtractionPorts } from "../extraction-ports";
/** Compatibility constructor for the independent workbench. */
export class Denoiser extends SharedDenoiser {
  constructor() {
    const ports = browserExtractionPorts();
    super(ports.createModuleLogger("web-distillery/denoiser"));
  }
}
