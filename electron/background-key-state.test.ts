// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BackgroundRuntimeServices } from "../src/background-runtime/services";
import { BACKGROUND_RUNTIME_PROTOCOL_VERSION } from "../src/background-runtime/protocol";
import { createKeyExecutionPort } from "../src/llm-apis/configuration/keyExecutionPort";
import { createLlmKeyStateClient } from "../src/llm-apis/configuration/keyClient";
import type {
  KeyCommand,
  KeyCommandReply,
  KeyStateSnapshot,
} from "../src/llm-apis/configuration/keyProtocol";
import { hashApiKey } from "../src/utils/llm-secret/apiKeyHash";
const fixtures: { root: string; services: BackgroundRuntimeServices[] }[] = [];
const profile = {
  id: "fixture-channel",
  name: "Fixture",
  enabled: true,
  apiKeys: ["fixture-alpha", "fixture-beta"],
};
const call = async (s: BackgroundRuntimeServices, payload: unknown) =>
  s.dispatch(
    {
      protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
      id: "fixture",
      method: "keys.call",
      payload,
    },
    {}
  );
const execute = async (s: BackgroundRuntimeServices, c: KeyCommand) => {
  const r = await call(s, c);
  if (!r.ok)
    throw Object.assign(Error(r.error?.message), { code: r.error?.code });
  return r.result as KeyCommandReply;
};
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await Promise.all(f.services.map((s) => s.shutdown()));
    const root = path.resolve(f.root);
    if (
      path.dirname(root) !== path.resolve(os.tmpdir()) ||
      !path.basename(root).startsWith("aiohub-background-keys-")
    )
      throw Error("unsafe fixture cleanup");
    await fs.rm(root, { recursive: true, force: true });
  }
});

describe("background key state contract", () => {
  it("shares RPC selection with execution and publishes hashed health state before its reply", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "aiohub-background-keys-")
    );
    const events: KeyStateSnapshot[] = [];
    const services = new BackgroundRuntimeServices(root, (s) =>
      events.push(structuredClone(s))
    );
    fixtures.push({ root, services: [services] });
    const execution = createKeyExecutionPort((c) => services.keys!.run(c));
    const [rpc, internal] = await Promise.all([
      execute(services, { method: "pick", profile }),
      execution.pickKey(profile),
    ]);
    expect([rpc.key, internal].sort()).toEqual([...profile.apiKeys].sort());
    await execute(services, {
      method: "autoDisable",
      profileId: profile.id,
      enabled: true,
    });
    await execution.reportFailure(
      profile.id,
      profile.apiKeys[0],
      { message: "fixture-alpha also echoes fixture-beta", status: 401 },
      { forceBroken: true }
    );
    const failed = events.at(-1)!;
    expect(
      failed.storage.states[profile.id][hashApiKey(profile.apiKeys[0])]
    ).toMatchObject({
      isBroken: true,
      lastErrorMessage: "[redacted-key] also echoes [redacted-key]",
    });
    expect(JSON.stringify(events)).not.toContain("fixture-alpha");
    expect(JSON.stringify(events)).not.toContain("fixture-beta");
    expect(await execution.pickKey(profile)).toBe(profile.apiKeys[1]);
    const stopping = services.shutdown();
    expect(await call(services, { method: "load" })).toMatchObject({
      ok: false,
      error: { code: "RUNTIME_STOPPED" },
    });
    await stopping;
  });

  it("reconciles an existing client after owner restart and keeps invalid/storage failures classified", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "aiohub-background-keys-")
    );
    let receive: ((s: KeyStateSnapshot) => void) | undefined;
    let owner = new BackgroundRuntimeServices(root, (s) => receive?.(s));
    const f = { root, services: [owner] };
    fixtures.push(f);
    const state = {
      value: { states: {}, lastUsedIndices: {}, profileSettings: {} },
    };
    const client = createLlmKeyStateClient({
      state,
      call: (c) => execute(owner, c),
      subscribe: async (r) => {
        receive = r;
        return () => {
          receive = undefined;
        };
      },
      onError: (e) => {
        throw e;
      },
    });
    await client.ensureLoaded();
    await client.pickKey(
      profile as import("../src/types/llm-profiles").LlmProfile
    );
    await client.pickKey(
      profile as import("../src/types/llm-profiles").LlmProfile
    );
    const previous = await execute(owner, { method: "load" });
    await owner.shutdown();
    owner = new BackgroundRuntimeServices(root, (s) => receive?.(s));
    f.services.push(owner);
    const restarted = await execute(owner, {
      method: "enabled",
      profileId: profile.id,
      enabled: false,
    });
    expect(restarted.snapshot.ownerId).not.toBe(previous.snapshot.ownerId);
    expect(restarted.snapshot.revision).toBeLessThan(
      previous.snapshot.revision
    );
    expect(Object.values(client.getKeyStatuses(profile.id))).toEqual([
      expect.objectContaining({ isEnabled: false }),
      expect.objectContaining({ isEnabled: false }),
    ]);
    await expect(
      client.pickKey(profile as import("../src/types/llm-profiles").LlmProfile)
    ).rejects.toMatchObject({ reason: "all-disabled" });
    expect(
      await call(owner, { method: "pick", profile: { id: "__proto__" } })
    ).toMatchObject({ ok: false, error: { code: "INVALID_REQUEST" } });
    const target = path.join(root, "llm-service/key-states.json");
    await fs.writeFile(target, "fixture-unreadable-key-state");
    const failed = await call(owner, { method: "load" });
    expect(failed).toMatchObject({
      ok: false,
      error: { code: "KEY_STATE_STORAGE_FAILED" },
    });
    expect(JSON.stringify(failed)).not.toContain(
      "fixture-unreadable-key-state"
    );
    expect(await fs.readFile(target, "utf8")).toBe(
      "fixture-unreadable-key-state"
    );
    client.dispose();
  });
});
