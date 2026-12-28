// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

// Match the simple, hyphenated, braced and URN forms accepted by the native UUID parser.
const simpleUuid = /^[0-9a-fA-F]{32}$/;
const hyphenatedUuid = "[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}";
const wrappedUuid = new RegExp(
  `^(?:${hyphenatedUuid}|\\{${hyphenatedUuid}\\}|urn:uuid:${hyphenatedUuid})$`
);

export function normalizeStaticRecallEntries(
  values: readonly unknown[] | undefined
): string[] {
  if (
    values?.length === 1 &&
    typeof values[0] === "string" &&
    values[0].toLowerCase() === "all"
  ) {
    return [values[0]];
  }
  return (values ?? []).filter(
    (value): value is string =>
      typeof value === "string" &&
      value === value.trim() &&
      (simpleUuid.test(value) || wrappedUuid.test(value))
  );
}
