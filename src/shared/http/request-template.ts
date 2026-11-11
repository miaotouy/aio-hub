// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

// 变量类型
export type VariableType = "string" | "enum" | "boolean";

// 变量定义
export interface Variable {
  key: string;
  value: string | boolean;
  type: VariableType;
  label?: string; // 显示标签
  placeholder?: string; // 占位符
  options?: string[]; // enum 类型的选项
  required?: boolean; // 是否必填
  description?: string; // 变量说明
}

// HTTP 方法
export type HttpMethod =
  "GET" | "POST" | "PUT" | "DELETE" | "PATCH" | "HEAD" | "OPTIONS";
