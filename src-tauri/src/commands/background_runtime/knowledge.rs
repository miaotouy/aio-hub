//! Private read-only Knowledge capabilities for the Bun business owner.
use crate::knowledge::{commands as knowledge, KnowledgeState};
use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Manager};
fn field<T: DeserializeOwned>(args: &Value, name: &str) -> Result<T, String> {
    serde_json::from_value(args.get(name).cloned().unwrap_or(Value::Null))
        .map_err(|_| format!("知识库读取参数无效：{name}"))
}
fn encoded<T: Serialize>(result: Result<T, String>) -> Result<Value, String> {
    result.and_then(|value| serde_json::to_value(value).map_err(|error| error.to_string()))
}
fn request(params: &Value) -> Result<(&str, &Value), String> {
    let object = params.as_object().ok_or("知识库读取请求无效")?;
    if object.keys().any(|key| key != "command" && key != "args") {
        return Err("知识库读取请求无效".into());
    }
    let command = params
        .get("command")
        .and_then(Value::as_str)
        .ok_or("知识库读取请求无效")?;
    let args = params.get("args").ok_or("知识库读取参数无效")?;
    let allowed: &[&str] = match command {
        "knowledge_list_chunks" => &["libraryId", "documentId"],
        "knowledge_search" => &["request"],
        _ => return Err("知识库读取操作无效".into()),
    };
    if args
        .as_object()
        .ok_or("知识库读取参数无效")?
        .keys()
        .any(|key| !allowed.contains(&key.as_str()))
    {
        return Err("知识库读取参数无效".into());
    }
    if command == "knowledge_search" {
        let request = args
            .get("request")
            .and_then(Value::as_object)
            .ok_or("知识库查询参数无效")?;
        let library_ids = request
            .get("libraryIds")
            .and_then(Value::as_array)
            .ok_or("知识库查询范围无效")?;
        if library_ids.is_empty()
            || library_ids.len() > 256
            || library_ids
                .iter()
                .any(|id| id.as_str().is_none_or(|id| id.is_empty() || id.len() > 256))
        {
            return Err("知识库查询范围无效".into());
        }
        if request.keys().any(|key| {
            ![
                "query",
                "libraryIds",
                "strategy",
                "limit",
                "minScore",
                "queryVector",
                "spaceId",
            ]
            .contains(&key.as_str())
        }) {
            return Err("知识库查询参数无效".into());
        }
    }
    Ok((command, args))
}
pub(super) async fn run(app: AppHandle, params: Value) -> Result<Value, String> {
    let (command, args) = request(&params)?;
    let state = app.state::<KnowledgeState>();
    state.ensure_initialized(&crate::get_app_data_dir(app.config()))?;
    match command {
        "knowledge_list_chunks" => encoded(
            knowledge::knowledge_list_chunks(
                state,
                field(args, "libraryId")?,
                field(args, "documentId")?,
            )
            .await,
        ),
        "knowledge_search" => {
            encoded(knowledge::knowledge_search(state, field(args, "request")?).await)
        }
        _ => Err("知识库读取操作无效".into()),
    }
}
#[cfg(test)]
mod tests {
    use super::request;
    use serde_json::json;
    #[test]
    fn allows_only_native_read_capabilities_and_their_arguments() {
        assert!(request(
            &json!({"command":"knowledge_search","args":{"request":{"libraryIds":["allowed"]}}})
        )
        .is_ok());
        assert!(request(
            &json!({"command":"knowledge_list_chunks","args":{"libraryId":"allowed"}})
        )
        .is_ok());
        assert!(request(
            &json!({"command":"knowledge_search","args":{"request":{"libraryIds":[]}}})
        )
        .is_err());
        assert!(request(
            &json!({"command":"knowledge_delete_library","args":{"libraryId":"allowed"}})
        )
        .is_err());
        assert!(
            request(&json!({"command":"knowledge_search","args":{"request":{},"write":true}}))
                .is_err()
        );
    }
}
