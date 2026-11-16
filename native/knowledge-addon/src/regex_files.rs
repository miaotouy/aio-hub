// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
use napi::bindgen_prelude::*;
use napi_derive::napi;
use serde::Deserialize;
#[path = "../../../src-tauri/src/regex_file_core.rs"]
mod core;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BatchArgs {
    file_paths: Vec<String>,
    output_dir: String,
    rules: Vec<core::RegexRule>,
    force_txt: Option<bool>,
    filename_suffix: Option<String>,
}

#[napi]
pub async fn regex_file_command(command: String, args_json: String) -> Result<String> {
    tokio::task::spawn_blocking(move || {
        let value: serde_json::Value =
            serde_json::from_str(&args_json).map_err(|e| Error::from_reason(e.to_string()))?;
        let result = match command.as_str() {
            "validate_regex_pattern" => {
                let pattern = value
                    .get("regex")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| Error::from_reason("缺少正则表达式"))?;
                serde_json::to_value(core::validate_regex_pattern(pattern.into()))
            }
            "process_files_with_regex" => {
                let args: BatchArgs =
                    serde_json::from_value(value).map_err(|e| Error::from_reason(e.to_string()))?;
                let result = core::process_files_with_regex(
                    args.file_paths,
                    args.output_dir,
                    args.rules,
                    args.force_txt,
                    args.filename_suffix,
                )
                .map_err(Error::from_reason)?;
                serde_json::to_value(result)
            }
            _ => return Err(Error::from_reason("未知正则文件命令")),
        }
        .map_err(|e| Error::from_reason(e.to_string()))?;
        serde_json::to_string(&result).map_err(|e| Error::from_reason(e.to_string()))
    })
    .await
    .map_err(|e| Error::from_reason(e.to_string()))?
}
