// Copyright 2025-2026 miaotouy(Github@miaotouy)
// Licensed under the Apache License, Version 2.0 (the "License");

use super::*;
use crate::knowledge::KnowledgeRepository;
use std::path::Path;

pub(super) fn execute(
    repo: &SqliteRecallRepository,
    caches: &RuntimeCaches,
    command: &str,
    args: &Value,
) -> Result<Value> {
    if command.starts_with("_recall_backup_") {
        return backup_sessions::execute(
            repo,
            &caches.backup,
            command,
            args,
            |collection, source_id, expected| {
                caches.pipeline.invalidate().map_err(|e| e.to_string())?;
                caches
                    .retrieval_cache
                    .lock()
                    .map_err(|e| e.to_string())?
                    .clear();
                caches
                    .loaded_vectors
                    .lock()
                    .map_err(|e| e.to_string())?
                    .clear();
                repo.restore_collection_checked(collection, source_id, expected)
            },
        )
        .map_err(error);
    }
    let source_path = text(args, "sourcePath")?;
    match command {
        "recall_inspect_backup" => Ok(json!(backup_archive::recall_inspect_backup(
            repo,
            source_path.to_string(),
        )
        .map_err(error)?)),
        "recall_inspect_backups" => Ok(json!(backup_archive::recall_inspect_backups(
            repo,
            source_path.to_string(),
        )
        .map_err(error)?)),
        "recall_import_legacy_backup_to_knowledge" => {
            let source_entry = match args.get("sourceEntry") {
                None | Some(Value::Null) => None,
                Some(Value::String(value)) if !value.is_empty() => Some(value.as_str()),
                _ => return Err(error("sourceEntry 必须是备份容器内的库目录")),
            };
            let app_data = repo
                .main_db_path()
                .parent()
                .and_then(Path::parent)
                .ok_or_else(|| error("Recall 应用数据目录无效"))?;
            let repository = KnowledgeRepository::new(app_data.to_path_buf());
            repository.initialize().map_err(error)?;
            Ok(json!(backup_conversion::import_legacy_backup_to_knowledge(
                &repository,
                Path::new(source_path),
                source_entry,
            )
            .map_err(error)?))
        }
        _ => Err(error(format!(
            "unsupported Recall backup command: {command}"
        ))),
    }
}

pub(super) use super::backup_sessions::Sessions;
