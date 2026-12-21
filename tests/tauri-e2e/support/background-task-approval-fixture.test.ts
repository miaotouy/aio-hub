import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  BACKGROUND_TASK_APPROVAL_IDS,
  seedBackgroundTaskApprovalFixtures,
} from "./background-task-approval-fixture";

const chat = { profileId: "e2e-openai-mock", modelId: "e2e-chat" };
const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aiohub-bg-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("background task approval fixture", () => {
  it("seeds both agents, the parent session, and the channel configuration", () => {
    const dataDir = makeTempDir();
    const files = seedBackgroundTaskApprovalFixtures({ dataDir, chat });

    expect(files).toContain("decision-arbiter/channel.json");
    for (const relativePath of files) {
      expect(fs.existsSync(path.join(dataDir, relativePath))).toBe(true);
    }

    const child = JSON.parse(
      fs.readFileSync(
        path.join(
          dataDir,
          "agent-manager",
          "agents",
          BACKGROUND_TASK_APPROVAL_IDS.childAgentId,
          "agent.json"
        ),
        "utf8"
      )
    ) as { subAgentConfig?: { enabled?: boolean } };
    expect(child.subAgentConfig?.enabled).toBe(true);
  });
});
