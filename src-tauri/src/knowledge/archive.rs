// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
//! Native files are quiescent while the host admission owner is held. Connections never survive a call.
use rusqlite::{Connection, OpenFlags};
use std::path::{Path, PathBuf};
use uuid::Uuid;

fn regular(path: &Path, directory: bool) -> Result<bool, String> {
    match std::fs::symlink_metadata(path) {
        Ok(info)
            if !info.file_type().is_symlink()
                && (if directory {
                    info.is_dir()
                } else {
                    info.is_file()
                }) =>
        {
            Ok(true)
        }
        Ok(_) => Err("知识库归档路径需要普通文件或目录".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(format!("读取知识库归档路径失败: {error}")),
    }
}
fn files(root: &Path) -> Result<(Option<PathBuf>, Vec<PathBuf>), String> {
    let knowledge = root.join("knowledge");
    if !regular(&knowledge, true)? {
        return Ok((None, Vec::new()));
    }
    let manifest = knowledge.join("knowledge_meta.db");
    let manifest = regular(&manifest, false)?.then_some(manifest);
    let directory = knowledge.join("libraries");
    let mut libraries = Vec::new();
    if regular(&directory, true)? {
        for entry in std::fs::read_dir(directory).map_err(|e| e.to_string())? {
            let path = entry.map_err(|e| e.to_string())?.path();
            if path
                .extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| e.eq_ignore_ascii_case("kdb"))
            {
                let id = path
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .ok_or("知识库文件名无效")?;
                Uuid::parse_str(id).map_err(|_| "知识库文件名需要 UUID")?;
                regular(&path, false)?;
                libraries.push(path);
            }
        }
    }
    Ok((manifest, libraries))
}
fn open(path: &Path, writable: bool) -> Result<Connection, String> {
    let flags = if writable {
        OpenFlags::SQLITE_OPEN_READ_WRITE
    } else {
        OpenFlags::SQLITE_OPEN_READ_ONLY
    };
    let connection = Connection::open_with_flags(path, flags).map_err(|e| e.to_string())?;
    connection
        .busy_timeout(std::time::Duration::from_secs(5))
        .map_err(|e| e.to_string())?;
    Ok(connection)
}
fn table(connection: &Connection, name: &str) -> Result<bool, String> {
    connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1)",
            [name],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())
}
fn integrity(connection: &Connection) -> Result<(), String> {
    let mut check = connection
        .prepare("PRAGMA quick_check")
        .map_err(|e| e.to_string())?;
    let rows = check
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    for row in rows {
        if row.map_err(|e| e.to_string())? != "ok" {
            return Err("知识库数据库完整性检查失败".into());
        }
    }
    let mut check = connection
        .prepare("PRAGMA foreign_key_check")
        .map_err(|e| e.to_string())?;
    if check
        .query([])
        .map_err(|e| e.to_string())?
        .next()
        .map_err(|e| e.to_string())?
        .is_some()
    {
        return Err("知识库数据库关联记录无效".into());
    }
    Ok(())
}
/// Consolidate committed WAL pages before the host reads raw files; restoration skips the old contents.
pub fn prepare(root: &Path) -> Result<(), String> {
    checkpoint(root, false)
}
/// Resolve interrupted WAL / rollback journals before replacing a main file. Corrupt journal-free files remain repairable.
pub fn settle(root: &Path) -> Result<(), String> {
    checkpoint(root, true)
}
fn checkpoint(root: &Path, journals_only: bool) -> Result<(), String> {
    let (manifest, libraries) = files(root)?;
    for path in manifest.into_iter().chain(libraries) {
        if journals_only {
            let mut found = false;
            for suffix in ["-wal", "-shm", "-journal"] {
                found |= regular(&PathBuf::from(format!("{}{suffix}", path.display())), false)?;
            }
            if !found {
                continue;
            }
        }
        let connection = open(&path, true)?;
        let (busy, _, _): (i64, i64, i64) = connection
            .query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })
            .map_err(|e| e.to_string())?;
        if busy != 0 {
            return Err("知识库数据库仍有外部连接，请稍后重试".into());
        }
    }
    Ok(())
}
/// Keep validation read-only. Older schemas retain their migration path on the next initialization.
pub fn validate(root: &Path) -> Result<(), String> {
    let (manifest, libraries) = files(root)?;
    let Some(manifest) = manifest else {
        return if libraries.is_empty() {
            Ok(())
        } else {
            Err("知识库索引文件缺失".into())
        };
    };
    let connection = open(&manifest, false)?;
    integrity(&connection)?;
    let mut statement = connection
        .prepare("SELECT id, name, config_json, description, created_at, updated_at FROM knowledge_libraries")
        .map_err(|e| e.to_string())?;
    let rows = statement
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, Option<String>>(3)?,
                r.get::<_, i64>(4)?,
                r.get::<_, i64>(5)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    for row in rows {
        let (id, name, config, _, _, _) = row.map_err(|e| e.to_string())?;
        Uuid::parse_str(&id).map_err(|_| "知识库索引 ID 无效")?;
        if name.trim().is_empty() {
            return Err("知识库名称为空".into());
        }
        super::repository::parse_library_config(&config)?;
        let library = root.join("knowledge/libraries").join(format!("{id}.kdb"));
        if !regular(&library, false)? {
            return Err("知识库索引引用的数据库缺失".into());
        }
    }
    for library in libraries {
        let connection = open(&library, false)?;
        integrity(&connection)?;
        if table(&connection, "library_metadata")? {
            let mut metadata = connection.prepare("SELECT config_json, active_embedding_space_id, embedding_route_key, dimension, updated_at FROM library_metadata WHERE id=1").map_err(|e| e.to_string())?;
            let configs = metadata
                .query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, i64>(3)?,
                        r.get::<_, i64>(4)?,
                    ))
                })
                .map_err(|e| e.to_string())?;
            for config in configs {
                super::repository::parse_library_config(&config.map_err(|e| e.to_string())?.0)?;
            }
        }
        if table(&connection, "embedding_spaces")? {
            let mut descriptors = connection
                .prepare("SELECT descriptor_json FROM embedding_spaces")
                .map_err(|e| e.to_string())?;
            let rows = descriptors
                .query_map([], |r| r.get::<_, String>(0))
                .map_err(|e| e.to_string())?;
            for row in rows {
                serde_json::from_str::<serde_json::Value>(&row.map_err(|e| e.to_string())?)
                    .map_err(|_| "知识库向量空间描述损坏")?;
            }
        }
        // These stable tables predate native indexing migrations. Verify their public read contract.
        connection.prepare("SELECT id, source_path, title, content, checksum, mime_type, size, status, created_at, updated_at FROM documents LIMIT 0").map_err(|e| e.to_string())?;
        connection.prepare("SELECT id, document_id, chunk_index, content, checksum, start_offset, end_offset FROM chunks LIMIT 0").map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::knowledge::KnowledgeRepository;
    fn fixture() -> (tempfile::TempDir, String) {
        let root = tempfile::tempdir().unwrap();
        let repo = KnowledgeRepository::new(root.path());
        repo.initialize().unwrap();
        let library = repo.create_library("Archive", None, None).unwrap();
        (root, library.id)
    }
    #[test]
    fn capture_consolidates_committed_wal_and_validate_keeps_main_bytes() {
        let (root, id) = fixture();
        let manifest = root.path().join("knowledge/knowledge_meta.db");
        let live = Connection::open(&manifest).unwrap();
        live.execute_batch("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; UPDATE knowledge_libraries SET name='Captured'").unwrap();
        assert!(manifest.with_file_name("knowledge_meta.db-wal").exists());
        prepare(root.path()).unwrap();
        let captured = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(captured.path().join("knowledge/libraries")).unwrap();
        std::fs::copy(
            &manifest,
            captured.path().join("knowledge/knowledge_meta.db"),
        )
        .unwrap();
        let file = format!("knowledge/libraries/{id}.kdb");
        std::fs::copy(root.path().join(&file), captured.path().join(&file)).unwrap();
        let before = std::fs::read(captured.path().join(&file)).unwrap();
        validate(captured.path()).unwrap();
        assert_eq!(before, std::fs::read(captured.path().join(&file)).unwrap());
        assert_eq!(
            open(&captured.path().join("knowledge/knowledge_meta.db"), false)
                .unwrap()
                .query_row("SELECT name FROM knowledge_libraries", [], |r| r
                    .get::<_, String>(0))
                .unwrap(),
            "Captured"
        );
    }
    #[test]
    fn published_group_requires_referenced_files_valid_database_and_document_schema() {
        let (root, id) = fixture();
        let library = root.path().join(format!("knowledge/libraries/{id}.kdb"));
        let bytes = std::fs::read(&library).unwrap();
        std::fs::remove_file(&library).unwrap();
        assert!(validate(root.path()).is_err());
        std::fs::write(&library, "broken SQLite").unwrap();
        // Repair admission leaves journal-free corrupt data untouched for the file transaction.
        settle(root.path()).unwrap();
        assert!(validate(root.path()).is_err());
        std::fs::remove_file(&library).unwrap();
        Connection::open(&library)
            .unwrap()
            .execute_batch("CREATE TABLE unrelated(id TEXT)")
            .unwrap();
        assert!(validate(root.path()).is_err());
        std::fs::write(&library, &bytes).unwrap();
        validate(root.path()).unwrap();
    }
    #[test]
    fn read_only_validation_rejects_broken_references_without_rewriting_the_source() {
        let (root, id) = fixture();
        let library = root.path().join(format!("knowledge/libraries/{id}.kdb"));
        Connection::open(&library).unwrap().execute_batch("PRAGMA foreign_keys=OFF; INSERT INTO chunks(id,document_id,chunk_index,content,checksum,start_offset,end_offset) VALUES('orphan','missing',0,'body','checksum',0,4)").unwrap();
        let before = std::fs::read(&library).unwrap();
        assert!(validate(root.path()).is_err());
        assert_eq!(before, std::fs::read(&library).unwrap());
    }
    #[test]
    fn malformed_library_settings_and_embedding_descriptors_fail_before_publication_is_accepted() {
        let (root, id) = fixture();
        let file = root.path().join(format!("knowledge/libraries/{id}.kdb"));
        let original = std::fs::read(&file).unwrap();
        for sql in [
            "UPDATE library_metadata SET config_json='{\"chunking\":{\"targetChars\":0}}'",
            "INSERT INTO embedding_spaces(id,descriptor_json,created_at) VALUES('fixture','broken JSON',1)",
        ] {
            Connection::open(&file).unwrap().execute_batch(sql).unwrap();
            assert!(validate(root.path()).is_err());
            std::fs::write(&file, &original).unwrap();
        }
        validate(root.path()).unwrap();
    }
}
