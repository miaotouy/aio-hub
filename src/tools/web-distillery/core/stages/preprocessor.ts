// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { Preprocessor as SharedPreprocessor } from "../../../../shared/web-distillery/stages/preprocessor";
import { browserExtractionPorts } from "../extraction-ports";
/** Compatibility constructor for the independent workbench. */
export class Preprocessor extends SharedPreprocessor {
  constructor() {
    const ports = browserExtractionPorts();
    super(ports.parse);
  }
}
