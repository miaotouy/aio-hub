// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
export const COOKIE_CRYPTO_INPUT_BYTES = 8 * 1024 ** 2;
export const COOKIE_CRYPTO_OUTPUT_BYTES = 16 * 1024 ** 2;
export interface CookieCryptoRequest {
  action: "encrypt" | "decrypt";
  values: string[];
  existingKey?: boolean;
}
export function cookieCryptoRequest(value: unknown): CookieCryptoRequest {
  const v = value as CookieCryptoRequest;
  if (
    !v ||
    typeof v !== "object" ||
    Array.isArray(v) ||
    Object.keys(v).some(
      (key) => !["action", "values", "existingKey"].includes(key)
    ) ||
    !["encrypt", "decrypt"].includes(v.action) ||
    (v.existingKey !== undefined &&
      (typeof v.existingKey !== "boolean" || v.action !== "encrypt")) ||
    !Array.isArray(v.values) ||
    v.values.length > 20000 ||
    v.values.some((entry) => typeof entry !== "string")
  ) {
    throw Error("Cookie crypto batch is invalid");
  }
  const request: CookieCryptoRequest = {
    action: v.action,
    values: v.values.slice(),
    ...(v.existingKey === undefined ? {} : { existingKey: v.existingKey }),
  };
  if (
    new TextEncoder().encode(JSON.stringify(request)).length >
    COOKIE_CRYPTO_INPUT_BYTES
  )
    throw Error("Cookie crypto batch is too large");
  return request;
}
