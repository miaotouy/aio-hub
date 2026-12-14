// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import {
  computed,
  inject,
  provide,
  shallowRef,
  type InjectionKey,
  type ShallowRef,
} from "vue";
import { useElementSize } from "@vueuse/core";
import { usePageActivity } from "./usePageActivity";

const slotKey: InjectionKey<ShallowRef<HTMLElement | null>> =
  Symbol("title-bar-actions");
/** 每个窗口只向自身的工作区提供可用区域。 */
export function provideTitleBarSlot() {
  provide(slotKey, shallowRef<HTMLElement | null>(null));
}
export function useTitleBarTarget() {
  return inject(slotKey, shallowRef<HTMLElement | null>(null));
}
export function useTitleBarSlot() {
  const target = useTitleBarTarget();
  const active = usePageActivity();
  const { width } = useElementSize(target);
  return {
    target,
    availableWidth: computed(() =>
      active.value && target.value ? width.value : 0
    ),
  };
}
