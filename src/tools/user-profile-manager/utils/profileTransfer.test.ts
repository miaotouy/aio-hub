// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ImageLibraries } from "@/backend/agents/image-libraries";
import {
  profileLibrary,
  type LibraryAddition,
  type LibraryEdit,
} from "@/shared/agents/library";
import type { UserProfile } from "@/shared/user-profiles/types";
import { getImageLibrary, addMaterial } from "@/services/imageLibrary";
import { bundleFormat, BundleError, parseBundle } from "./profileBundle";
import { getProfileStorageSubdirectory } from "./profileAssetUtils";
import { exportProfile, importProfile } from "./profileTransfer";

// Bridge the renderer to the real on-disk catalog, including its content deduplication.
let root: string, library: ImageLibraries, profile: UserProfile;
vi.mock("@/utils/appPath", () => ({ getAppConfigDir: () => root }));
vi.mock("@/platform/native/path", () => import("node:path"));
vi.mock("@/platform/native/core", () => ({ convertFileSrc: (p: string) => p }));
vi.mock("@/platform/native/fs", () => import("node:fs/promises"));
vi.mock("@/platform", () => ({ invoke: vi.fn() }));
vi.mock("@/services/backend-tools-client", () => ({
  backendToolsClient: {
    query: (_: string, _method: string, { id }: { id: string }) =>
      library.get(id),
  },
}));
vi.mock("@/tools/agent-manager/services/agentPrivateAssetClient", () => ({
  withAssetSource: async (
    blob: Blob,
    consume: (value: { bytes: Buffer }) => Promise<unknown>
  ) => {
    const reader = new FileReader();
    const bytes = await new Promise<Buffer>((resolve, reject) => {
      reader.onload = () =>
        resolve(new Uint8Array(reader.result as ArrayBuffer) as Buffer);
      reader.onerror = () => reject(reader.error);
      reader.readAsArrayBuffer(blob);
    });
    return consume({ bytes });
  },
  executeAgentTask: (
    _: string,
    _method: string,
    args: {
      id: string;
      change: LibraryEdit | LibraryAddition;
      source?: { bytes: Buffer };
    }
  ) => library.edit(args.id, args.change, "test", args.source?.bytes),
}));
const owner = { kind: "profile", id: "copy" } as const;
const id = profileLibrary(owner.id);
const data =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const store = {
  createProfile: async () => owner.id,
  getProfileById: () => profile,
  saveProfileDraft: async (p: UserProfile) => {
    profile = p;
  },
} as unknown as Parameters<typeof importProfile>[1];
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-profile-roundtrip-"));
  profile = {
    id: owner.id,
    name: "test",
    content: "draft",
    enabled: false,
    createdAt: "2026-01-01",
  };
  type Repos = ConstructorParameters<typeof ImageLibraries>;
  library = new ImageLibraries(
    root,
    {
      reserveLibraryCodes: (m: Map<string, string>) => m.set(id, "copycode"),
    } as unknown as Repos[1],
    { get: async () => profile } as unknown as Repos[2]
  );
});
afterEach(async () => {
  await library.close();
  await fs.rm(root, { recursive: true, force: true });
});

it("round-trips identical bytes as separate entries with their own covers and portrait", async () => {
  const groups = ["おはよう", "default"];
  const input = await parseBundle(
    new TextEncoder().encode(
      JSON.stringify({
        format: bundleFormat,
        name: "test",
        content: "draft",
        groups: [{ id: groups[0], name: groups[0] }],
        icon: "/model-icons/vcpchat.png",
        images: groups.map((group) => ({
          group,
          name: "动作/挥手",
          description: group,
          data,
        })),
        packs: groups.map((group, cover) => ({ group, name: group, cover })),
        portrait: 1,
      })
    )
  );
  await importProfile(input, store);
  const { items } = await getImageLibrary(owner);
  expect(items).toHaveLength(2);
  expect(items.map((item) => item.handle)).toEqual(["动作/挥手", "动作/挥手"]);
  expect(items[0].path).not.toBe(items[1].path);
  expect(items[0].entryId).not.toBe(items[1].entryId);
  expect(profile.stickerPacks?.map((p) => p.coverEntryId)).toEqual(
    items.map((i) => i.entryId)
  );
  expect(profile.portraitEntryId).toBe(items[1].entryId);
  const copy = await parseBundle(await exportProfile(profile));
  expect(copy.images).toEqual(input.images);
  expect(copy.packs).toEqual(input.packs);
  expect(copy.portrait).toBe(1);
  expect(copy.icon).toBe("/model-icons/vcpchat.png");
  expect(copy.images.map((item) => item.group)).toEqual(groups);
  await addMaterial(owner, "ordinary", input.images[0].bytes, "default");
  expect((await getImageLibrary(owner)).items).toHaveLength(2);
});

it("uses the first remaining image when a cover moves, or no cover when the group empties", async () => {
  await library.edit(id, { action: "createGroup", group: "B" }, "test");
  const pixel = Buffer.from(data, "base64");
  const a = await addMaterial(owner, "first", pixel, "B");
  const b = await addMaterial(
    owner,
    "second",
    Buffer.concat([pixel, Buffer.from([1])]),
    "B"
  );
  const { groups } = await getImageLibrary(owner);
  profile.stickerPacks = [
    {
      libraryId: id,
      groupUid: groups[0].uid,
      name: "B",
      coverEntryId: a.entryId,
    },
  ];
  const move = (entryId: string) =>
    library.edit(
      id,
      { action: "move", entryIds: [entryId], group: "default" },
      "test"
    );
  await move(a.entryId!);
  const copy = await parseBundle(await exportProfile(profile));
  expect(copy.packs[0].cover).toBe(1);
  expect(copy.images[1].name).toBe("second");
  await move(b.entryId!);
  const empty = await parseBundle(await exportProfile(profile));
  expect(empty.packs).toHaveLength(1);
  expect(empty.packs[0].cover).toBeUndefined();
});

it("exports the original bytes of local avatars with Chinese names and spaces", async () => {
  const directory = path.join(root, getProfileStorageSubdirectory(owner.id));
  await fs.mkdir(directory, { recursive: true });
  const bytes = Buffer.from(data, "base64");
  for (const icon of [
    "avatar-1.png",
    "头像.png",
    "头像 1.png",
    "avatar copy.png",
  ]) {
    await fs.writeFile(path.join(directory, icon), bytes);
    const bundle = await parseBundle(await exportProfile({ ...profile, icon }));
    expect(bundle.avatar?.bytes).toEqual(new Uint8Array(bytes));
  }
});

it("rejects avatar references outside the local image filename format", async () => {
  for (const icon of [
    "../头像.png",
    "..\\头像.png",
    "C:\\头像.png",
    "appdata://test/头像.png",
    "头像.png:other.png",
    "头像.txt",
  ]) {
    await expect(exportProfile({ ...profile, icon })).rejects.toBeInstanceOf(
      BundleError
    );
  }
});
