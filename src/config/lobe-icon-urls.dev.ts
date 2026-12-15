// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

// 开发服务器直接提供 SVG。只枚举路径，避免每个新窗口先请求整套 ?url 模块。
const paths = Object.keys(import.meta.glob("@lobe-icons/*.svg"));
export default Object.fromEntries(paths.map((path) => [path, path]));
