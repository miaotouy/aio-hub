// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { DistilleryCookieRepository } from "./cookie-profiles";
import { BackendServices } from "../services";
import { ToolRuntimeError } from "../tools/types";
import type {
  CookieMutation,
  CookieProfileInput,
} from "../../shared/web-distillery/cookie-profiles";
let root: string, repository: DistilleryCookieRepository, nonce: number;
const owners: DistilleryCookieRepository[] = [];
const changed = vi.fn();
const cryptoPort = {
  encrypt: vi.fn(
    async (values: string[], _signal?: AbortSignal, _existingKey?: boolean) =>
      values.map(
        (value) =>
          "enc:" +
          Buffer.from(JSON.stringify([++nonce, value])).toString("base64")
      )
  ),
  decrypt: vi.fn(async (values: string[]) =>
    values.map((value) => {
      if (value.startsWith("plain:")) return value.slice(6);
      if (!value.startsWith("enc:")) return value;
      try {
        const [_, plain] = JSON.parse(
          Buffer.from(value.slice(4), "base64").toString()
        );
        if (typeof plain !== "string") throw Error();
        return plain;
      } catch {
        throw new ToolRuntimeError(
          "DISTILLERY_CRYPTO_FAILED",
          "凭证服务不可用"
        );
      }
    })
  ),
  shutdown: vi.fn(async () => {}),
};
const make = () => {
  const owner = new DistilleryCookieRepository(root, changed, cryptoPort);
  owners.push(owner);
  return owner;
};
const draft = (
  id = "identity-a",
  domain = "example.test"
): CookieProfileInput => ({
  id,
  name: id,
  domain,
  cookies: [{ name: "session", value: "fixture-secret", domain, path: "/" }],
  localStorage: { token: "fixture-storage" },
});
const save = (
  profile = draft(),
  expectedRevision: string | null = null
): CookieMutation => ({
  type: "save",
  operationId: crypto.randomUUID(),
  expectedRevision,
  profile,
});
const file = () => path.join(root, "web-distillery/cookie-profiles.json");
const stored = async () => JSON.parse(await fs.readFile(file(), "utf8"));
const write = async (value: unknown) => {
  await fs.mkdir(path.dirname(file()), { recursive: true });
  await fs.writeFile(file(), JSON.stringify(value));
};
const activate = async (id: string, active = true, revision?: string) =>
  repository.mutate({
    type: "activate",
    operationId: crypto.randomUUID(),
    expectedRevision: revision ?? (await repository.list()).revision,
    id,
    active,
  });
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-distillery-cookies-"));
  vi.clearAllMocks();
  nonce = 0;
  repository = make();
});
afterEach(async () => {
  await Promise.all(owners.splice(0).map((owner) => owner.shutdown()));
  await fs.rm(root, { recursive: true, force: true });
});
// Legacy bytes and unknown fields survive migration; saving one encrypted record must not rewrite another.
it("encrypts saved values and preserves legacy future fields and untouched encrypted rows", async () => {
  const first = {
    ...draft(),
    isActive: true,
    future: { preserve: true },
    cookies: [{ ...draft().cookies[0], futureCookie: 7 }],
  };
  const second = { ...draft("identity-b"), id: undefined, future: "keep" };
  const raw =
    "\uFEFF" +
    JSON.stringify({
      profiles: [first, second],
      encrypted: false,
      future: { format: "keep" },
    });
  await fs.mkdir(path.dirname(file()));
  await fs.writeFile(file(), raw);
  const initial = await repository.list();
  expect(await fs.readFile(file(), "utf8")).toBe(raw);
  expect(initial.items[1].profile.id).toMatch(/^legacy-/);
  changed.mockImplementationOnce(() => {
    throw Error("observer gone");
  });
  const receipt = await repository.mutate(
    save({ ...draft(), name: "Edited" }, initial.items[0].revision)
  );
  const document = await stored();
  expect(document).toMatchObject({
    encrypted: true,
    future: { format: "keep" },
    profiles: [
      { future: { preserve: true }, cookies: [{ futureCookie: 7 }] },
      { future: "keep" },
    ],
  });
  expect(document.profiles[0].cookies[0].value).toMatch(/^enc:/);
  expect(
    (await repository.list()).items
      .filter((item) => item.profile.isActive)
      .map((item) => item.profile.id)
  ).toEqual(["identity-a"]);
  expect(document.profiles[1].id).toBe(initial.items[1].profile.id);
  expect((await repository.get("identity-a"))?.profile.cookies[0].value).toBe(
    "fixture-secret"
  );
  expect(receipt.entities[0].revision).toBe(
    (await repository.get("identity-a"))?.revision
  );
  const untouched = document.profiles[1];
  await repository.mutate(
    save({ ...draft(), name: "Again" }, receipt.entities[0].revision)
  );
  expect((await stored()).profiles[1]).toEqual(untouched);
  expect(
    cryptoPort.encrypt.mock.calls[cryptoPort.encrypt.mock.calls.length - 1]?.[2]
  ).toBe(true);
  expect(changed.mock.calls).toEqual([[], []]);
  if (process.platform !== "win32")
    expect((await fs.stat(file())).mode & 0o777).toBe(0o600);
});
// Mixed legacy prefixes decode only when the document says encrypted; failed crypto never produces a new file.
it("preserves ciphertext on failed reads and saves, including an existing key becoming unavailable", async () => {
  await write({
    profiles: [
      {
        ...draft(),
        cookies: [
          { ...draft().cookies[0], value: "plain:" },
          { ...draft().cookies[0], name: "legacy", value: "old" },
        ],
      },
    ],
    encrypted: true,
  });
  expect(
    (await repository.get("identity-a"))?.profile.cookies.map(
      (cookie) => cookie.value
    )
  ).toEqual(["", "old"]);
  const current = (await repository.get("identity-a"))!,
    raw = await fs.readFile(file(), "utf8");
  cryptoPort.encrypt.mockRejectedValueOnce(
    new ToolRuntimeError("DISTILLERY_CRYPTO_FAILED", "凭证服务不可用")
  );
  await expect(
    repository.mutate(save(draft(), current.revision))
  ).rejects.toMatchObject({ code: "DISTILLERY_CRYPTO_FAILED" });
  expect(await fs.readFile(file(), "utf8")).toBe(raw);
  await write({ profiles: [{ ...draft(), cookies: [] }], encrypted: true });
  const empty = (await repository.get("identity-a"))!;
  await repository.mutate(save(draft(), empty.revision));
  expect(
    cryptoPort.encrypt.mock.calls[cryptoPort.encrypt.mock.calls.length - 1]?.[2]
  ).toBe(false);
  await write({
    profiles: [
      {
        ...draft(),
        cookies: [{ ...draft().cookies[0], value: "enc:damaged" }],
      },
    ],
    encrypted: true,
  });
  const broken = await fs.readFile(file(), "utf8");
  await expect(repository.list()).rejects.toMatchObject({
    code: "DISTILLERY_CRYPTO_FAILED",
  });
  const calls = cryptoPort.encrypt.mock.calls.length;
  await expect(repository.mutate(save(draft("new")))).rejects.toMatchObject({
    code: "DISTILLERY_CRYPTO_FAILED",
  });
  expect(cryptoPort.encrypt).toHaveBeenCalledTimes(calls);
  expect(await fs.readFile(file(), "utf8")).toBe(broken);
  await write({
    profiles: [
      {
        ...draft(),
        cookies: [{ ...draft().cookies[0], value: "plain:literal" }],
      },
    ],
    encrypted: false,
  });
  expect((await repository.get("identity-a"))?.profile.cookies[0].value).toBe(
    "plain:literal"
  );
});
// Content revisions protect edits; bounded retry identities belong to the live owner.
it("keeps content revisions stable when identical cookies are re-encrypted", async () => {
  await repository.mutate(save());
  const before = (await repository.get("identity-a"))!;
  const oldCipher = (await stored()).profiles[0].cookies[0].value;
  const result = await repository.mutate(save(draft(), before.revision));
  expect((await stored()).profiles[0].cookies[0].value).not.toBe(oldCipher);
  expect(result.entities[0].revision).toBe(before.revision);
  expect((await repository.get("identity-a"))?.revision).toBe(before.revision);
});
it("rejects competing saves and deduplicates live retries while reopened owners reject stale edits", async () => {
  const create = save();
  const first = await repository.mutate(create);
  await repository.mutate(save(draft("identity-b")));
  const snapshot = (await repository.get("identity-a"))!;
  const edit = save({ ...draft(), name: "Winner" }, snapshot.revision);
  const parallel = await Promise.allSettled([
    repository.mutate(edit),
    repository.mutate(save({ ...draft(), name: "Loser" }, snapshot.revision)),
  ]);
  expect(parallel.filter((item) => item.status === "fulfilled")).toHaveLength(
    1
  );
  expect(parallel.find((item) => item.status === "rejected")).toMatchObject({
    reason: { code: "DISTILLERY_COOKIES_CONFLICT" },
  });
  const accepted = await repository.mutate(edit);
  const deleting: CookieMutation = {
    type: "delete",
    operationId: crypto.randomUUID(),
    expectedRevision: accepted.entities[0].revision,
    id: "identity-a",
  };
  const deleted = await repository.mutate(deleting);
  expect(deleted.entities).toEqual([{ id: "identity-a", revision: null }]);
  await repository.mutate(save({ ...draft(), name: "Recreated" }));
  expect(await repository.mutate(create)).toEqual(first);
  expect(await repository.mutate(edit)).toEqual(accepted);
  expect(await repository.mutate(deleting)).toEqual(deleted);
  await expect(
    repository.mutate({ ...create, profile: { ...draft(), name: "Different" } })
  ).rejects.toMatchObject({ code: "DISTILLERY_COOKIES_OPERATION_CONFLICT" });
  await repository.shutdown();
  repository = make();
  for (const input of [create, edit, deleting])
    await expect(repository.mutate(input)).rejects.toMatchObject({
      code: "DISTILLERY_COOKIES_CONFLICT",
    });
  expect((await repository.get("identity-a"))?.profile.name).toBe("Recreated");
});
it("serializes explicit activation choices, keeps usage outside edit revisions and resolves saved bindings and domain precedence", async () => {
  for (const input of [
    draft(),
    draft("identity-b"),
    draft("local", "127.0.0.1:6565"),
    draft("host", "127.0.0.1"),
  ])
    await repository.mutate(save(input));
  const oldCatalog = (await repository.list()).revision;
  await activate("identity-a");
  await expect(activate("identity-b", true, oldCatalog)).rejects.toMatchObject({
    code: "DISTILLERY_COOKIES_CONFLICT",
  });
  await activate("identity-b");
  expect(
    (await repository.list()).items
      .filter((item) => item.profile.isActive)
      .map((item) => item.profile.id)
  ).toEqual(["identity-b"]);
  const before = (await repository.get("identity-b"))!,
    revision = (await repository.list()).revision;
  await repository.touch("identity-b");
  expect((await repository.get("identity-b"))?.revision).toBe(before.revision);
  expect((await repository.list()).revision).toBe(revision);
  expect((await repository.get("identity-b"))?.profile.lastUsedAt).toBeTruthy();
  expect(
    (await repository.match("https://sub.example.test/article"))?.profile.id
  ).toBe("identity-b");
  expect(
    (await repository.match("https://sub.example.test/article", "identity-a"))
      ?.profile.id
  ).toBe("identity-a");
  await activate("host");
  await activate("local");
  expect((await repository.match("http://127.0.0.1:6565/"))?.profile.id).toBe(
    "local"
  );
  expect((await repository.match("http://127.0.0.1:7777/"))?.profile.id).toBe(
    "host"
  );
  await repository.mutate(
    save({ ...draft("identity-b"), domain: "other.test" }, before.revision)
  );
  expect((await repository.get("identity-b"))?.profile.isActive).toBe(false);
});
it("imports atomically at catalog revision and allows updating existing identities at capacity", async () => {
  const initial = await repository.list();
  const importing: CookieMutation = {
    type: "import",
    operationId: crypto.randomUUID(),
    expectedRevision: initial.revision,
    profiles: Array.from({ length: 100 }, (_, index) => ({
      ...draft("identity-" + index),
      cookies: [],
    })),
  };
  await repository.mutate(importing);
  const current = await repository.list();
  expect(current.items).toHaveLength(100);
  const replacement: CookieMutation = {
    ...importing,
    operationId: crypto.randomUUID(),
    expectedRevision: current.revision,
    profiles: [{ ...draft("identity-0"), name: "Replaced", cookies: [] }],
  };
  const accepted = await repository.mutate(replacement);
  expect((await repository.get("identity-0"))?.profile.name).toBe("Replaced");
  const raw = await fs.readFile(file(), "utf8");
  await expect(
    repository.mutate({
      ...replacement,
      operationId: crypto.randomUUID(),
      expectedRevision: accepted.revision,
      profiles: [draft("extra")],
    })
  ).rejects.toMatchObject({ code: "DISTILLERY_COOKIES_LIMIT" });
  await expect(
    repository.mutate({
      ...replacement,
      operationId: crypto.randomUUID(),
      expectedRevision: accepted.revision,
      profiles: [
        draft("identity-0"),
        { ...draft("identity-1"), cookies: [{ name: "bad", value: 2 }] },
      ],
    })
  ).rejects.toMatchObject({ code: "DISTILLERY_COOKIES_INVALID" });
  expect(await fs.readFile(file(), "utf8")).toBe(raw);
  expect(await repository.mutate(importing)).toEqual({
    revision: expect.any(String),
    entities: expect.any(Array),
  });
});
it("preserves damaged and oversized documents and supports a mounted data directory", async () => {
  await fs.mkdir(path.dirname(file()));
  for (const content of [
    "{damaged",
    " ".repeat(4 * 1024 ** 2 + 1),
    JSON.stringify({ encrypted: true, profiles: [draft(), draft()] }),
  ]) {
    await fs.writeFile(file(), content);
    await expect(repository.list()).rejects.toMatchObject({
      code: "DISTILLERY_COOKIES_INVALID",
    });
    await expect(repository.mutate(save())).rejects.toMatchObject({
      code: "DISTILLERY_COOKIES_INVALID",
    });
    expect(await fs.readFile(file(), "utf8")).toBe(content);
  }
  await fs.rm(path.dirname(file()), { recursive: true });
  const outside = path.join(root, "outside");
  await fs.mkdir(outside);
  await fs.symlink(
    outside,
    path.join(root, "web-distillery"),
    process.platform === "win32" ? "junction" : "dir"
  );
  expect((await repository.list()).items).toEqual([]);
  await repository.mutate(save());
  expect(
    JSON.parse(
      await fs.readFile(path.join(outside, "cookie-profiles.json"), "utf8")
    ).profiles[0].id
  ).toBe("identity-a");
});
it("serves direct identity RPCs without durable tool records and closes admission on shutdown", async () => {
  const backend = new BackendServices({ root });
  try {
    await backend.call(
      "distilleryCookies.mutate",
      save({ ...draft(), cookies: [] })
    );
    const catalog = (await backend.call("distilleryCookies.list", null)) as {
      revision: string;
    };
    await backend.call("distilleryCookies.mutate", {
      type: "activate",
      operationId: crypto.randomUUID(),
      expectedRevision: catalog.revision,
      id: "identity-a",
      active: true,
    });
    expect(
      await backend.call("distilleryCookies.match", {
        url: "https://example.test",
      })
    ).toMatchObject({ profile: { id: "identity-a", isActive: true } });
    await backend.call("distilleryCookies.touch", { id: "identity-a" });
    await expect(
      backend.call("distilleryCookies.get", {
        id: "identity-a",
        secret: "extra",
      })
    ).rejects.toMatchObject({ code: "DISTILLERY_COOKIES_INVALID" });
    expect(await backend.call("tools.listTasks", null)).toEqual([]);
  } finally {
    await backend.shutdown();
  }
  await repository.shutdown();
  await expect(repository.list()).rejects.toMatchObject({
    code: "DISTILLERY_COOKIES_STOPPED",
  });
});
