// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { Converter as SharedConverter } from "../../../../shared/web-distillery/stages/converter";
import { browserExtractionPorts } from "../extraction-ports";
/** Compatibility constructor for the independent workbench. */
export class Converter extends SharedConverter {
  constructor() {
    const ports = browserExtractionPorts();
    super(ports.sanitize);
  }
}
