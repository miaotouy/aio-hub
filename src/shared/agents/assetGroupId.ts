// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
export function assetGroupIdIssue(id: string) {
  if (!/^[\p{L}\p{N}_-]{1,80}$/u.test(id))
    return "分组 ID 限 80 字，请用文字、数字、下划线或短横线";
  if (/^(all|default)$/i.test(id))
    return "all 和 default 是保留分组，请换一个名称";
  return "";
}
