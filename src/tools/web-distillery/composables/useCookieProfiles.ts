// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from "vue";
import { ElMessageBox } from "element-plus";
import { listen } from "@/platform/native/events";
import { activeCookieProfile } from "@/shared/web-distillery/cookie-match";
import type {
  CookieMutation,
  CookieReceipt,
} from "@/shared/web-distillery/cookie-profiles";
import {
  cookieProfileStore,
  type CookieProjection,
} from "../core/cookie-profile-store";
import { createModuleErrorHandler } from "@/utils/errorHandler";
const errors = createModuleErrorHandler("web-distillery/cookie-projection");
function message(cause: unknown) {
  errors.handle(cause, { showToUser: false });
  return cause instanceof Error
    ? cause.message
    : "身份数据暂时无法读取或保存，请重试";
}
const fullUrl = (url: string) =>
  /^https?:\/\//i.test(url) ? url : `https://${url}`;
/** Invalidation refreshes saved rows; consumers keep editing drafts separately. */
export function useCookieCatalog(source?: () => string) {
  const profiles = shallowRef<CookieProjection[]>([]);
  const revision = ref<string | null>(null);
  const encrypted = ref<boolean | null>(null);
  const loading = ref(false);
  const error = ref("");
  let epoch = 0,
    live = false;
  let stop: (() => void) | undefined;
  async function refresh() {
    const read = ++epoch;
    const url = source?.();
    loading.value = true;
    try {
      if (url === "") {
        profiles.value = [];
        revision.value = null;
        encrypted.value = null;
      } else {
        const saved = await cookieProfileStore.list(
          url === undefined ? undefined : fullUrl(url)
        );
        if (read !== epoch) return;
        profiles.value = saved.profiles;
        revision.value = saved.revision;
        encrypted.value = saved.encrypted;
      }
      if (read === epoch) error.value = "";
    } catch (cause) {
      if (read === epoch) error.value = message(cause);
      throw cause;
    } finally {
      if (read === epoch) loading.value = false;
    }
  }
  if (source)
    watch(source, () => {
      epoch++;
      profiles.value = [];
      revision.value = null;
      if (live) void refresh().catch(() => {});
    });
  onMounted(async () => {
    live = true;
    try {
      const unsubscribe = await listen("distillery-cookies://changed", () => {
        void refresh().catch(() => {});
      });
      if (!live) {
        unsubscribe();
        return;
      }
      stop = unsubscribe;
    } catch (cause) {
      error.value = message(cause);
    }
    if (live) void refresh().catch(() => {});
  });
  onUnmounted(() => {
    live = false;
    epoch++;
    stop?.();
  });
  const active = computed(() => {
    if (!source?.()) return null;
    const selected = activeCookieProfile(profiles.value, fullUrl(source()));
    return profiles.value.find((p) => p.id === selected?.id) ?? null;
  });
  return { profiles, revision, encrypted, loading, error, active, refresh };
}
/** Frozen uncertain commands are retried verbatim, including the second step of capture+activate. */
export function useCookieMutation(
  onSaved?: (
    original: CookieMutation,
    receipt: CookieReceipt
  ) => void | Promise<void>
) {
  const pending = shallowRef<CookieMutation | null>(null);
  const busy = ref(false);
  const error = ref("");
  let original: CookieMutation | null = null;
  let activation: { id: string; operationId: string } | null = null;
  async function retry() {
    if (busy.value || !pending.value) return false;
    busy.value = true;
    try {
      let receipt = await cookieProfileStore.mutate(pending.value);
      if (activation) {
        pending.value = {
          type: "activate",
          active: true,
          ...activation,
          expectedRevision: receipt.revision,
        };
        activation = null;
        receipt = await cookieProfileStore.mutate(pending.value);
      }
      const accepted = original!;
      pending.value = null;
      original = null;
      error.value = "";
      await onSaved?.(accepted, receipt);
      return true;
    } catch (cause) {
      error.value = message(cause);
      return false;
    } finally {
      busy.value = false;
    }
  }
  function run(command: CookieMutation, activate = false) {
    if (busy.value || pending.value) return Promise.resolve(false);
    original = JSON.parse(JSON.stringify(command)) as CookieMutation;
    pending.value = original;
    activation =
      activate && original.type === "save"
        ? { id: original.profile.id, operationId: crypto.randomUUID() }
        : null;
    return retry();
  }
  function discard() {
    if (busy.value) return;
    pending.value = null;
    original = null;
    activation = null;
    error.value = "";
  }
  return { pending, busy, error, run, retry, discard };
}

export async function reloadCookieOperation(
  actions: ReturnType<typeof useCookieMutation>,
  refresh: () => Promise<unknown>
) {
  if (actions.busy.value) return;
  const before = actions.pending.value;
  if (before) {
    try {
      await ElMessageBox.confirm(
        "重新加载会放下待确认操作，并读取已保存的身份，是否继续？",
        "重新加载身份",
        {
          lockScroll: false,
          confirmButtonText: "重新加载",
          cancelButtonText: "保留操作",
        }
      );
    } catch {
      return;
    }
  }
  try {
    await refresh();
    if (actions.pending.value === before && !actions.busy.value)
      actions.discard();
  } catch {
    /* The projection exposes the read error. */
  }
}
