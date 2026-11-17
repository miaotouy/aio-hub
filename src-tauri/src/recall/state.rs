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

use crate::recall::index::InMemoryDatabase;
use crate::recall::ops::warmup_recall_repository;
use crate::recall::retrieval_modules::production_module_registry;
use crate::recall::retrieval_pipeline::RetrievalModuleRegistry;
use crate::recall::storage::{LegacyFileRecallImporter, RecallRepository, SqliteRecallRepository};
use crate::recall::tag_pool::GlobalTagPoolManager;
use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex, RwLock};

pub type EmbeddingCache = HashMap<String, (Vec<f32>, u64)>;

pub use crate::recall::retrieval_cache::{CachedRetrievalEntry, RetrievalCache};

pub struct RecallState {
    pub(super) admission: Arc<Mutex<super::archive_owner::Admission>>,
    pub(super) archive_reload: std::sync::atomic::AtomicBool,
    pub(super) archive_root: Mutex<Option<std::path::PathBuf>>,
    pub(crate) backup_sessions: Mutex<crate::recall::backup_sessions::Sessions>,
    // 互斥锁保护，防止并发写入导致冲突
    pub lock: Mutex<()>,
    /// 内存数据库
    pub imdb: Arc<RwLock<InMemoryDatabase>>,
    /// 新检索管线的显式生产模块注册表。
    pub pipeline_modules: Arc<RetrievalModuleRegistry>,
    /// 全局标签向量池
    pub tag_pool: GlobalTagPoolManager,
    /// 全局 Embedding 缓存 (Key 为 model_id + text 的哈希值，Value 为 (向量, 最后访问时间戳))
    pub embedding_cache: Arc<RwLock<EmbeddingCache>>,
    /// 全局 RAG 检索结果缓存（不按 session 隔离）
    pub retrieval_cache: Arc<RwLock<RetrievalCache>>,
    /// Recall SQLite 持久化真源，在界面显示后后台预热或首次访问时初始化。
    pub repository: Arc<RwLock<Option<Arc<dyn RecallRepository>>>>,
}

impl RecallState {
    pub fn new() -> Self {
        let pipeline_modules = Arc::new(
            production_module_registry().expect("built-in Recall pipeline modules must be valid"),
        );

        Self {
            admission: Default::default(),
            archive_reload: std::sync::atomic::AtomicBool::new(false),
            archive_root: Mutex::new(None),
            backup_sessions: Mutex::new(crate::recall::backup_sessions::Sessions::default()),
            lock: Mutex::new(()),
            imdb: Arc::new(RwLock::new(InMemoryDatabase::new())),
            pipeline_modules,
            tag_pool: GlobalTagPoolManager::new(),
            embedding_cache: Arc::new(RwLock::new(HashMap::new())),
            retrieval_cache: Arc::new(RwLock::new(HashMap::new())),
            repository: Arc::new(RwLock::new(None)),
        }
    }

    /// 幂等初始化 SQLite repository 并从持久化真源恢复内存读模型。
    pub fn initialize(&self, app_data_dir: &Path) -> Result<(), String> {
        let _operation = self.enter()?;
        *self.archive_root.lock().map_err(|_| "获取思绪集目录失败")? = Some(app_data_dir.into());
        let _guard = self
            .lock
            .lock()
            .map_err(|_| "获取 Recall 初始化锁失败".to_string())?;

        if self
            .repository
            .read()
            .map_err(|_| "获取 Recall repository 读锁失败".to_string())?
            .is_some()
        {
            return Ok(());
        }

        let repository = SqliteRecallRepository::new(app_data_dir);
        repository.initialize()?;
        if LegacyFileRecallImporter::new(app_data_dir, repository.clone()).has_legacy_source() {
            log::info!(
                "[Recall] 检测到旧文件目录，启动阶段仅初始化新存储；等待用户通过 Guided Flow 明确确认迁移"
            );
        }
        warmup_recall_repository(&repository, &self.imdb, &self.tag_pool)?;

        let mut slot = self
            .repository
            .write()
            .map_err(|_| "获取 Recall repository 写锁失败".to_string())?;
        *slot = Some(Arc::new(repository));
        Ok(())
    }

    pub fn repository(&self) -> Result<Arc<dyn RecallRepository>, String> {
        self.repository
            .read()
            .map_err(|_| "获取 Recall repository 读锁失败".to_string())?
            .clone()
            .ok_or_else(|| "Recall repository 尚未初始化".to_string())
    }

    /// 在显式领域迁移完成后，从 SQLite 真源刷新内存读模型。
    pub fn refresh_from_repository(&self) -> Result<(), String> {
        let _guard = self
            .lock
            .lock()
            .map_err(|_| "获取 Recall 刷新锁失败".to_string())?;
        let repository = self.repository()?;
        warmup_recall_repository(repository.as_ref(), &self.imdb, &self.tag_pool)?;
        self.clear_retrieval_cache()
    }

    pub fn clear_retrieval_cache(&self) -> Result<(), String> {
        self.retrieval_cache
            .write()
            .map_err(|_| "获取检索缓存写锁失败".to_string())?
            .clear();
        Ok(())
    }
}

impl Default for RecallState {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::recall::core::{RecallCollectionMeta, RecallEntry, VectorizationMeta};
    use crate::recall::io::{get_recall_dir, get_recall_entries_dir};
    use std::fs;
    use tempfile::tempdir;
    use uuid::Uuid;

    fn write_legacy_collection(app_data_dir: &Path) -> (Uuid, Uuid) {
        let recall_id = Uuid::new_v4();
        let entry_id = Uuid::new_v4();
        let meta = RecallCollectionMeta {
            id: recall_id,
            name: "旧集合".to_string(),
            description: None,
            created_at: 1,
            updated_at: 2,
            author: None,
            vectorization: VectorizationMeta {
                is_indexed: false,
                last_indexed_at: None,
                model_used: String::new(),
                dimension: 0,
                total_tokens: 0,
            },
            models: Vec::new(),
            tags: Vec::new(),
            icon: None,
            entries: Vec::new(),
            config: serde_json::json!({}),
        };
        let entry = RecallEntry {
            id: entry_id,
            key: "legacy-key".to_string(),
            content: "legacy-content".to_string(),
            summary: "legacy-summary".to_string(),
            core_tags: Vec::new(),
            tags: Vec::new(),
            assets: Vec::new(),
            priority: 100,
            enabled: true,
            created_at: 3,
            updated_at: 4,
            error_message: None,
            content_hash: Some("legacy-hash".to_string()),
            refs: Vec::new(),
            ref_by: Vec::new(),
        };
        let entries_dir = get_recall_entries_dir(app_data_dir, &recall_id.to_string());
        fs::create_dir_all(&entries_dir).unwrap();
        fs::write(
            get_recall_dir(app_data_dir, &recall_id.to_string()).join("meta.json"),
            serde_json::to_vec(&meta).unwrap(),
        )
        .unwrap();
        fs::write(
            entries_dir.join(format!("{entry_id}.json")),
            serde_json::to_vec(&entry).unwrap(),
        )
        .unwrap();
        (recall_id, entry_id)
    }

    #[test]
    fn initialization_is_idempotent() {
        let directory = tempdir().unwrap();
        let state = RecallState::new();

        state.initialize(directory.path()).unwrap();
        let first = state.repository().unwrap();
        state.initialize(directory.path()).unwrap();
        let second = state.repository().unwrap();

        assert!(Arc::ptr_eq(&first, &second));
        assert!(first.main_db_path().is_file());
        assert!(first.vector_db_path().is_file());
    }

    #[test]
    fn initialization_only_detects_legacy_data_without_importing() {
        let directory = tempdir().unwrap();
        let (recall_id, entry_id) = write_legacy_collection(directory.path());
        let state = RecallState::new();

        state.initialize(directory.path()).unwrap();

        let repository = state.repository().unwrap();
        assert!(repository
            .load_entry(recall_id, entry_id)
            .unwrap()
            .is_none());
        assert!(!state.imdb.read().unwrap().bases.contains_key(&recall_id));
        let report = LegacyFileRecallImporter::new(
            directory.path(),
            SqliteRecallRepository::new(directory.path()),
        )
        .inspect()
        .unwrap()
        .unwrap();
        assert_eq!(report.main_status, "not_started");

        let restarted_state = RecallState::new();
        restarted_state.initialize(directory.path()).unwrap();
        assert!(restarted_state
            .repository()
            .unwrap()
            .load_entry(recall_id, entry_id)
            .unwrap()
            .is_none());
    }

    #[test]
    fn invalid_legacy_source_does_not_block_application_initialization() {
        let directory = tempdir().unwrap();
        let invalid_collection = get_recall_dir(directory.path(), &Uuid::new_v4().to_string());
        fs::create_dir_all(&invalid_collection).unwrap();
        fs::write(invalid_collection.join("meta.json"), b"not-json").unwrap();
        let state = RecallState::new();

        state.initialize(directory.path()).unwrap();

        assert!(state.repository().is_ok());
        assert!(state.imdb.read().unwrap().bases.is_empty());
    }

    #[test]
    fn clearing_retrieval_cache_removes_cached_results() {
        let state = RecallState::new();
        state.retrieval_cache.write().unwrap().insert(
            "cached".to_string(),
            (
                CachedRetrievalEntry {
                    results: Vec::new(),
                    vector: None,
                },
                1,
            ),
        );

        state.clear_retrieval_cache().unwrap();

        assert!(state.retrieval_cache.read().unwrap().is_empty());
    }
}
