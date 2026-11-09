// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { backgroundJsRuntimeBridge } from "./background-js-runtime-bridge";
import type {
  CookieCatalogSnapshot,
  CookieMutation,
  CookieProfileReadSnapshot,
  CookieReceipt,
} from "../shared/web-distillery/cookie-profiles";
export const distilleryCookiesClient = {
  list: () =>
    backgroundJsRuntimeBridge.call<CookieCatalogSnapshot>(
      "distilleryCookies.list",
      null
    ),
  get: (id: string) =>
    backgroundJsRuntimeBridge.call<CookieProfileReadSnapshot | null>(
      "distilleryCookies.get",
      { id }
    ),
  match: (url: string, id?: string) =>
    backgroundJsRuntimeBridge.call<CookieProfileReadSnapshot | null>(
      "distilleryCookies.match",
      { url, ...(id === undefined ? {} : { id }) }
    ),
  matching: (url: string) =>
    backgroundJsRuntimeBridge.call<CookieCatalogSnapshot>(
      "distilleryCookies.matching",
      { url }
    ),
  mutate: (command: CookieMutation) =>
    backgroundJsRuntimeBridge.call<CookieReceipt>(
      "distilleryCookies.mutate",
      JSON.parse(JSON.stringify(command))
    ),
  touch: (id: string) =>
    backgroundJsRuntimeBridge.call<null>("distilleryCookies.touch", { id }),
};
