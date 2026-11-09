// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
//! Both native hosts close each SQLite connection per operation. Archive admission holds both files together.
use rusqlite::{Connection, OpenFlags};
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
};
use uuid::Uuid;
type Checked<T> = Result<T, Box<dyn std::error::Error>>;
fn regular(path: &Path, directory: bool) -> Checked<bool> {
    match std::fs::symlink_metadata(path) {
        Ok(info) => {
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                if info.file_attributes() & 0x400 != 0 {
                    return Err("思绪集归档路径包含重定向".into());
                }
            }
            if info.file_type().is_symlink()
                || (if directory {
                    !info.is_dir()
                } else {
                    !info.is_file()
                })
            {
                return Err("思绪集归档路径需要普通文件或目录".into());
            }
            Ok(true)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e.into()),
    }
}
fn paths(root: &Path) -> Checked<[PathBuf; 2]> {
    regular(&root.join("recall"), true)?;
    Ok([
        root.join("recall/recall.db"),
        root.join("recall/recall-vectors.db"),
    ])
}
fn open(path: &Path, writable: bool) -> Checked<Connection> {
    let c = Connection::open_with_flags(
        path,
        if writable {
            OpenFlags::SQLITE_OPEN_READ_WRITE
        } else {
            OpenFlags::SQLITE_OPEN_READ_ONLY
        },
    )?;
    c.busy_timeout(std::time::Duration::from_secs(5))?;
    Ok(c)
}
pub(crate) fn prepare(root: &Path) -> Result<(), String> {
    checkpoint(root, false).map_err(|e| e.to_string())
}
pub(crate) fn settle(root: &Path) -> Result<(), String> {
    checkpoint(root, true).map_err(|e| e.to_string())
}
fn checkpoint(root: &Path, journals_only: bool) -> Checked<()> {
    for path in paths(root)? {
        let exists = regular(&path, false)?;
        let mut journals = false;
        for suffix in ["-wal", "-shm", "-journal"] {
            journals |= regular(&PathBuf::from(format!("{}{suffix}", path.display())), false)?;
        }
        if !exists {
            if journals {
                return Err("思绪集数据库缺失且仍有运行日志，请检查恢复现场".into());
            }
            continue;
        }
        if journals_only && !journals {
            continue;
        }
        let c = open(&path, true)?;
        let (busy, _, _): (i64, i64, i64) =
            c.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })?;
        if busy != 0 {
            return Err("思绪集数据库仍有外部连接，请稍后重试".into());
        }
    }
    Ok(())
}
fn integrity(c: &Connection, latest: i64) -> Checked<i64> {
    let mut query = c.prepare("PRAGMA quick_check")?;
    for row in query.query_map([], |r| r.get::<_, String>(0))? {
        if row? != "ok" {
            return Err("思绪集数据库完整性检查失败".into());
        }
    }
    if c.prepare("PRAGMA foreign_key_check")?
        .query([])?
        .next()?
        .is_some()
    {
        return Err("思绪集数据库外键无效".into());
    }
    let mut query = c.prepare("SELECT version FROM schema_migrations ORDER BY version")?;
    let versions = query
        .query_map([], |r| r.get::<_, i64>(0))?
        .collect::<Result<Vec<_>, _>>()?;
    if versions.is_empty()
        || versions.len() as i64 > latest
        || versions.iter().enumerate().any(|(i, v)| *v != i as i64 + 1)
    {
        return Err("思绪集数据库版本无效".into());
    }
    let version = *versions.last().unwrap();
    let mut query = c.prepare("SELECT source_id, source_path, source_fingerprint, status, report_json, started_at, completed_at, updated_at FROM legacy_import_state")?;
    let mut rows = query.query([])?;
    while let Some(r) = rows.next()? {
        for i in [0, 1, 3] {
            let _: String = r.get(i)?;
        }
        let _: Option<String> = r.get(2)?;
        let _: serde_json::Value = serde_json::from_str(&r.get::<_, String>(4)?)?;
        for i in [5, 6] {
            let _: Option<i64> = r.get(i)?;
        }
        let _: i64 = r.get(7)?;
    }
    Ok(version)
}
fn vector(blob: &[u8], dimension: usize) -> Checked<()> {
    if dimension.checked_mul(4) != Some(blob.len()) {
        return Err("思绪向量数据与维度不一致".into());
    }
    for bytes in blob.chunks_exact(4) {
        if !f32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]).is_finite() {
            return Err("思绪向量包含无效数值".into());
        }
    }
    Ok(())
}
pub(crate) fn validate(root: &Path) -> Result<(), String> {
    validate_inner(root).map_err(|e| e.to_string())
}
fn validate_inner(root: &Path) -> Checked<()> {
    let [main, vectors] = paths(root)?;
    let present = [regular(&main, false)?, regular(&vectors, false)?];
    if present == [false, false] {
        return Ok(());
    }
    if present != [true, true] {
        return Err("思绪集主库或向量库缺失".into());
    }
    let main = open(&main, false)?;
    let vectors = open(&vectors, false)?;
    let version = integrity(&main, 3)?;
    integrity(&vectors, 1)?;
    let mut collections = HashSet::new();
    let mut entries = HashSet::new();
    let mut query=main.prepare("SELECT id,name,description,author,icon,tags_json,config_json,created_at,updated_at FROM recall_collections")?;
    let mut rows = query.query([])?;
    while let Some(r) = rows.next()? {
        let id: Uuid = Uuid::parse_str(&r.get::<_, String>(0)?)?;
        collections.insert(id);
        let name: String = r.get(1)?;
        if name.trim().is_empty() {
            return Err("思绪集名称为空".into());
        }
        for i in [2, 3, 4] {
            let _: Option<String> = r.get(i)?;
        }
        let _: Vec<String> = serde_json::from_str(&r.get::<_, String>(5)?)?;
        let _: serde_json::Value = serde_json::from_str(&r.get::<_, String>(6)?)?;
        for i in [7, 8] {
            let _: i64 = r.get(i)?;
        }
    }
    if version >= 2 {
        let mut query = main.prepare(
            "SELECT active_model_id,active_model_last_indexed_at FROM recall_collections",
        )?;
        for r in query.query_map([], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, Option<i64>>(1)?))
        })? {
            r?;
        }
    }
    let mut query=main.prepare("SELECT collection_id,id,key,content,summary,tags_json,assets_json,priority,enabled,content_hash,created_at,updated_at FROM recall_entries")?;
    let mut rows = query.query([])?;
    while let Some(r) = rows.next()? {
        let collection = Uuid::parse_str(&r.get::<_, String>(0)?)?;
        let id = Uuid::parse_str(&r.get::<_, String>(1)?)?;
        if !collections.contains(&collection) {
            return Err("思绪条目所属集合缺失".into());
        }
        entries.insert((collection, id));
        for i in [2, 3, 4] {
            let _: String = r.get(i)?;
        }
        let _: Vec<super::core::TagWithWeight> = serde_json::from_str(&r.get::<_, String>(5)?)?;
        let _: Vec<super::core::AssetRef> = serde_json::from_str(&r.get::<_, String>(6)?)?;
        let _: i32 = r.get(7)?;
        let _: bool = r.get(8)?;
        let _: Option<String> = r.get(9)?;
        for i in [10, 11] {
            let _: i64 = r.get(i)?;
        }
    }
    let mut query = main.prepare("SELECT key,value_json FROM recall_workspace")?;
    for row in query.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))? {
        let (_, json) = row?;
        let _: serde_json::Value = serde_json::from_str(&json)?;
    }
    let mut dimensions = HashMap::new();
    let mut query=vectors.prepare("SELECT collection_id,entry_id,model_id,dimension,vector_blob,tokens,content_hash,updated_at FROM recall_entry_vectors")?;
    let mut rows = query.query([])?;
    while let Some(r) = rows.next()? {
        let collection = Uuid::parse_str(&r.get::<_, String>(0)?)?;
        let id = Uuid::parse_str(&r.get::<_, String>(1)?)?;
        if !entries.contains(&(collection, id)) {
            return Err("思绪向量引用的条目缺失".into());
        }
        let model: String = r.get(2)?;
        let dim = usize::try_from(r.get::<_, i64>(3)?)?;
        let blob: Vec<u8> = r.get(4)?;
        vector(&blob, dim)?;
        if dimensions
            .insert((collection, model), dim)
            .is_some_and(|old| old != dim)
        {
            return Err("思绪模型向量维度不一致".into());
        }
        let _ = usize::try_from(r.get::<_, i64>(5)?)?;
        let _: Option<String> = r.get(6)?;
        let _: i64 = r.get(7)?;
    }
    let mut query = vectors.prepare(
        "SELECT collection_id,model_id,dimension,total_tokens,last_indexed_at FROM recall_models",
    )?;
    let mut rows = query.query([])?;
    while let Some(r) = rows.next()? {
        let collection = Uuid::parse_str(&r.get::<_, String>(0)?)?;
        let model: String = r.get(1)?;
        let dim = usize::try_from(r.get::<_, i64>(2)?)?;
        if !collections.contains(&collection)
            || dimensions
                .get(&(collection, model))
                .is_some_and(|old| *old != dim)
        {
            return Err("思绪模型索引无效".into());
        }
        let _ = usize::try_from(r.get::<_, i64>(3)?)?;
        let _: Option<i64> = r.get(4)?;
    }
    let mut pools: HashMap<String, (usize, usize)> = HashMap::new();
    let mut query=vectors.prepare("SELECT model_id,tag,tag_index,dimension,vector_blob,updated_at FROM recall_tag_vectors ORDER BY model_id,tag_index")?;
    let mut rows = query.query([])?;
    while let Some(r) = rows.next()? {
        let model: String = r.get(0)?;
        let _: String = r.get(1)?;
        let index = usize::try_from(r.get::<_, i64>(2)?)?;
        let dim = usize::try_from(r.get::<_, i64>(3)?)?;
        let blob: Vec<u8> = r.get(4)?;
        let _: i64 = r.get(5)?;
        let pool = pools.entry(model).or_insert((0, dim));
        vector(&blob, dim)?;
        if pool.0 != index || pool.1 != dim {
            return Err("思绪标签池索引或向量维度无效".into());
        }
        pool.0 += 1;
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::recall::{
        core::RecallCollection,
        storage::{RecallRepository, SqliteRecallRepository},
    };
    fn fixture() -> (tempfile::TempDir, RecallCollection) {
        let root = tempfile::tempdir().unwrap();
        let repo = SqliteRecallRepository::new(root.path());
        repo.initialize().unwrap();
        let collection:RecallCollection=serde_json::from_value(serde_json::json!({"meta":{"id":Uuid::new_v4(),"name":"Archive","vectorization":{"isIndexed":false,"modelUsed":"","dimension":0,"totalTokens":0}},"entries":[{"id":Uuid::new_v4(),"key":"fixture","content":"captured"}]})).unwrap();
        repo.save_collection(&collection).unwrap();
        (root, collection)
    }
    #[test]
    fn capture_checkpoints_both_databases_and_validation_keeps_bytes() {
        let (root, collection) = fixture();
        let main_path = root.path().join("recall/recall.db");
        let vector_path = root.path().join("recall/recall-vectors.db");
        let main = Connection::open(&main_path).unwrap();
        main.execute_batch("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; UPDATE recall_collections SET name='WAL name'").unwrap();
        let vectors = Connection::open(&vector_path).unwrap();
        vectors.execute_batch("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; INSERT INTO recall_tag_vectors VALUES ('model','captured',0,1,X'0000803F',1)").unwrap();
        prepare(root.path()).unwrap();
        let snapshot = tempfile::tempdir().unwrap();
        std::fs::create_dir(snapshot.path().join("recall")).unwrap();
        for name in ["recall.db", "recall-vectors.db"] {
            std::fs::copy(
                root.path().join("recall").join(name),
                snapshot.path().join("recall").join(name),
            )
            .unwrap();
        }
        let before = std::fs::read(snapshot.path().join("recall/recall.db")).unwrap();
        validate(snapshot.path()).unwrap();
        assert_eq!(
            before,
            std::fs::read(snapshot.path().join("recall/recall.db")).unwrap()
        );
        let repo = SqliteRecallRepository::new(snapshot.path());
        assert_eq!(
            repo.load_collection(collection.meta.id)
                .unwrap()
                .unwrap()
                .meta
                .name,
            "WAL name"
        );
        assert_eq!(repo.load_tag_pool("model").unwrap().registry.len(), 1);
    }
    #[test]
    fn invalid_json_or_vector_structure_and_missing_pair_are_rejected() {
        let (root, _) = fixture();
        let main = root.path().join("recall/recall.db");
        let vectors = root.path().join("recall/recall-vectors.db");
        Connection::open(&main)
            .unwrap()
            .execute_batch("UPDATE recall_entries SET tags_json='{}'")
            .unwrap();
        let before = std::fs::read(&main).unwrap();
        assert!(validate(root.path()).is_err());
        assert_eq!(before, std::fs::read(&main).unwrap());
        Connection::open(&main)
            .unwrap()
            .execute_batch("UPDATE recall_entries SET tags_json='[]'")
            .unwrap();
        Connection::open(&vectors)
            .unwrap()
            .execute_batch(
                "INSERT INTO recall_tag_vectors VALUES ('model','bad',1,2,X'0000803F',1)",
            )
            .unwrap();
        assert!(validate(root.path()).is_err());
        Connection::open(&vectors)
            .unwrap()
            .execute_batch("DELETE FROM recall_tag_vectors")
            .unwrap();
        validate(root.path()).unwrap();
        Connection::open(&vectors).unwrap().execute_batch("INSERT INTO recall_tag_vectors VALUES ('model','invalid number',0,1,X'0000807F',1)").unwrap();
        assert!(validate(root.path()).is_err());
        Connection::open(&vectors)
            .unwrap()
            .execute_batch("DELETE FROM recall_tag_vectors")
            .unwrap();
        std::fs::remove_file(&vectors).unwrap();
        assert!(validate(root.path()).is_err());
    }
    #[test]
    fn legacy_schema_remains_migratable_and_journal_free_corruption_can_be_repaired() {
        let (root, _) = fixture();
        let main = root.path().join("recall/recall.db");
        Connection::open(&main).unwrap().execute_batch("ALTER TABLE recall_collections DROP COLUMN active_model_id; ALTER TABLE recall_collections DROP COLUMN active_model_last_indexed_at; DELETE FROM schema_migrations WHERE version>1").unwrap();
        validate(root.path()).unwrap();
        SqliteRecallRepository::new(root.path())
            .initialize()
            .unwrap();
        validate(root.path()).unwrap();
        std::fs::write(&main, b"corrupt source").unwrap();
        settle(root.path()).unwrap();
        assert!(validate(root.path()).is_err());
        std::fs::write(root.path().join("recall/recall.db-wal"), b"unresolved").unwrap();
        assert!(settle(root.path()).is_err());
        std::fs::remove_file(main).unwrap();
        std::fs::write(root.path().join("recall/recall.db-wal"), b"orphaned").unwrap();
        assert!(settle(root.path()).is_err());
    }
}
