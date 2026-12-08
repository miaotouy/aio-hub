//! Narrow native Recall capabilities for the Bun context owner.
use crate::recall::{commands as recall, state::RecallState};
use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Manager};

fn field<T: DeserializeOwned>(args: &Value, name: &str) -> Result<T, String> {
    serde_json::from_value(args.get(name).cloned().unwrap_or(Value::Null))
        .map_err(|_| format!("上下文召回参数无效：{name}"))
}
fn encoded<T: Serialize>(result: Result<T, String>) -> Result<Value, String> {
    result.and_then(|value| serde_json::to_value(value).map_err(|error| error.to_string()))
}
pub(super) async fn run(app: AppHandle, params: Value) -> Result<Value, String> {
    let object = params.as_object().ok_or("上下文召回请求无效")?;
    if object.keys().any(|key| key != "command" && key != "args") {
        return Err("上下文召回请求无效".into());
    }
    let command = params
        .get("command")
        .and_then(Value::as_str)
        .ok_or("上下文召回请求无效")?;
    let args = params.get("args").ok_or("上下文召回参数无效")?;
    let allowed: &[&str] = match command {
        "recall_compile_retrieval_pipeline" => &["presetId", "runId", "limit"],
        "recall_run_retrieval_pipeline" => &["request"],
        "recall_load_model_vectors" => &["recallId", "modelId"],
        "recall_rebuild_tag_pool_index" | "recall_get_library_stats" => &["modelId"],
        "recall_retrieval_cache_get" => &["input"],
        "recall_retrieval_cache_set" => &["input", "entry", "maxItems"],
        "recall_get_entries" => &["ids"],
        "recall_load_entry" => &["recallId", "entryId"],
        "recall_upsert_entry" => &["recallId", "entry"],
        "recall_load_base_meta" => &["recallId", "modelId"],
        "recall_get_embedding_cache" => &["modelId", "text"],
        "recall_set_embedding_cache" => &["modelId", "text", "vector", "maxItems"],
        _ => return Err("上下文召回操作无效".into()),
    };
    if args
        .as_object()
        .ok_or("上下文召回参数无效")?
        .keys()
        .any(|key| !allowed.contains(&key.as_str()))
    {
        return Err("上下文召回参数无效".into());
    }
    let state = app.state::<RecallState>();
    match command {
        "recall_compile_retrieval_pipeline" => encoded(
            recall::recall_compile_retrieval_pipeline(
                state,
                field(args, "presetId")?,
                field(args, "runId")?,
                field(args, "limit")?,
            )
            .await,
        ),
        "recall_run_retrieval_pipeline" => encoded(
            recall::recall_run_retrieval_pipeline(app.clone(), state, field(args, "request")?)
                .await,
        ),
        "recall_load_model_vectors" => encoded(
            recall::recall_load_model_vectors(
                state,
                field(args, "recallId")?,
                field(args, "modelId")?,
            )
            .await,
        ),
        "recall_rebuild_tag_pool_index" => encoded(
            recall::recall_rebuild_tag_pool_index(app.clone(), state, field(args, "modelId")?)
                .await,
        ),
        "recall_get_library_stats" => {
            encoded(recall::recall_get_library_stats(state, field(args, "modelId")?).await)
        }
        "recall_retrieval_cache_get" => {
            encoded(recall::recall_retrieval_cache_get(state, field(args, "input")?).await)
        }
        "recall_retrieval_cache_set" => encoded(
            recall::recall_retrieval_cache_set(
                state,
                field(args, "input")?,
                field(args, "entry")?,
                field(args, "maxItems")?,
            )
            .await,
        ),
        "recall_get_entries" => {
            encoded(recall::recall_get_entries(state, field(args, "ids")?).await)
        }
        "recall_load_entry" => encoded(
            recall::recall_load_entry(state, field(args, "recallId")?, field(args, "entryId")?)
                .await,
        ),
        "recall_upsert_entry" => encoded(
            recall::recall_upsert_entry(
                app.clone(),
                state,
                field(args, "recallId")?,
                field(args, "entry")?,
                None,
            )
            .await,
        ),
        "recall_load_base_meta" => encoded(
            recall::recall_load_base_meta(state, field(args, "recallId")?, field(args, "modelId")?)
                .await,
        ),
        "recall_get_embedding_cache" => encoded(
            recall::recall_get_embedding_cache(
                state,
                field(args, "modelId")?,
                field(args, "text")?,
            )
            .await,
        ),
        "recall_set_embedding_cache" => encoded(
            recall::recall_set_embedding_cache(
                state,
                field(args, "modelId")?,
                field(args, "text")?,
                field(args, "vector")?,
                field(args, "maxItems")?,
            )
            .await,
        ),
        _ => unreachable!(),
    }
}
