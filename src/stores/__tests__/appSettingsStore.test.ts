// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { appSettingsManager, defaultAppSettings } from "@/utils/appSettings";
import type { AppSettings } from "@/utils/appSettings";
import { useAppSettingsStore } from "../appSettingsStore";

beforeEach(() => {
  setActivePinia(createPinia());
});

it("shares concurrent startup loads and permits a later explicit reload", async () => {
  let finish!: (settings: AppSettings) => void;
  const load = vi.spyOn(appSettingsManager, "load").mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  try {
    const store = useAppSettingsStore();
    const first = store.load();
    const second = store.load();
    expect(load).toHaveBeenCalledTimes(1);
    expect(store.isLoaded).toBe(false);
    const settings = { ...defaultAppSettings, theme: "dark" as const };
    finish(settings);
    await expect(Promise.all([first, second])).resolves.toEqual([
      settings,
      settings,
    ]);
    expect(store.isLoaded).toBe(true);
    expect(store.theme).toBe("dark");
    load.mockResolvedValueOnce({ ...settings, theme: "light" });
    await store.load();
    expect(load).toHaveBeenCalledTimes(2);
    expect(store.theme).toBe("light");
  } finally {
    load.mockRestore();
  }
});

it("allows retry after a failed startup load", async () => {
  const load = vi
    .spyOn(appSettingsManager, "load")
    .mockRejectedValueOnce(new Error("storage unavailable"))
    .mockResolvedValueOnce(defaultAppSettings);
  try {
    const store = useAppSettingsStore();
    await expect(store.load()).rejects.toThrow("storage unavailable");
    expect(store.isLoaded).toBe(false);
    await store.load();
    expect(store.isLoaded).toBe(true);
    expect(load).toHaveBeenCalledTimes(2);
  } finally {
    load.mockRestore();
  }
});

it("persists the latest proxy when an earlier debounced save is still writing", async () => {
  vi.useFakeTimers();
  const store = useAppSettingsStore();
  let finishEarlier!: () => void;
  let persisted: AppSettings | undefined;
  const save = vi
    .spyOn(appSettingsManager, "save")
    .mockImplementationOnce(
      (snapshot) =>
        new Promise<void>((resolve) => {
          finishEarlier = () => {
            persisted = snapshot;
            resolve();
          };
        })
    )
    .mockImplementation(async (snapshot) => {
      persisted = snapshot;
    });
  try {
    store.update({ proxy: { mode: "system", customUrl: "" } });
    await vi.advanceTimersByTimeAsync(300);
    store.update({
      proxy: { mode: "custom", customUrl: "http://127.0.0.1:7890" },
    });
    const custom = store.saveNow();
    store.update({ proxy: { mode: "none", customUrl: "" } });
    const direct = store.saveNow();
    await vi.advanceTimersByTimeAsync(300);
    finishEarlier();
    await Promise.all([custom, direct]);
    expect(persisted?.proxy).toEqual(store.settings.proxy);
    expect(persisted?.proxy?.mode).toBe("none");
  } finally {
    save.mockRestore();
    vi.useRealTimers();
  }
});

it("imports ordered legacy shortcuts once, retaining the source on save failure and respecting an explicit empty selection", async () => {
  const key = "app-pinned-quick-access";
  const store = useAppSettingsStore();
  const saved = JSON.stringify(["/second", "/first", null, "/second"]);
  const save = vi
    .spyOn(appSettingsManager, "save")
    .mockRejectedValueOnce(new Error("disk full"))
    .mockResolvedValue(undefined);
  try {
    localStorage.setItem(key, saved);
    await expect(store.migrateHomeTiles()).rejects.toThrow("disk full");
    expect(localStorage.getItem(key)).toBe(saved);
    await store.migrateHomeTiles();
    expect(store.settings.homeTiles).toEqual([
      { path: "/second" },
      { path: "/first" },
    ]);
    expect(localStorage.getItem(key)).toBeNull();
    await store.saveNow({ homeTiles: [] });
    localStorage.setItem(key, saved);
    await store.migrateHomeTiles();
    expect(store.settings.homeTiles).toEqual([]);
  } finally {
    save.mockRestore();
    localStorage.removeItem(key);
  }
});
