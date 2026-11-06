// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BackgroundRuntimeServices } from "../src/background-runtime/services";
import {
  BACKGROUND_RUNTIME_PROTOCOL_VERSION,
  type BackgroundConfigurationSnapshot,
} from "../src/background-runtime/protocol";
import type { LlmProfile } from "../src/types/llm-profiles";

const fixtures: { root: string; services: BackgroundRuntimeServices }[] = [];
async function fixture() {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "aiohub-background-config-")
  );
  const services = new BackgroundRuntimeServices(root);
  fixtures.push({ root, services });
  return { root, services };
}
const call = (
  services: BackgroundRuntimeServices,
  method: string,
  payload: unknown = null
) =>
  services.dispatch(
    {
      protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
      id: "fixture",
      method,
      payload,
    },
    {}
  );
const profile = (name: string): LlmProfile => ({
  id: "channel",
  name,
  type: "openai",
  enabled: true,
  baseUrl: "https://example.test",
  apiKeys: ["fixture-" + name],
  customHeaders: { "X-Fixture": "header-" + name },
  models: [],
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const { root, services } of fixtures.splice(0)) {
    await services.shutdown();
    const absolute = path.resolve(root);
    if (
      path.dirname(absolute) !== path.resolve(os.tmpdir()) ||
      !path.basename(absolute).startsWith("aiohub-background-config-")
    )
      throw new Error("fixture cleanup escaped its temporary directory");
    await fs.rm(absolute, { recursive: true, force: true });
  }
});

describe("background configuration ownership", () => {
  it("serializes revision-checked RPC saves and preserves the winning paired configuration across Worker recreation", async () => {
    const { root, services } = await fixture();
    const initial = (await call(services, "configuration.load"))
      .result as BackgroundConfigurationSnapshot;
    const saves = await Promise.all([
      call(services, "configuration.save", {
        profiles: [profile("first")],
        expectedRevision: initial.revision,
      }),
      call(services, "configuration.save", {
        profiles: [profile("second")],
        expectedRevision: initial.revision,
      }),
    ]);
    expect(saves.map((result) => result.ok)).toEqual([true, false]);
    expect(saves[1].error).toMatchObject({
      code: "LLM_CONFIG_CONFLICT",
      retryable: false,
    });
    const saved = saves[0].result as BackgroundConfigurationSnapshot;
    expect(saved.profiles[0].apiKeys).toEqual(["fixture-first"]);
    expect(saved.revision).not.toBe(initial.revision);
    const stored = JSON.parse(
      await fs.readFile(path.join(root, "llm-service/profiles.json"), "utf8")
    );
    expect(stored.profiles[0]).toMatchObject({
      apiKeys: [],
      customHeaders: {},
    });
    expect(stored.secretRevision).toBe(saved.revision);
    await services.shutdown();
    const restarted = new BackgroundRuntimeServices(root);
    try {
      expect((await call(restarted, "configuration.load")).result).toEqual(
        saved
      );
    } finally {
      await restarted.shutdown();
    }
  });

  it("finishes accepted saves during shutdown and rejects new work", async () => {
    const { root, services } = await fixture();
    const initial = (await call(services, "configuration.load"))
      .result as BackgroundConfigurationSnapshot;
    const rename = fs.rename.bind(fs);
    let entered = false,
      release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.spyOn(fs, "rename").mockImplementation(async (source, target) => {
      if (String(target) === path.join(root, "llm-service/profiles.json")) {
        entered = true;
        await gate;
      }
      return rename(source, target);
    });
    const saving = call(services, "configuration.save", {
      profiles: [profile("accepted")],
      expectedRevision: initial.revision,
    });
    try {
      await vi.waitFor(() => expect(entered).toBe(true));
      const stopping = services.shutdown();
      expect(await call(services, "configuration.load")).toMatchObject({
        ok: false,
        error: { code: "RUNTIME_STOPPED" },
      });
      release();
      expect(await saving).toMatchObject({
        ok: true,
        result: { profiles: [{ apiKeys: ["fixture-accepted"] }] },
      });
      await stopping;
    } finally {
      release();
    }
  });

  it("classifies invalid requests and unreadable configuration without resetting stored data", async () => {
    const { root, services } = await fixture();
    expect(
      await call(services, "configuration.save", {
        profiles: [],
        expectedRevision: null,
      })
    ).toMatchObject({ ok: false, error: { code: "INVALID_REQUEST" } });
    expect(
      await call(services, "configuration.save", {
        profiles: [{ id: "duplicate" }, { id: "duplicate" }],
        expectedRevision: "fixture",
      })
    ).toMatchObject({ ok: false, error: { code: "INVALID_REQUEST" } });
    await fs.mkdir(path.join(root, "llm-service"));
    const stored = "fixture-sensitive-unreadable-data";
    await fs.writeFile(path.join(root, "llm-service/profiles.json"), stored);
    expect(await call(services, "configuration.load")).toEqual({
      protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
      id: "fixture",
      ok: false,
      error: {
        code: "LLM_CONFIG_STORAGE_FAILED",
        message: "渠道配置无法读取或保存，请检查配置文件、备份和目录权限后重试",
        retryable: false,
      },
    });
    expect(
      await fs.readFile(path.join(root, "llm-service/profiles.json"), "utf8")
    ).toBe(stored);
    expect(await call(services, "runtime.ping")).toMatchObject({
      ok: true,
      result: { pong: true },
    });
  });
});
