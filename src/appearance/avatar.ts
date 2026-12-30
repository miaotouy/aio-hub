// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import {
  computed,
  inject,
  provide,
  ref,
  watch,
  type InjectionKey,
  type ComputedRef,
} from "vue";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import type { MessagePresentationGroup } from "@/tools/llm-chat/utils/messagePresentation";
import { sessionKey } from "./session";

const messageAvatar: InjectionKey<ComputedRef<string | undefined>> =
  Symbol("message-avatar");

/** The two header layouts and the outside bubble share the same group owner. */
export function provideMessageAvatar(group: () => MessagePresentationGroup) {
  const session = inject(sessionKey, null);
  if (!session) return;
  const variant = useAppearanceAvatar("message", () => {
    if (session.preview) return group().actor.role === "assistant";
    const current = group();
    const active = session.generationNode?.();
    return (
      !!active &&
      current.actor.role === "assistant" &&
      !!session.agent()?.id &&
      current.actor.metadata?.agentId === session.agent()?.id &&
      current.members.some((node) => node.id === active)
    );
  });
  provide(messageAvatar, variant);
}

export function useMessageAvatar(message: () => ChatMessageNode) {
  const avatar = inject(messageAvatar, null);
  return computed(() => {
    const { role, metadata } = message();
    const origin = metadata?.origin;
    if (
      role !== "assistant" ||
      (origin?.kind === "agent" &&
        origin.actorId &&
        origin.actorId !== metadata?.agentId)
    )
      return;
    return avatar?.value;
  });
}

export function useAppearanceAvatar(
  target: "topbar" | "message",
  active: () => boolean = () => true
) {
  const session = inject(sessionKey, null);
  const loaded = ref<string>();
  const src = computed(() => {
    if (!session) return;
    const { profile, base } = session.ir.value;
    const local = profile?.avatars?.[target];
    const preset = base?.avatars?.[target];
    if ((!local && !preset) || !active()) return;
    let ref = local?.[session.activity()] ?? preset?.[session.activity()];
    for (const key of session.interactions())
      ref = local?.[key] ?? preset?.[key] ?? ref;
    return ref ? session.resolve(ref) : undefined;
  });
  watch(
    src,
    (url, _, cleanup) => {
      loaded.value = undefined;
      if (!url) return;
      const image = new Image();
      image.onload = () => {
        loaded.value = url;
      };
      cleanup(() => {
        image.onload = null;
      });
      image.src = url;
    },
    { immediate: true, flush: "sync" }
  );
  return computed(() => loaded.value);
}
