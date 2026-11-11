// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { ref } from "vue";
import { stableJson } from "@/shared/runtime/json";
import type { JsonValue } from "@/shared/runtime/tools";
import type { STWorldbook, WorldbookMetadata } from "../../../shared/worldbook/types";
import type {
  WorldbookChange,
  WorldbooksWrite,
  WorldbooksReceipt,
  WorldbooksSnapshot,
  WorldbookSnapshot,
  WorldbookSummary,
} from "@/shared/runtime/worldbooks";
interface Client {
  list(): Promise<WorldbooksSnapshot>;
  read(id: string): Promise<WorldbookSnapshot>;
  write(command: WorldbooksWrite): Promise<WorldbooksReceipt>;
}
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
/** Saved catalogue projection; each editor retains its own content and expected revision. */
export function createWorldbooksState(
  client: Client,
  report: (error: unknown) => void = () => {}
) {
  const worldbooks = ref<WorldbookSummary[]>([]),
    loadedWorldbooks = ref(new Map<string, STWorldbook>()),
    loadError = ref("");
  let writes: Promise<unknown> = Promise.resolve(),
    epoch = 0,
    requested = 0;
  let reading: Promise<void> | undefined;
  const pending = new Map<string, WorldbooksWrite>();
  function loadWorldbooks(): Promise<void> {
    requested++;
    if (reading) return reading;
    reading = (async () => {
      try {
        for (;;) {
          const turn = requested,
            started = epoch,
            snapshot = await client.list();
          if (turn !== requested || started !== epoch) continue;
          const before = new Map(
            worldbooks.value.map((item) => [item.id, item.revision])
          );
          for (const id of loadedWorldbooks.value.keys())
            if (
              snapshot.items.find((item) => item.id === id)?.revision !==
              before.get(id)
            )
              loadedWorldbooks.value.delete(id);
          worldbooks.value = clone(snapshot.items);
          loadError.value = "";
          return;
        }
      } catch (error) {
        loadError.value =
          error instanceof Error ? error.message : "世界书列表加载失败，请重试";
        throw error;
      } finally {
        reading = undefined;
      }
    })();
    return reading;
  }
  async function readWorldbook(id: string) {
    const snapshot = await client.read(id);
    loadedWorldbooks.value.set(id, clone(snapshot.content));
    return snapshot;
  }
  function writeChanges(
    changes: WorldbookChange[],
    key = stableJson(clone(changes) as unknown as JsonValue)
  ) {
    const input = clone(changes);
    const task = writes
      .catch(() => {})
      .then(async () => {
        const publish = async (identity: string, command: WorldbooksWrite) => {
          ++epoch;
          try {
            const receipt = await client.write(clone(command));
            pending.delete(identity);
            ++epoch;
            try {
              await loadWorldbooks();
            } catch (error) {
              report(error);
            }
            return receipt;
          } catch (error) {
            if (
              [
                "WORLDBOOK_INVALID",
                "WORLDBOOK_CONFLICT",
                "WORLDBOOK_MISSING",
                "WORLDBOOK_CONTENT_MISSING",
                "WORLDBOOK_OPERATION_CONFLICT",
              ].includes((error as { code?: string })?.code ?? "")
            )
              pending.delete(identity);
            throw error;
          }
        };
        for (const [identity, command] of pending) {
          const receipt = await publish(identity, command);
          if (identity === key) return receipt;
        }
        const command = { operationId: crypto.randomUUID(), changes: input };
        pending.set(key, command);
        return publish(key, command);
      });
    writes = task;
    return task;
  }
  async function expected(id: string) {
    return (
      worldbooks.value.find((item) => item.id === id)?.revision ??
      (await readWorldbook(id)).revision
    );
  }
  async function importWorldbook(
    name: string,
    content: STWorldbook,
    description?: string
  ) {
    const metadata = {
      name,
      ...((description ?? content.metadata?.description)
        ? { description: description ?? content.metadata?.description }
        : {}),
    };
    const key = stableJson(clone(["import", metadata, content]) as JsonValue);
    const prior = pending.get(key);
    const id = prior?.changes[0].id ?? "wb-" + crypto.randomUUID();
    await writeChanges(
      [{ id, expectedRevision: null, content, metadata }],
      key
    );
    return id;
  }
  async function updateWorldbook(
    id: string,
    content: STWorldbook,
    updates?: Partial<WorldbookMetadata>,
    revision?: string
  ) {
    const metadata = updates
      ? Object.fromEntries(
          Object.entries(updates).filter(([key]) =>
            ["name", "description", "tags"].includes(key)
          )
        )
      : undefined;
    return writeChanges([
      {
        id,
        expectedRevision: revision ?? (await expected(id)),
        content,
        ...(metadata ? { metadata } : {}),
      },
    ]);
  }
  async function renameWorldbook(id: string, name: string, revision?: string) {
    return writeChanges([
      {
        id,
        expectedRevision: revision ?? (await expected(id)),
        metadata: { name },
      },
    ]);
  }
  async function deleteWorldbooks(
    ids: string[],
    revisions?: Record<string, string>
  ) {
    const key = JSON.stringify(["delete", [...new Set(ids)].sort()]);
    const prior = pending.get(key);
    if (prior) {
      await writeChanges(prior.changes, key);
      return;
    }
    const changes: WorldbookChange[] = [];
    for (const id of new Set(ids))
      changes.push({
        id,
        expectedRevision: revisions?.[id] ?? (await expected(id)),
        delete: true,
      });
    if (changes.length) await writeChanges(changes, key);
  }
  function discardPending(id: string) {
    const task = writes
      .catch(() => {})
      .then(() => {
        for (const [key, command] of pending)
          if (command.changes.some((change) => change.id === id))
            pending.delete(key);
      });
    writes = task;
    return task;
  }
  async function getWorldbookContent(id: string) {
    return clone((await readWorldbook(id)).content);
  }
  return {
    worldbooks,
    loadedWorldbooks,
    loadError,
    loadWorldbooks,
    readWorldbook,
    discardPending,
    writeChanges,
    importWorldbook,
    updateWorldbook,
    renameWorldbook,
    deleteWorldbooks,
    getWorldbookContent,
    createWorldbook: (name: string) => importWorldbook(name, { entries: {} }),
    deleteWorldbook: (id: string) => deleteWorldbooks([id]),
    async duplicateWorldbook(id: string) {
      const value = await readWorldbook(id);
      return importWorldbook(
        value.metadata.name + " (副本)",
        value.content,
        value.metadata.description
      );
    },
    async getEntriesForAgent(ids: string[]) {
      const result: STWorldbook[] = [];
      for (const id of new Set(ids)) {
        const value = await readWorldbook(id);
        result.push({
          ...value.content,
          metadata: {
            ...value.content.metadata,
            name: value.metadata.name,
            description: value.metadata.description,
          },
        });
      }
      return result;
    },
  };
}
