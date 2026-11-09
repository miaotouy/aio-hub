// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import DOMPurify from "dompurify";
import { createModuleLogger } from "../../../utils/logger";
import type { ExtractionPorts } from "../../../shared/web-distillery/ports";
export function browserExtractionPorts(): ExtractionPorts {
  const parser = new DOMParser();
  return {
    parse: (source, type) => parser.parseFromString(source, type),
    sanitize: (source, options) => DOMPurify.sanitize(source, options),
    createModuleLogger,
  };
}
