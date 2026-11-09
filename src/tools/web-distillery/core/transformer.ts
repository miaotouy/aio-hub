// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { Transformer as SharedTransformer } from "../../../shared/web-distillery/transformer";
import { browserExtractionPorts } from "./extraction-ports";
export class Transformer extends SharedTransformer {
  constructor() {
    super(browserExtractionPorts());
  }
}
export const transformer = new Transformer();
