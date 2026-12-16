// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ComfyConnection } from "../../shared/runtime/comfyui";
import { dataObject, documentHash } from "../storage/json-document";
import type { CookieCryptoPort } from "../web-distillery/cookie-crypto";
import { fail } from "./app";
import type { Library } from "./library";

export type ComfyCredentialCrypto = Pick<
  CookieCryptoPort,
  "encrypt" | "decrypt"
>;

/** A saved run refers to the original service, even after editing a rented instance. */
function binding(target: ComfyConnection) {
  return documentHash(["comfyui", target.connectionId, target.apiBaseUrl]);
}
export function clearCredentials(data: Library, id: string) {
  for (const [ref, entry] of Object.entries(data.credentials)) {
    if (entry.connectionId === id) delete data.credentials[ref];
  }
}

export async function saveAuth(
  data: Library,
  target: ComfyConnection,
  auth: unknown,
  crypto: ComfyCredentialCrypto | undefined,
  signal: AbortSignal
) {
  if (auth === null) {
    // Another address on this connection may still be needed to retrieve old runs.
    delete data.credentials[binding(target)];
    return;
  }
  if (auth === undefined) return;
  if (
    target.kind === "local" ||
    !dataObject(auth) ||
    typeof auth.value !== "string"
  )
    fail("请检查 API 认证设置");
  const { mode } = auth;
  const value = auth.value.trim();
  if (!value || value.length > 8192 || /[\r\n\0]/.test(value))
    fail("请填写有效的 API 凭据");
  if (mode !== "basic" && mode !== "bearer" && mode !== "api-key")
    fail("请选择 API 认证方式");
  if (
    mode === "basic" ? !/^[^:]+:.+$/.test(value) : !/^[\x21-\x7e]+$/.test(value)
  )
    fail(
      mode === "basic"
        ? "请按 用户名:密码 填写认证信息"
        : "请检查密钥中的空格或特殊字符"
    );
  if (!crypto) fail("当前宿主无法保存 API 认证，请检查系统凭证服务");
  const ref = binding(target);
  const [sealed] = await crypto
    .encrypt([JSON.stringify({ ref, mode, value })], signal)
    .catch(() => {
      signal.throwIfAborted();
      return fail("无法保存 API 认证，请检查系统凭证服务后重试");
    });
  signal.throwIfAborted();
  if (!sealed) fail("未能保存 API 认证，请重试");
  data.credentials[ref] = { connectionId: target.connectionId, sealed };
  target.authRef = ref;
  target.authMode = mode;
}

export async function apiHeaders(
  data: Library,
  target: ComfyConnection,
  crypto: ComfyCredentialCrypto | undefined,
  signal: AbortSignal
): Promise<Record<string, string>> {
  const ref = target.authRef;
  if (!ref) return {};
  const entry = data.credentials[ref];
  const restore = `请恢复「${target.name}」原地址的 API 认证后重试`;
  if (
    !entry ||
    !crypto ||
    ref !== binding(target) ||
    entry.connectionId !== target.connectionId
  )
    fail(restore);
  try {
    const [decoded] = await crypto.decrypt([entry.sealed], signal);
    const payload: unknown = JSON.parse(decoded);
    if (
      dataObject(payload) &&
      payload.ref === ref &&
      typeof payload.value === "string"
    ) {
      switch (payload.mode) {
        case "bearer":
          return { Authorization: `Bearer ${payload.value}` };
        case "api-key":
          return { "X-API-Key": payload.value };
        case "basic":
          return {
            Authorization: `Basic ${Buffer.from(payload.value).toString("base64")}`,
          };
      }
    }
  } catch {
    signal.throwIfAborted();
  }
  return fail(restore);
}
