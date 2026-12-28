// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type {
  ChatGenerationCommand,
  ChatGenerationReceipt,
} from "@/shared/runtime/chat-generation";
import type { ChatInputDraft } from "../composables/input/useChatInputManager";
export interface GenerationSubmission {
  intent: string;
  command: ChatGenerationCommand;
  draft?: ChatInputDraft;
  readingLeaf: string;
}
interface Ports {
  load(): Promise<GenerationSubmission[]>;
  save(entries: GenerationSubmission[]): Promise<void>;
  submit(command: ChatGenerationCommand): Promise<ChatGenerationReceipt>;
  accepted(
    entry: GenerationSubmission,
    receipt: ChatGenerationReceipt
  ): Promise<void>;
}
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
function rejected(error: unknown) {
  const code = (error as { code?: string })?.code;
  return (
    !!code &&
    /^(INVALID_|SESSION_|AGENT_|USER_PROFILE_|LIBRARY_|RESEARCH_|QUERY_|KNOWLEDGE_DISABLED|CHAT_GENERATION_(BUSY|MODEL_|TARGET|EDIT_|STOPPED))/.test(
      code
    )
  );
}
/** The UI outbox persists an immutable command until both receipt and draft effects are confirmed. */
export class GenerationSubmissionQueue {
  private entries?: GenerationSubmission[];
  private inFlight = new Map<string, Promise<ChatGenerationReceipt>>();
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private ports: Ports) {}
  private serial<T>(action: () => Promise<T>): Promise<T> {
    const task = this.queue.catch(() => {}).then(action);
    this.queue = task;
    return task;
  }
  private async load() {
    return (this.entries ??= clone(await this.ports.load()));
  }
  private async deliver(command: ChatGenerationCommand) {
    try {
      return await this.ports.submit(clone(command));
    } catch (error) {
      // A write during asynchronous input preparation invalidates that prepared
      // tree. Rebuild once from the original intent before settling the outbox.
      if (
        command.branchQueue &&
        (error as { code?: string })?.code === "SESSION_REVISION_CONFLICT"
      )
        return this.ports.submit(clone(command));
      throw error;
    }
  }
  private async attempt(entry: GenerationSubmission) {
    let receipt: ChatGenerationReceipt;
    try {
      receipt = await this.deliver(entry.command);
    } catch (error) {
      if (rejected(error)) {
        const remaining = (await this.load()).filter((item) => item !== entry);
        await this.ports.save(clone(remaining));
        this.entries = remaining;
      }
      throw error;
    }
    await this.ports.accepted(clone(entry), receipt);
    const remaining = (await this.load()).filter((item) => item !== entry);
    await this.ports.save(clone(remaining));
    this.entries = remaining;
    return receipt;
  }
  recover() {
    return this.serial(async () => {
      for (const entry of await this.load()) await this.attempt(entry);
    });
  }
  hasSessionWork(sessionId: string): boolean {
    return (
      [...this.inFlight.keys()].some((key) =>
        key.startsWith(sessionId + ":")
      ) ||
      !!this.entries?.some((entry) => entry.command.sessionId === sessionId)
    );
  }
  submit(
    sessionId: string,
    intent: string,
    prepare: () => Promise<GenerationSubmission>
  ) {
    const key = sessionId + ":" + intent;
    const existingTask = this.inFlight.get(key);
    if (existingTask) return existingTask;
    const task = this.serial(async () => {
      const entries = await this.load();
      const existing = entries.find(
        (item) => item.command.sessionId === sessionId && item.intent === intent
      );
      // Resolve uncertain preceding sends before another input changes their session version.
      for (const entry of entries) {
        if (entry.command.sessionId !== sessionId) continue;
        const receipt = await this.attempt(entry);
        if (entry === existing) return receipt;
      }
      const entry = clone(await prepare());
      const pending = [...(await this.load()), entry];
      await this.ports.save(clone(pending));
      this.entries = pending;
      return this.attempt(entry);
    });
    this.inFlight.set(key, task);
    void task
      .finally(() => {
        if (this.inFlight.get(key) === task) this.inFlight.delete(key);
      })
      .catch(() => {});
    return task;
  }
}
