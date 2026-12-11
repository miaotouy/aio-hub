// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SessionRepository } from "../../../src/backend/chat/repository";
import { getMessageText } from "../../../src/shared/chat/content";
import type { ChatMessageNode } from "../../../src/shared/chat/types/message";
import { anonymizeSession, inspectSession, type MemoryCorpus } from "./corpus";
import { writeMemoryFixture, EMPTY_SESSION_ID } from "./fixture";
import { appearanceMatrix } from "./matrix";
const sourceSession = () => ({
  rootNodeId: "root",
  activeLeafId: "user",
  history: [],
  nodes: {
    root: {
      id: "root",
      parentId: null,
      childrenIds: ["user"],
      role: "system",
      content: "",
    },
    user: {
      id: "user",
      parentId: "root",
      childrenIds: [],
      role: "user",
      content: "保留可读内容 ![private](https://private.example/secret.png)",
      attachments: [
        {
          type: "image",
          path: "C:/private.png",
          metadata: { width: 1536, height: 1024 },
        },
      ],
    },
  },
});
function readableNodes(nodes: Record<string, ChatMessageNode>) {
  return Object.fromEntries(
    Object.entries(nodes).map(([id, node]) => [
      id,
      { ...node, content: getMessageText(node) },
    ])
  );
}
// Isolated fixtures must keep selected identities, empty-state contract and real index scale.
it("seeds a complete isolated library accepted by the backend repository and materializes unique image files rather than broken references", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aio-memory-test-"));
  const repository = new SessionRepository(root);
  try {
    const detail = anonymizeSession(sourceSession(), "sample");
    const stats = inspectSession(detail);
    const corpus: MemoryCorpus = {
      version: 1,
      createdAt: "fixed",
      libraryCount: 30,
      inventory: { indexed: 30, readable: 30, skipped: 0, quantiles: {} },
      limitations: [],
      sessions: [
        {
          id: "sample",
          profile: "tools",
          source: stats,
          replay: stats,
          detail,
        },
      ],
    };
    const manifest = writeMemoryFixture(
      root,
      corpus,
      appearanceMatrix("quick")[0]
    );
    const index = JSON.parse(
      fs.readFileSync(path.join(root, "llm-chat/sessions-index.json"), "utf8")
    );
    expect(index.sessions).toHaveLength(30);
    expect(index.currentSessionId).toBe(EMPTY_SESSION_ID);
    const copy = JSON.parse(
      fs.readFileSync(path.join(root, "llm-chat/sessions/sample.json"), "utf8")
    );
    const migrated = await repository.get("sample");
    expect(migrated?.detail.rootNodeId).toBe(copy.rootNodeId);
    expect(migrated?.detail.activeLeafId).toBe(copy.activeLeafId);
    expect(readableNodes(migrated!.detail.nodes)).toEqual(copy.nodes);
    expect((await repository.list()).sessions).toHaveLength(30);
    const empty = JSON.parse(
      fs.readFileSync(
        path.join(root, `llm-chat/sessions/${EMPTY_SESSION_ID}.json`),
        "utf8"
      )
    );
    const emptySnapshot = await repository.get(EMPTY_SESSION_ID);
    expect(readableNodes(emptySnapshot!.detail.nodes)).toEqual(empty.nodes);
    expect((await repository.list()).legacySelection).toBe(EMPTY_SESSION_ID);
    const user = Object.values(copy.nodes).find(
      (n: any) => n.role === "user"
    ) as any;
    expect(user.content).toContain("http://asset.localhost/");
    const image = fs.readFileSync(
      path.join(root, "assets", user.attachments[0].path)
    );
    expect([...image.subarray(0, 8)]).toEqual([
      137, 80, 78, 71, 13, 10, 26, 10,
    ]);
    expect(image.readUInt32BE(16)).toBe(1536);
    expect(image.readUInt32BE(20)).toBe(1024);
    expect(manifest.libraryCount).toBe(30);
    expect(
      (await repository.diagnostics()).filter((issue) => issue.id !== "index")
    ).toEqual([]);
    await repository.close();
    const reopened = new SessionRepository(root);
    try {
      expect((await reopened.list()).sessions).toHaveLength(30);
      expect(
        (await reopened.get("memory-library-29"))?.detail.nodes[
          "memory-library-29-root"
        ].content
      ).toEqual([]);
      expect((await reopened.get("sample"))?.detail.nodes).toEqual(
        migrated?.detail.nodes
      );
    } finally {
      await reopened.close();
    }
    expect(detail.nodes["sample-n1"].attachments[0].path).toBe(
      "memory-placeholder"
    );
  } finally {
    await repository.close();
    // root is the exact fresh temporary directory returned by mkdtempSync above.
    fs.rmSync(root, { recursive: true, force: true });
  }
});
