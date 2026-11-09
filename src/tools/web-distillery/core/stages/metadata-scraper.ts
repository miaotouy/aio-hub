// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { MetadataScraper as SharedMetadataScraper } from "../../../../shared/web-distillery/stages/metadata-scraper";
import { browserExtractionPorts } from "../extraction-ports";
/** Compatibility constructor for the independent workbench. */
export class MetadataScraper extends SharedMetadataScraper {
  constructor() {
    const ports = browserExtractionPorts();
    super(ports.createModuleLogger("web-distillery/metadata-scraper"));
  }
}
