// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  inject,
  onBeforeUnmount,
  provide,
  watch,
  type InjectionKey,
  type Ref,
} from "vue";

interface StepObserver {
  register(
    element: HTMLElement,
    visibility: (visible: boolean) => void,
    size: (height: number) => void
  ): () => void;
}
const processStepViewportKey: InjectionKey<StepObserver> = Symbol(
  "process-step-viewport"
);

/** One pair of observers for the whole inner scroller, including placeholder rows. */
export function provideProcessStepViewport(
  viewport: Readonly<Ref<HTMLElement | null | undefined>>
) {
  const entries = new Map<
    HTMLElement,
    { visibility: (visible: boolean) => void; size: (height: number) => void }
  >();
  let visibility: IntersectionObserver | undefined;
  let sizes: ResizeObserver | undefined;
  watch(
    viewport,
    (root) => {
      visibility?.disconnect();
      sizes?.disconnect();
      if (!root) return;
      sizes ??= new ResizeObserver((records) => {
        for (const record of records) {
          const height =
            record.borderBoxSize?.[0]?.blockSize ?? record.contentRect.height;
          if (height > 0)
            entries.get(record.target as HTMLElement)?.size(height);
        }
      });
      visibility = new IntersectionObserver(
        (records) => {
          for (const record of records)
            entries
              .get(record.target as HTMLElement)
              ?.visibility(record.isIntersecting);
        },
        { root, rootMargin: "200px 0px" }
      );
      for (const element of entries.keys()) {
        visibility.observe(element);
        sizes.observe(element);
      }
    },
    { flush: "post" }
  );
  provide(processStepViewportKey, {
    register(element, onVisibility, onSize) {
      entries.set(element, { visibility: onVisibility, size: onSize });
      visibility?.observe(element);
      sizes?.observe(element);
      return () => {
        visibility?.unobserve(element);
        sizes?.unobserve(element);
        entries.delete(element);
      };
    },
  });
  onBeforeUnmount(() => {
    visibility?.disconnect();
    sizes?.disconnect();
    entries.clear();
  });
}

export function useProcessStepViewport() {
  return inject(processStepViewportKey);
}
