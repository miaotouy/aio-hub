// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { Extractor as SharedExtractor } from "../../../../shared/web-distillery/stages/extractor";
import { browserExtractionPorts } from "../extraction-ports";
/** Compatibility constructor for the independent workbench. */
export class Extractor extends SharedExtractor {
  constructor() {
    const ports = browserExtractionPorts();
    super(ports.createModuleLogger("web-distillery/extractor"));
  }
}
