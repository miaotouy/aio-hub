// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
//! Package/session leaf for the Bun backup owner. No asset directory is opened here.
use crate::recall::{backup_sessions, core::RecallCollection, index::InMemoryBase, RecallState};
use serde::Deserialize;
use serde_json::Value;
use std::sync::{Arc, RwLock};
use tauri::{AppHandle, Manager};
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    command: String,
    args: Value,
}
fn request(value: Value) -> Result<Request, String> {
    let input: Request = serde_json::from_value(value).map_err(|_| "备份会话请求无效")?;
    let fields: &[&str] = match input.command.as_str() {
        "recall_list_bases" => &[],
        "_recall_backup_prepare_export" => &["recallId"],
        "_recall_backup_discard_export" | "_recall_backup_discard_import" => &["token"],
        "_recall_backup_export" => &["token", "targetDirectory", "appVersion", "assets"],
        "_recall_backup_finish_batch" => &[
            "targetDirectory",
            "exportedAt",
            "succeeded",
            "failed",
            "cancelled",
            "appVersion",
        ],
        "_recall_backup_prepare_import" => &["sourcePath", "sourceEntry", "options"],
        "_recall_backup_commit_import" => &["token", "assetMap"],
        _ => return Err("备份会话方法不可用".into()),
    };
    let args = input.args.as_object().ok_or("备份会话参数无效")?;
    if args.keys().any(|key| !fields.contains(&key.as_str())) {
        return Err("备份会话参数无效".into());
    }
    Ok(input)
}
fn execute(state: &RecallState, value: Value) -> Result<Value, String> {
    let _operation=state.enter()?;
    let input = request(value)?;
    let repository = state.repository()?;
    if input.command == "recall_list_bases" {
        return serde_json::to_value(repository.list_collections()?).map_err(|e| e.to_string());
    }
    // Hold the read-model replacement lock throughout the commit call. All locks,
    // invalidations and allocations that can return an error precede durable commit.
    let mut model = if input.command == "_recall_backup_commit_import" {
        Some(state.imdb.write().map_err(|_| "获取内存数据库写锁失败")?)
    } else {
        None
    };
    backup_sessions::execute(
        repository.as_ref(),
        &state.backup_sessions,
        &input.command,
        &input.args,
        |collection: &RecallCollection, source_id, expected| {
            let mut base = InMemoryBase::new(collection.meta.clone());
            for entry in &collection.entries {
                base.sync_entry(entry.clone());
            }
            base.is_fully_loaded = true;
            let imdb = model.as_mut().ok_or("备份提交缺少内存数据库写锁")?;
            state.clear_retrieval_cache()?;
            repository.restore_collection_checked(collection, source_id, expected)?;
            imdb.bases
                .insert(collection.meta.id, Arc::new(RwLock::new(base)));
            Ok(())
        },
    )
}
pub(super) async fn run(app: AppHandle, value: Value) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || execute(&app.state::<RecallState>(), value))
        .await
        .map_err(|e| e.to_string())?
}
pub(super) async fn reset_sessions(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<RecallState>();
        let mut sessions = state.backup_sessions.lock().map_err(|e| e.to_string())?;
        *sessions = backup_sessions::Sessions::default();
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::recall::core::{RecallCollectionMeta, RecallEntry};
    use serde_json::json;
    use tempfile::tempdir;
    use uuid::Uuid;
    fn seed(state: &RecallState) -> RecallCollection {
        let id = Uuid::new_v4();
        let meta: RecallCollectionMeta=serde_json::from_value(json!({"id":id,"name":"Backup state","vectorization":{"isIndexed":false,"modelUsed":"","dimension":0,"totalTokens":0}})).unwrap();
        let entry:RecallEntry=serde_json::from_value(json!({"id":Uuid::new_v4(),"key":"fixture","content":"backup content","tags":[],"assets":[]})).unwrap();
        let collection = RecallCollection {
            meta,
            entries: vec![entry],
        };
        state
            .repository()
            .unwrap()
            .save_collection(&collection)
            .unwrap();
        collection
    }
    fn call(state: &RecallState, command: &str, args: Value) -> Value {
        execute(state, json!({"command":command,"args":args})).unwrap()
    }
    #[test]
    fn restores_durable_content_and_replaces_the_tauri_read_model() {
        let dir = tempdir().unwrap();
        let state = RecallState::new();
        state.initialize(dir.path()).unwrap();
        let original = seed(&state);
        let snapshot = call(
            &state,
            "_recall_backup_prepare_export",
            json!({"recallId":original.meta.id}),
        );
        let exported = call(
            &state,
            "_recall_backup_export",
            json!({"token":snapshot["token"],"targetDirectory":dir.path(),"appVersion":"test","assets":{}}),
        );
        let prepared = call(
            &state,
            "_recall_backup_prepare_import",
            json!({"sourcePath":exported["outputPath"],"sourceEntry":null,"options":{"conflictStrategy":"copy"}}),
        );
        let result = call(
            &state,
            "_recall_backup_commit_import",
            json!({"token":prepared["token"],"assetMap":{}}),
        );
        let restored = Uuid::parse_str(result["libraryId"].as_str().unwrap()).unwrap();
        assert_ne!(restored, original.meta.id);
        assert_eq!(
            state
                .repository()
                .unwrap()
                .load_collection(restored)
                .unwrap()
                .unwrap()
                .entries[0]
                .content,
            "backup content"
        );
        let model = state.imdb.read().unwrap();
        let base = model.bases[&restored].read().unwrap();
        assert!(base.is_fully_loaded);
        assert_eq!(
            base.entries[&original.entries[0].id].content,
            "backup content"
        );
    }
    #[test]
    fn rejects_unlisted_native_mutations_and_owner_fields() {
        assert!(request(json!({"command":"_recall_backup_reset_sessions","args":{}})).is_err());
        assert!(
            request(json!({"command":"recall_delete_base","args":{"recallId":"fixture"}})).is_err()
        );
        assert!(request(json!({"command":"recall_list_bases","args":{"path":"fixture"}})).is_err());
        assert!(request(json!({"command":"recall_list_bases","args":{},"owner":1})).is_err());
    }
}
