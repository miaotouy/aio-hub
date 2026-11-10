// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { backgroundJsRuntimeBridge } from "./background-js-runtime-bridge";
import type {
  TranscriptionRpc,
  TranscriptionSubmit,
} from "../shared/transcription/runtime";
const call = <M extends keyof TranscriptionRpc>(
  method: M,
  payload: TranscriptionRpc[M]["params"]
) =>
  backgroundJsRuntimeBridge.call<TranscriptionRpc[M]["result"]>(
    method,
    JSON.parse(JSON.stringify(payload)),
    120000
  );
export const backendTranscriptionClient = {
  deleteResult: (
    command: import("../shared/transcription/results").TranscriptionResultDelete
  ) => call("transcription.result.delete", command),
  readResult: (assetId: string) =>
    call("transcription.result.read", { assetId }),
  saveResult: (
    command: import("../shared/transcription/results").TranscriptionResultSave
  ) => call("transcription.result.save", command),
  submit: (command: TranscriptionSubmit) =>
    call("transcription.submit", command),
  list: (version?: string) => call("transcription.list", { version }),
  get: (id: string) => call("transcription.get", { id }),
  cancel: (id: string) => call("transcription.cancel", { id }),
  hide: (ids: string[]) => call("transcription.hide", { ids }),
};
