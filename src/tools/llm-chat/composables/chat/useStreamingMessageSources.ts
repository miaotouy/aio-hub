// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import type { PreviewArtifact } from "@/shared/chat/preview-artifacts";
import type { StreamSource } from "@/shared/rich-text/types";

type StreamCallback = (chunk: string) => void;
type CompleteCallback = () => void;

export class ReplayableMessageStreamSource implements StreamSource {
  private buffer = "";
  private completed = false;
  private pendingReplays = 0;
  private completionVersion = 0;
  private subscribers = new Set<StreamCallback>();
  private completeSubscribers = new Set<CompleteCallback>();

  constructor(initialContent = "") {
    this.buffer = initialContent;
  }

  subscribe(callback: StreamCallback): () => void {
    const replay = this.buffer;
    let ready = !replay;
    const pending: string[] = [];
    const subscriber = (chunk: string) => {
      if (ready) callback(chunk);
      else pending.push(chunk);
    };
    this.subscribers.add(subscriber);
    if (replay) {
      this.pendingReplays++;
      queueMicrotask(() => {
        try {
          if (!this.subscribers.has(subscriber)) return;
          callback(replay);
          // Appends before or during replay follow its captured boundary exactly once.
          for (const chunk of pending) {
            if (!this.subscribers.has(subscriber)) break;
            callback(chunk);
          }
          pending.length = 0;
          ready = true;
        } finally {
          this.pendingReplays--;
        }
      });
    }
    return () => this.subscribers.delete(subscriber);
  }

  onComplete(callback: CompleteCallback): () => void {
    this.completeSubscribers.add(callback);

    if (this.completed) {
      const version = this.completionVersion;
      queueMicrotask(() => {
        if (
          this.completed &&
          version === this.completionVersion &&
          this.completeSubscribers.has(callback)
        ) {
          callback();
        }
      });
    }

    return () => {
      this.completeSubscribers.delete(callback);
    };
  }

  // The renderer may already have replayed a snapshot before the first projection.
  syncContent(content: string): boolean {
    if (this.completed || !content.startsWith(this.buffer)) return false;
    this.append(content.slice(this.buffer.length));
    return true;
  }

  append(chunk: string): void {
    if (!chunk) return;
    if (this.completed) {
      this.completed = false;
    }

    this.buffer += chunk;
    for (const callback of this.subscribers) {
      callback(chunk);
    }
  }

  complete(): void {
    if (this.completed) return;

    this.completed = true;
    const version = ++this.completionVersion;
    const callbacks = [...this.completeSubscribers];
    const notify = () => {
      if (!this.completed || version !== this.completionVersion) return;
      for (const callback of callbacks) {
        if (this.completeSubscribers.has(callback)) callback();
      }
    };
    if (this.pendingReplays) queueMicrotask(notify);
    else notify();
  }

  dispose(): void {
    this.subscribers.clear();
    this.completeSubscribers.clear();
    this.buffer = "";
    this.completed = true;
  }
}

import { shallowReactive } from "vue";

// Keep temporary sources out of the editable session and its undo history.
const works = shallowReactive(new Map<string, Map<string, PreviewArtifact>>());
export function setStreamingArtifact(nodeId: string, artifact: PreviewArtifact) {
  cancelScheduledDispose(nodeId);
  works.set(nodeId, new Map(works.get(nodeId)).set(artifact.path, artifact));
}
export function streamingArtifacts(nodeId: string) {
  return works.get(nodeId);
}

const activeParts = shallowReactive(new Map<string, ReadonlySet<string>>());
export function setStreamingActiveParts(nodeId: string, ids: string[]): void {
  const previous = activeParts.get(nodeId);
  if (previous?.size === ids.length && ids.every((id) => previous.has(id)))
    return;
  if (ids.length) activeParts.set(nodeId, new Set(ids));
  else activeParts.delete(nodeId);
}
export function isStreamingPartActive(nodeId: string, partId: string): boolean {
  return activeParts.get(nodeId)?.has(partId) ?? false;
}

const sources = shallowReactive(new Map<string, ReplayableMessageStreamSource>());
const disposeTimers = new Map<string, ReturnType<typeof setTimeout>>();

function cancelScheduledDispose(nodeId: string): void {
  const timer = disposeTimers.get(nodeId);
  if (!timer) return;

  clearTimeout(timer);
  disposeTimers.delete(nodeId);
}

export function getOrCreateStreamingMessageSource(
  nodeId: string,
  initialContent = ""
): StreamSource {
  cancelScheduledDispose(nodeId);

  let source = sources.get(nodeId);
  if (!source) {
    source = new ReplayableMessageStreamSource(initialContent);
    sources.set(nodeId, source);
  }
  return source;
}

export function syncStreamingMessageContent(nodeId: string, content: string): void {
  cancelScheduledDispose(nodeId);
  const source = sources.get(nodeId);
  if (source?.syncContent(content)) return;
  source?.dispose();
  sources.set(nodeId, new ReplayableMessageStreamSource(content));
}

export function appendStreamingMessageChunk(
  nodeId: string,
  chunk: string
): void {
  cancelScheduledDispose(nodeId);

  const source = sources.get(nodeId) ?? new ReplayableMessageStreamSource();
  sources.set(nodeId, source);
  source.append(chunk);
}

export function completeStreamingMessageSource(nodeId: string): void {
  works.delete(nodeId);
  activeParts.delete(nodeId);
  sources.get(nodeId)?.complete();
}

export function completeAndDisposeStreamingMessageSource(
  nodeId: string,
  disposeDelayMs = 30000
): void {
  completeStreamingMessageSource(nodeId);
  cancelScheduledDispose(nodeId);

  const timer = setTimeout(
    () => disposeStreamingMessageSource(nodeId),
    disposeDelayMs
  );
  disposeTimers.set(nodeId, timer);
}

export function disposeStreamingMessageSource(nodeId: string): void {
  works.delete(nodeId);
  cancelScheduledDispose(nodeId);

  const source = sources.get(nodeId);
  if (!source) return;

  source.dispose();
  sources.delete(nodeId);
}
