// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

// 构建时由 Vite 生成带内容哈希的资源地址。
export default import.meta.glob<string>("@lobe-icons/*.svg", {
  eager: true,
  query: "?url",
  import: "default",
});
