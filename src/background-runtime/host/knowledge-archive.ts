// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  NativeDatabaseArchive,
  type NativeDatabaseArchivePort,
} from "./native-database-archive";
import { isKnowledgeArchivePath } from "../../shared/runtime/knowledge-archive";
export type KnowledgeArchivePort = NativeDatabaseArchivePort;
export class NativeKnowledgeArchive extends NativeDatabaseArchive {
  constructor(port: KnowledgeArchivePort, prepared: Promise<void>) {
    super(port, prepared, "knowledge", isKnowledgeArchivePath);
  }
}
