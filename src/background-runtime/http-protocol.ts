// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type {
  HttpRequestOptions,
  HttpResponseInfo,
} from "./host/network/types";
export type BackgroundHttpOptions = Omit<HttpRequestOptions, "body"> & {
  bodyBase64?: string;
};
export type BackgroundHttpPoll =
  | { state: "pending" }
  | { state: "headers"; response: HttpResponseInfo }
  | { state: "chunk"; base64: string; done: boolean }
  | { state: "error"; code: string; message: string };
