// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, expect, it, vi } from "vitest";
import { defineComponent, h, ref } from "vue";
import { flushPromises, mount } from "@vue/test-utils";
import { cookieProfileStore } from "../core/cookie-profile-store";
import {
  useCookieCatalog,
  useCookieMutation,
  reloadCookieOperation,
} from "../composables/useCookieProfiles";
const mocks = vi.hoisted(() => ({ call: vi.fn(), listen: vi.fn() }));
vi.mock("@/services/background-js-runtime-bridge", () => ({
  backgroundJsRuntimeBridge: { call: mocks.call },
}));
vi.mock("@/platform/native/events", () => ({ listen: mocks.listen }));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ handle: vi.fn() }),
}));
vi.mock("element-plus", () => ({
  ElMessageBox: { confirm: vi.fn(async () => {}) },
}));
const draft = () => ({
  id: "identity-a",
  name: "Account",
  domain: "example.test",
  cookies: [
    {
      name: "sid",
      value: "fixture-old",
      domain: "example.test",
      path: "/account",
      httpOnly: true,
    },
  ],
  localStorage: { token: "fixture-storage" },
});
const saved = (revision = "a".repeat(64)) => ({
  profile: { ...draft(), isActive: true, createdAt: "", updatedAt: "" },
  revision,
  catalogRevision: "b".repeat(64),
  encrypted: true,
});
const receipt = (revision = "c".repeat(64)) => ({
  revision: "d".repeat(64),
  entities: [{ id: "identity-a", revision }],
});
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { resolve, promise };
}
beforeEach(() => {
  vi.resetAllMocks();
  mocks.listen.mockResolvedValue(vi.fn());
});
// Saved snapshot reads and editable commands remain usable through adapter/UI refactors.
it("reads the bound identity once, freezes editable input and keeps projection metadata out of exports", async () => {
  mocks.call.mockResolvedValue(saved());
  const profile = await cookieProfileStore.resolveProfileForUrl(
    "https://example.test",
    "identity-a"
  );
  expect(mocks.call.mock.calls).toEqual([
    [
      "distilleryCookies.match",
      { url: "https://example.test", id: "identity-a" },
    ],
  ]);
  const command = cookieProfileStore.saveCommand(profile!, profile!.revision);
  profile!.cookies[0].value = "later-draft";
  expect(command).toMatchObject({
    profile: {
      cookies: [{ value: "fixture-old" }],
      localStorage: { token: "fixture-storage" },
    },
    expectedRevision: "a".repeat(64),
  });
  mocks.call.mockResolvedValue(saved());
  expect(
    JSON.parse(await cookieProfileStore.exportAsJson("identity-a"))
  ).toEqual(saved().profile);
});
it("retries the frozen save and its original identity after an uncertain response", async () => {
  mocks.call
    .mockRejectedValueOnce(Error("Receipt unavailable"))
    .mockResolvedValueOnce(receipt());
  const accepted = vi.fn(),
    actions = useCookieMutation(accepted);
  const command = cookieProfileStore.saveCommand(draft(), null);
  expect(await actions.run(command)).toBe(false);
  if (command.type === "save") command.profile.cookies[0].value = "new draft";
  expect(
    await actions.run(
      cookieProfileStore.saveCommand({ ...draft(), id: "other" }, null)
    )
  ).toBe(false);
  expect(await actions.retry()).toBe(true);
  expect(mocks.call.mock.calls[0]).toEqual(mocks.call.mock.calls[1]);
  expect(accepted).toHaveBeenCalledTimes(1);
  expect(accepted.mock.calls[0][0].profile.cookies[0].value).toBe(
    "fixture-old"
  );
});
it("resumes the original activation after capture saved successfully and activation receipt was lost", async () => {
  mocks.call
    .mockResolvedValueOnce(receipt())
    .mockRejectedValueOnce(Error("Activation receipt unavailable"))
    .mockResolvedValueOnce(receipt("e".repeat(64)));
  const accepted = vi.fn(),
    actions = useCookieMutation(accepted);
  expect(
    await actions.run(cookieProfileStore.saveCommand(draft(), null), true)
  ).toBe(false);
  const activation = structuredClone(mocks.call.mock.calls[1][1]);
  expect(activation).toMatchObject({
    type: "activate",
    active: true,
    id: "identity-a",
    expectedRevision: "d".repeat(64),
  });
  expect(await actions.retry()).toBe(true);
  expect(mocks.call.mock.calls[2][1]).toEqual(activation);
  expect(
    mocks.call.mock.calls.filter((call) => call[1].type === "save")
  ).toHaveLength(1);
  expect(accepted.mock.calls[0][0].type).toBe("save");
});
it("captures cookies against the original saved version while preserving cookie attributes and LocalStorage", async () => {
  mocks.call.mockResolvedValue(saved());
  const prepared = await cookieProfileStore.captureCommand(
    "sid=fixture-new; fresh=value",
    "example.test/"
  );
  expect(mocks.call).toHaveBeenLastCalledWith("distilleryCookies.match", {
    url: "https://example.test/",
  });
  expect(prepared.activate).toBe(false);
  expect(prepared.command).toMatchObject({
    expectedRevision: "a".repeat(64),
    profile: {
      localStorage: { token: "fixture-storage" },
      cookies: [
        { name: "sid", value: "fixture-new", path: "/account", httpOnly: true },
        { name: "fresh", value: "value" },
      ],
    },
  });
  const imported = cookieProfileStore.importCommand(
    [{ name: "Imported", domain: "example.test", cookies: [] }],
    "b".repeat(64)
  );
  expect(imported).toMatchObject({
    type: "import",
    expectedRevision: "b".repeat(64),
    profiles: [{ id: expect.any(String) }],
  });
});
it("ignores an earlier URL read and releases invalidation observation on unmount", async () => {
  const older = deferred<unknown>(),
    newer = deferred<unknown>();
  mocks.call
    .mockReturnValueOnce(older.promise)
    .mockReturnValueOnce(newer.promise);
  const stop = vi.fn();
  mocks.listen.mockResolvedValue(stop);
  const url = ref("https://old.test");
  let catalog!: ReturnType<typeof useCookieCatalog>;
  const view = mount(
    defineComponent({
      setup() {
        catalog = useCookieCatalog(() => url.value);
        return () => h("div");
      },
    })
  );
  await flushPromises();
  url.value = "https://new.test";
  await flushPromises();
  const snapshot = (name: string) => ({
    items: [{ ...saved(), profile: { ...saved().profile, name } }],
    revision: "f".repeat(64),
    encrypted: true,
  });
  newer.resolve(snapshot("New page"));
  await flushPromises();
  older.resolve(snapshot("Old page"));
  await flushPromises();
  expect(catalog.profiles.value.map((p) => p.name)).toEqual(["New page"]);
  view.unmount();
  expect(stop).toHaveBeenCalledOnce();
});

// A slow reload started before another save must never clear that new uncertain operation.
it("retains a new uncertain command when an earlier reload finishes", async () => {
  const read = deferred<void>();
  mocks.call.mockRejectedValue(Error("Receipt unavailable"));
  const actions = useCookieMutation();
  const reload = reloadCookieOperation(actions, () => read.promise);
  await actions.run(cookieProfileStore.saveCommand(draft(), null));
  const pending = actions.pending.value;
  read.resolve();
  await reload;
  expect(actions.pending.value).toEqual(pending);
  expect(actions.pending.value).not.toBeNull();
});
