// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import {
  computed,
  inject,
  provide,
  shallowRef,
  watch,
  type InjectionKey,
  type ShallowRef,
} from "vue";
import type { ShellPalette } from "@/shared/windowShell";
import { usePageActivity } from "./usePageActivity";

type ShellSource = () => ShellPalette | undefined;
const shellKey: InjectionKey<ShallowRef<ShellSource | undefined>> =
  Symbol("window-shell");

/** 一个窗口只读取当前工作区的配色，预览和后台页面各自保留外观。 */
export function provideWindowShell() {
  const source = shallowRef<ShellSource>();
  provide(shellKey, source);
  return computed(() => {
    const palette = source.value?.();
    return palette ? `shell-palette shell-${palette}` : "";
  });
}

export function usePageShell(source: ShellSource) {
  const owner = inject(shellKey, null);
  if (!owner) return;
  watch(
    usePageActivity(),
    (active, _, onCleanup) => {
      if (!active) return;
      owner.value = source;
      onCleanup(() => {
        if (owner.value === source) owner.value = undefined;
      });
    },
    { immediate: true }
  );
}
