// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
export interface LlmHttpOptions {
  bodyKind: "raw" | "file-ref" | "multipart-manifest";
  expandJson: boolean;
  proxy: { mode: "system" | "none" | "custom"; customUrl?: string };
  relaxIdCerts: boolean;
}
export interface HttpRequestOptions {
  llm?: LlmHttpOptions;
  url: string;
  method: string;
  headers: [string, string][];
  body?: Uint8Array;
  redirect: RequestRedirect;
  maxRedirections?: number;
  connectTimeout?: number;
  credentials: RequestCredentials;
  cache?: RequestCache;
  referrerPolicy?: ReferrerPolicy;
}
export interface HttpResponseInfo {
  status: number;
  statusText: string;
  headers: [string, string][];
  url: string;
  redirected: boolean;
  hasBody: boolean;
}
export interface HttpReadResult {
  done: boolean;
  value?: Uint8Array;
}
