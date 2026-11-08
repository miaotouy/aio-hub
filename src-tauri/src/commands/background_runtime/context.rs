//! Private file and Recall capabilities for the Bun context owner.
use crate::commands::asset_manager::{get_asset_base_path, get_asset_by_id, AssetCatalog};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};
pub(super) async fn handle(app: AppHandle, id: u64, method: &str, params: Value) -> Value {
    let result: Result<Value, String> = match method {
        "context.knowledge.listLibraries" if params.is_null() => {
            let state = app.state::<crate::knowledge::KnowledgeState>();
            if let Err(message) = state.ensure_initialized(&crate::get_app_data_dir(app.config())) {
                return json!({"type":"host-response","id":id,"ok":false,"error":{"code":"HOST_CONTEXT_FAILED","message":message}});
            }

            crate::knowledge::commands::knowledge_list_libraries(
                app.state::<crate::knowledge::KnowledgeState>(),
            )
            .await
            .and_then(|libraries| {
                serde_json::to_value(libraries).map_err(|error| error.to_string())
            })
        }
        "context.knowledge.run" => super::knowledge::run(app, params).await,
        "context.recall.backup" => super::recall_backup::run(app, params).await,
        "context.recall.run" => super::recall::run(app, params).await,
        "context.assets.publishTranscription" => {
            super::transcription_result::run(app, params).await
        }
        "context.assets.manage" => super::assets::run(app, params).await,
        "context.assets.importGenerated" => super::generated_assets::run(app, params).await,
        "context.skills.builtinRoot" if params.is_null() => app
            .path()
            .resource_dir()
            .map(|root| json!(root.join("skills")))
            .map_err(|error| error.to_string()),
        "context.assets.root" => get_asset_base_path(app).map(Value::String),
        "context.assets.get" => match params.get("id").and_then(Value::as_str) {
            Some(id) if !id.is_empty() && id.len() <= 256 => {
                get_asset_by_id(app.clone(), app.state::<AssetCatalog>(), id.to_string())
                    .await
                    .and_then(|asset| {
                        serde_json::to_value(asset).map_err(|error| error.to_string())
                    })
            }
            _ => Err("资产标识无效".into()),
        },
        "context.files.recycle" => {
            #[derive(serde::Deserialize)]
            struct Request {
                path: String,
                security: crate::commands::file_operations::AgentFileSecurity,
            }
            match serde_json::from_value::<Request>(params) {
                Ok(request) => crate::commands::file_operations::delete_file_to_trash(
                    request.path,
                    Some(request.security),
                )
                .await
                .map(Value::String),
                Err(_) => Err("回收站请求无效".into()),
            }
        }
        "context.files.directories" => {
            let directories: Vec<_> = [
                app.path().desktop_dir().ok(),
                app.path().document_dir().ok(),
                app.path().download_dir().ok(),
            ]
            .into_iter()
            .flatten()
            .collect();
            Ok(json!(directories))
        }
        _ => Err("后台上下文能力尚未连接".into()),
    };
    match result {
        Ok(result) => json!({"type":"host-response", "id":id, "ok":true, "result":result}),
        Err(message) => {
            json!({"type":"host-response", "id":id, "ok":false, "error":{"code":"HOST_CONTEXT_FAILED","message":message}})
        }
    }
}
