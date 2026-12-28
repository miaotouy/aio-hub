// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { UserProfileRepository } from "./repository";
import { BackendServices } from "../services";
import {
  createDefaultUserProfileConfig,
  type UserProfile,
} from "../../shared/user-profiles/types";
let root: string;
const fixture = (id = "profile-1"): UserProfile => ({
  ...createDefaultUserProfileConfig(),
  id,
  name: id,
  content: "saved persona",
  createdAt: "2026-11-07T00:00:00Z",
});
const location = (id = "profile-1") =>
  `user-profile-manager/user-profiles/${id}/profile.json`;
async function put(relative: string, value: unknown) {
  const file = path.join(root, relative);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(
    file,
    typeof value === "string" ? value : JSON.stringify(value),
    "utf8"
  );
  return file;
}
const save = (
  repo: UserProfileRepository,
  profile = fixture(),
  expectedRevision: number | null = profile.repositoryRevision ?? null,
  operationId: string = crypto.randomUUID()
) => repo.save({ profile, expectedRevision, operationId });
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-user-profiles-"));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});
describe("User profile backend ownership", () => {
  // These contracts cover actual lost data, stale writes and uncertain-acceptance regressions.
  it("migrates current, cross-module and flat profiles with defaults, selection and owned assets while retaining originals", async () => {
    await put("user-profile-manager/user-profiles-index.json", {
      profiles: [{ id: "current" }],
      globalProfileId: "missing",
    });
    await put("llm-chat/user-profiles-index.json", {
      profiles: [{ id: "current" }, { id: "legacy" }],
      globalProfileId: "legacy",
    });
    await put(location("current"), fixture("current"));
    await put("llm-chat/user-profiles/current/profile.json", {
      ...fixture("current"),
      content: "old",
    });
    const raw = JSON.stringify(
      {
        id: "legacy",
        name: "Legacy",
        content: "legacy persona",
        icon: "appdata://llm-chat/user-profiles/legacy/avatar.png",
      },
      null,
      4
    );
    const original = await put(
      "llm-chat/user-profiles/legacy/profile.json",
      raw
    );
    await put("llm-chat/user-profiles/legacy/avatar.png", "image");
    await put("user-profile-manager/user-profiles/flat.json", fixture("flat"));
    const repository = new UserProfileRepository(root);
    const state = await repository.list();
    expect(state.profiles.map((profile) => profile.id).sort()).toEqual([
      "current",
      "flat",
      "legacy",
    ]);
    expect(
      state.profiles.find((profile) => profile.id === "current")?.content
    ).toBe("saved persona");
    const legacy = state.profiles.find((profile) => profile.id === "legacy")!;
    expect(legacy).toMatchObject({
      regexConfig: { presets: [] },
      enabled: true,
      repositoryRevision: 1,
    });
    expect(
      await fs.readFile(
        path.join(
          root,
          "user-profile-manager/user-profiles/legacy",
          legacy.icon!
        ),
        "utf8"
      )
    ).toBe("image");
    expect(await fs.readFile(original, "utf8")).toBe(raw);
    expect(state.globalProfileId).toBe("legacy");
    await repository.delete({
      id: "legacy",
      expectedRevision: 1,
      operationId: "delete-legacy",
    });
    const restarted = new UserProfileRepository(root);
    expect(await restarted.get("legacy")).toBeNull();
    expect((await restarted.list()).globalProfileId).toBeNull();
  });
  it("rejects concurrent stale drafts across owners and replays durable receipts before mutable version checks", async () => {
    const first = new UserProfileRepository(root),
      second = new UserProfileRepository(root);
    const profile = fixture();
    const created = await save(first, profile, null, "create");
    const writes = await Promise.allSettled([
      save(first, { ...profile, content: "one" }, 1, "one"),
      save(second, { ...profile, content: "two" }, 1, "two"),
    ]);
    expect(
      writes.filter((result) => result.status === "fulfilled")
    ).toHaveLength(1);
    expect(
      (
        writes.find(
          (result) => result.status === "rejected"
        ) as PromiseRejectedResult
      ).reason.code
    ).toBe("USER_PROFILE_REVISION_CONFLICT");
    const latest = await second.get(profile.id);
    expect(latest?.repositoryRevision).toBe(2);
    expect(await save(second, profile, null, "create")).toEqual(created);
    expect(await second.get(profile.id)).toEqual(latest);
    await expect(
      save(second, { ...profile, content: "changed request" }, null, "create")
    ).rejects.toMatchObject({ code: "USER_PROFILE_OPERATION_REUSED" });
  });
  it("accepts deletion and global clearing atomically and preserves explicit/unknown/global profile resolution", async () => {
    const repository = new UserProfileRepository(root);
    await save(repository);
    await save(repository, fixture("disabled"));
    const state = await repository.list();
    const command = {
      operationId: "select",
      expectedRevision: state.settingsRevision,
      globalProfileId: "profile-1",
    };
    const selected = await repository.selectGlobal(command);
    expect((await repository.resolve("missing"))?.id).toBe("profile-1");
    expect((await repository.resolve("disabled"))?.id).toBe("disabled");
    await repository.delete({
      id: "profile-1",
      operationId: "delete",
      expectedRevision: 1,
    });
    const restarted = new UserProfileRepository(root);
    const final = await restarted.list();
    expect(final.globalProfileId).toBeNull();
    expect(final.settingsRevision).toBe(selected.settingsRevision + 1);
    expect(await restarted.selectGlobal(command)).toEqual(selected);
    expect(await restarted.resolve()).toBeNull();
    await expect(
      restarted.selectGlobal({ ...command, operationId: "stale" })
    ).rejects.toMatchObject({ code: "USER_PROFILE_SETTINGS_CONFLICT" });
    await expect(
      restarted.refreshFile({
        id: "profile-1",
        expectedRevision: 2,
        operationId: "resurrect",
      })
    ).rejects.toMatchObject({ code: "USER_PROFILE_REVISION_CONFLICT" });
    expect(await fs.readFile(path.join(root, location()), "utf8")).toContain(
      "saved persona"
    );
  });
  it("keeps a migrated draft writable after rebuilding a missing profile file", async () => {
    const file = await put(location(), {
      id: "profile-1",
      name: "Legacy",
      content: "original",
    });
    const repository = new UserProfileRepository(root);
    const [draft] = (await repository.list()).profiles;
    await fs.unlink(file);
    await repository.list();
    const restarted = new UserProfileRepository(root);
    await save(restarted, { ...draft, content: "edited" });
    expect(JSON.parse(await fs.readFile(file, "utf8")).content).toBe("edited");
  });
  it("recognizes reformatted migration sources without overlooking field removals", async () => {
    const legacy = { id: "profile-1", name: "Legacy", content: "original" };
    await put(location(), legacy);
    const repository = new UserProfileRepository(root);
    const [draft] = (await repository.list()).profiles;
    const reformatted = JSON.stringify(legacy, null, 2);
    const file = await put(location(), reformatted);
    expect((await repository.list()).issues).toEqual([]);
    expect(await fs.readFile(file, "utf8")).toBe(reformatted);
    await put(location(), { id: legacy.id, name: legacy.name });
    await expect(save(repository, draft)).rejects.toMatchObject({
      code: "USER_PROFILE_EXTERNAL_CHANGED",
    });
  });
  it("accepts formatting changes during usage tracking but protects external edits", async () => {
    const repository = new UserProfileRepository(root);
    const profile = { ...fixture(), worldbookIds: ["first", "second"] };
    await save(repository, profile);
    const reordered = Object.fromEntries(Object.entries(profile).reverse());
    const raw =
      "\uFEFF" + JSON.stringify(reordered, null, 4).replace(/\n/g, "\r\n");
    const file = await put(location(), raw);
    expect((await repository.list()).issues).toEqual([]);
    expect(await fs.readFile(file, "utf8")).toBe(raw);
    await repository.markUsed({ id: profile.id, operationId: "usage" });
    const external = JSON.parse(await fs.readFile(file, "utf8"));
    external.worldbookIds.reverse();
    await put(location(), external);
    await expect(save(repository, profile, 1)).rejects.toMatchObject({
      code: "USER_PROFILE_EXTERNAL_CHANGED",
    });
    expect(JSON.parse(await fs.readFile(file, "utf8"))).toEqual(external);
  });
  it("fences external edits, imports only on explicit refresh and keeps replay from rebasing to later content", async () => {
    const repository = new UserProfileRepository(root);
    await save(repository);
    const external = JSON.stringify(
      { ...fixture(), content: "external" },
      null,
      4
    );
    const file = await put(location(), external);
    await expect(
      save(repository, { ...fixture(), content: "draft" }, 1)
    ).rejects.toMatchObject({ code: "USER_PROFILE_EXTERNAL_CHANGED" });
    expect((await repository.get("profile-1"))?.content).toBe("saved persona");
    const command = {
      id: "profile-1",
      operationId: "refresh",
      expectedRevision: 1,
    };
    const accepted = await repository.refreshFile(command);
    expect(accepted.profile?.content).toBe("external");
    expect(await fs.readFile(file, "utf8")).toBe(external);
    await save(repository, { ...accepted.profile!, content: "later" });
    const replay = await repository.refreshFile(command);
    expect(replay.receipt).toEqual(accepted.receipt);
    expect(replay.profile).toBeNull();
    await fs.rm(file);
    await expect(
      repository.refreshFile({
        ...command,
        expectedRevision: 3,
        operationId: "missing",
      })
    ).rejects.toMatchObject({ code: "USER_PROFILE_FILE_MISSING" });
    expect((await repository.get("profile-1"))?.content).toBe("later");
  });
  it("previews without importing and rejects an external file changed since review", async () => {
    const repo = new UserProfileRepository(root);
    await save(repo);
    await put(location(), { ...fixture(), content: "reviewed" });
    const preview = await repo.previewFile("profile-1");
    expect(preview.document.content).toBe("reviewed");
    expect((await repo.get("profile-1"))?.content).toBe("saved persona");
    await put(location(), { ...fixture(), content: "another edit" });
    await expect(
      repo.refreshFile({
        id: "profile-1",
        expectedRevision: 1,
        operationId: "review",
        expectedFileHash: preview.fileHash,
      })
    ).rejects.toMatchObject({ code: "USER_PROFILE_EXTERNAL_CHANGED" });
    expect((await repo.get("profile-1"))?.repositoryRevision).toBe(1);
    const next = await repo.previewFile("profile-1");
    const accepted = await repo.refreshFile({
      id: "profile-1",
      expectedRevision: 1,
      operationId: "accept",
      expectedFileHash: next.fileHash,
    });
    expect(accepted.profile?.content).toBe("another edit");
  });
  it("preserves an external restore of the exact previous file after a completed save", async () => {
    const repository = new UserProfileRepository(root);
    await save(repository);
    const file = path.join(root, location());
    const previous = await fs.readFile(file, "utf8");
    await save(repository, { ...fixture(), content: "new" }, 1);
    await repository.close();
    await fs.writeFile(file, previous);
    const restarted = new UserProfileRepository(root);
    expect((await restarted.list()).issues).toHaveLength(1);
    await expect(save(restarted, fixture(), 2)).rejects.toMatchObject({
      code: "USER_PROFILE_EXTERNAL_CHANGED",
    });
    expect(await fs.readFile(file, "utf8")).toBe(previous);
    await restarted.close();
  });
  it("repairs an interrupted projection without overwriting a later external edit", async () => {
    const repository = new UserProfileRepository(root);
    await save(repository);
    const original = fs.rename.bind(fs);
    vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      if (String(to).endsWith("profile.json"))
        throw Object.assign(Error("projection blocked"), { code: "EACCES" });
      return original(from, to);
    });
    const receipt = await save(
      repository,
      { ...fixture(), content: "accepted" },
      1,
      "accepted"
    );
    expect(receipt.revision).toBe(2);
    vi.restoreAllMocks();
    await new UserProfileRepository(root).list();
    expect(
      JSON.parse(await fs.readFile(path.join(root, location()), "utf8")).content
    ).toBe("accepted");
    await put(location(), { ...fixture(), content: "outside" });
    const state = await repository.list();
    expect(state.issues).toHaveLength(1);
    expect(
      JSON.parse(await fs.readFile(path.join(root, location()), "utf8")).content
    ).toBe("outside");
  });
  it("keeps valid profiles usable with a dangling selection until explicitly reselected", async () => {
    const repo = new UserProfileRepository(root);
    await save(repo);
    const file = "user-profile-manager/repository.json";
    const state = JSON.parse(await fs.readFile(path.join(root, file), "utf8"));
    state.globalProfileId = "actor-agent-missing";
    const raw = JSON.stringify(state);
    await put(file, raw);
    const snapshot = await repo.list();
    expect(snapshot).toMatchObject({
      globalProfileId: null,
      profiles: [{ id: "profile-1" }],
      issues: [{ code: "USER_PROFILE_SELECTION_MISSING" }],
    });
    expect(await repo.resolve()).toBeNull();
    expect((await repo.resolve("profile-1"))?.id).toBe("profile-1");
    expect(await fs.readFile(path.join(root, file), "utf8")).toBe(raw);
    await repo.selectGlobal({
      operationId: "reselect",
      globalProfileId: "profile-1",
      expectedRevision: snapshot.settingsRevision,
    });
    expect(await repo.list()).toMatchObject({
      globalProfileId: "profile-1",
      issues: [],
    });
    await put(file, { ...state, globalProfileId: 42 });
    await expect(repo.list()).rejects.toMatchObject({
      code: "USER_PROFILE_RECORD_CORRUPT",
    });
  });
  it("reports unreadable indexed details and recovers them explicitly while preserving corrupt authority", async () => {
    await put("user-profile-manager/user-profiles-index.json", {
      profiles: [{ id: "broken" }],
      globalProfileId: "broken",
    });
    await put(location("broken"), "{broken");
    const repository = new UserProfileRepository(root);
    expect((await repository.list()).issues).toHaveLength(1);
    await expect(save(repository, fixture("broken"))).rejects.toMatchObject({
      code: "USER_PROFILE_REVISION_CONFLICT",
    });
    await put(location("broken"), fixture("broken"));
    await repository.refreshFile({
      id: "broken",
      expectedRevision: 1,
      operationId: "repair",
    });
    expect((await repository.list()).issues).toEqual([]);
    await put("user-profile-manager/repository.json", "broken authority");
    await expect(repository.list()).rejects.toMatchObject({
      code: "USER_PROFILE_RECORD_CORRUPT",
    });
    expect(
      await fs.readFile(
        path.join(root, "user-profile-manager/repository.json"),
        "utf8"
      )
    ).toBe("broken authority");
  });
  it("updates usage without staling an open editor and preserves newer usage when that editor saves", async () => {
    const repository = new UserProfileRepository(root);
    await save(repository);
    const draft = (await repository.get("profile-1"))!;
    const used = await repository.markUsed({
      id: draft.id,
      operationId: "used",
    });
    const lastUsedAt = (await repository.get(draft.id))!.lastUsedAt;
    expect(used.revision).toBe(draft.repositoryRevision);
    await save(repository, { ...draft, content: "edited" });
    expect((await repository.get(draft.id))?.lastUsedAt).toBe(lastUsedAt);
    expect(
      await repository.markUsed({ id: draft.id, operationId: "used" })
    ).toEqual(used);
    expect((await repository.resolve(""))?.id).toBeUndefined();
  });
  it("rejects incomplete data and unsafe identifiers while allowing mounted private storage", async () => {
    const repository = new UserProfileRepository(root);
    await expect(
      save(repository, { ...fixture(), regexConfig: undefined })
    ).rejects.toThrow();
    for (const id of ["../escape", "CON", "alias.", "bad:stream"])
      await expect(repository.get(id)).rejects.toMatchObject({
        code: "INVALID_USER_PROFILE_ID",
      });
    const external = await fs.mkdtemp(
      path.join(os.tmpdir(), "aio-profile-outside-")
    );
    try {
      await fs.mkdir(path.join(root, "user-profile-manager"), {
        recursive: true,
      });
      await fs.symlink(
        external,
        path.join(root, "user-profile-manager/user-profiles"),
        "junction"
      );
      await expect(save(repository)).resolves.toMatchObject({ revision: 1 });
      expect(
        JSON.parse(
          await fs.readFile(
            path.join(external, "profile-1/profile.json"),
            "utf8"
          )
        )
      ).toMatchObject({ id: "profile-1" });
    } finally {
      await fs.rm(path.join(root, "user-profile-manager/user-profiles"), {
        force: true,
      });
      await fs.rm(external, { recursive: true, force: true });
    }
  });
  it("routes the public RPC without any renderer and drains accepted work on shutdown", async () => {
    const changed = vi.fn();
    const services = new BackendServices({
      root,
      publishUserProfilesChanged: changed,
    });
    try {
      const accepted = services.call("userProfiles.save", {
        profile: fixture(),
        expectedRevision: null,
        operationId: "rpc",
      });
      await services.shutdown();
      expect(await accepted).toMatchObject({ revision: 1 });
      expect(changed).toHaveBeenCalledTimes(1);
      await expect(
        services.call("userProfiles.list", null)
      ).rejects.toMatchObject({ code: "RUNTIME_STOPPED" });
      expect(
        await new UserProfileRepository(root).resolve("profile-1")
      ).toMatchObject({ content: "saved persona" });
    } finally {
      await services.shutdown();
    }
  });
});

it("bounds accumulated edit receipts, keeps usage retries in memory and retains only the original migration backup", async () => {
  const profile = fixture();
  const original = JSON.stringify(profile);
  const projection = await put(location(), original);
  const repository = new UserProfileRepository(root);
  const draft = (await repository.get(profile.id))!;
  const backups = path.join(
    root,
    "user-profile-manager/repository-backups/profile-1"
  );
  const before = await fs.readdir(backups);
  const authority = path.join(root, "user-profile-manager/repository.json");
  const record = JSON.parse(await fs.readFile(authority, "utf8"));
  record.operations = Object.fromEntries(
    Array.from({ length: 200 }, (_, index) => [
      "old-" + index,
      {
        fingerprint: "a".repeat(64),
        receipt: {
          id: profile.id,
          revision: 1,
          deleted: false,
          settingsRevision: 1,
          globalProfileId: null,
        },
      },
    ])
  );
  await fs.writeFile(authority, JSON.stringify(record));
  const receipt = await save(
    repository,
    { ...draft, content: "Edited" },
    draft.repositoryRevision,
    "1"
  );
  const afterSave = JSON.parse(await fs.readFile(authority, "utf8"));
  expect(Object.keys(afterSave.operations)).toHaveLength(64);
  const used = await repository.markUsed({
    id: profile.id,
    operationId: "usage",
  });
  expect(
    await repository.markUsed({ id: profile.id, operationId: "usage" })
  ).toEqual(used);
  expect(JSON.parse(await fs.readFile(authority, "utf8")).operations).toEqual(
    afterSave.operations
  );
  await fs.writeFile(
    projection,
    JSON.stringify({ ...profile, content: "External" })
  );
  const refreshed = await repository.refreshFile({
    id: profile.id,
    operationId: "refresh",
    expectedRevision: receipt.revision,
  });
  expect(refreshed.profile?.content).toBe("External");
  expect(await fs.readdir(backups)).toEqual(before);
  expect(await fs.readFile(path.join(backups, before[0]), "utf8")).toBe(
    original
  );
  await repository.close();
});
