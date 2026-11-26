// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

use aiohub_code_formatter::FormatOptions;
use serde_json::{json, Value};
use tauri::AppHandle;

use super::background_runtime::{call_host, HostMethod};

#[tauri::command]
pub async fn format_code(
    app: AppHandle,
    code: String,
    language: String,
    options: Option<Value>,
) -> Result<String, String> {
    match language.as_str() {
        "php" => {
            if code.trim().is_empty() {
                return Ok(String::new());
            }
            if code.len() > 4 * 1024 * 1024 {
                return Err("代码超过 4 MiB，请分段格式化".into());
            }
            let result = call_host(
                &app,
                HostMethod::FormatPhp,
                json!({ "code": code, "options": options.unwrap_or_else(|| json!({})) }),
            )
            .await?;
            serde_json::from_value(result).map_err(|_| "PHP 格式化结果无效".into())
        }
        "rust" | "c" | "cpp" => {
            let options: FormatOptions = options
                .map(serde_json::from_value)
                .transpose()
                .map_err(|error| format!("格式化选项无效：{error}"))?
                .unwrap_or_default();
            aiohub_code_formatter::external::format(code, &language, options).await
        }
        _ => Err(format!("原生格式化暂未支持语言：{language}")),
    }
}

#[tauri::command]
pub async fn code_formatter_status(
    language: String,
    formatter_path: Option<String>,
) -> aiohub_code_formatter::external::FormatterStatus {
    aiohub_code_formatter::external::status(&language, formatter_path.as_deref()).await
}
