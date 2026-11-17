// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
use super::{
    archive,
    ops::warmup_recall_repository,
    state::RecallState,
    storage::{LegacyFileRecallImporter, RecallRepository, SqliteRecallRepository},
};
use std::{
    path::Path,
    sync::{atomic::Ordering, Arc, Mutex},
};
#[derive(Default)]
pub(super) struct Admission {
    active: usize,
    owner: Option<(String, bool)>,
    orphaned: bool,
    frontend_ready: bool,
}
#[derive(Debug, PartialEq, Eq)]
enum StartupStatus {
    WaitingForFrontend,
    WaitingForRecovery,
    Ready,
}

/// Both frontend readiness and Bun recovery can arrive first. Run outside the UI / host-response thread.
pub(crate) fn schedule_startup_warmup(app: tauri::AppHandle, frontend_ready: bool) {
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<RecallState>();
        match state.warmup_if_ready(frontend_ready) {
            Ok(StartupStatus::WaitingForRecovery) if frontend_ready => {
                log::info!("[Recall] 界面已显示，等待后台文件恢复检查后初始化");
            }
            Ok(_) => {}
            Err(error) => log::error!("[Recall] 后台初始化失败: {}", error),
        }
    });
}

struct Lease(Arc<Mutex<Admission>>);
impl Drop for Lease {
    fn drop(&mut self) {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).active -= 1;
    }
}
/// Clone into physical blocking jobs so dropping their IPC future cannot end admission early.
#[derive(Clone)]
pub struct RecallOperation {
    _lease: Arc<Lease>,
}
impl RecallState {
    pub(crate) fn prepare_startup(&self, root: &Path) {
        *self.archive_root.lock().unwrap_or_else(|e| e.into_inner()) = Some(root.into());
        self.archive_reload.store(true, Ordering::SeqCst);
        if root
            .join("backend/repository-restores/journal.sqlite")
            .try_exists()
            .unwrap_or(true)
        {
            let mut admission = self.admission.lock().unwrap_or_else(|e| e.into_inner());
            admission.owner = Some(("startup".into(), true));
            admission.orphaned = true;
        }
    }
    pub fn enter(&self) -> Result<RecallOperation, String> {
        let mut admission = self.admission.lock().map_err(|_| "思绪集归档状态不可用")?;
        if admission.owner.is_some() {
            return Err("思绪集配置归档正在操作，请等待完成后重试".into());
        }
        let operation = self.admit(&mut admission);
        drop(admission);
        if self.archive_reload.load(Ordering::SeqCst) {
            self.reload_archive()?;
        }
        Ok(operation)
    }
    fn admit(&self, admission: &mut Admission) -> RecallOperation {
        admission.active += 1;
        RecallOperation {
            _lease: Arc::new(Lease(self.admission.clone())),
        }
    }

    fn warmup_if_ready(&self, frontend_ready: bool) -> Result<StartupStatus, String> {
        let mut admission = self.admission.lock().map_err(|_| "思绪集归档状态不可用")?;
        admission.frontend_ready |= frontend_ready;
        if !admission.frontend_ready {
            return Ok(StartupStatus::WaitingForFrontend);
        }
        if admission.owner.is_some() {
            return Ok(StartupStatus::WaitingForRecovery);
        }
        let _operation = self.admit(&mut admission);
        drop(admission);
        self.reload_archive()?;
        Ok(StartupStatus::Ready)
    }

    fn reload_archive(&self) -> Result<(), String> {
        let _lock = self.lock.lock().map_err(|_| "获取思绪集初始化锁失败")?;
        if !self.archive_reload.load(Ordering::SeqCst) {
            return Ok(());
        }
        let root = self
            .archive_root
            .lock()
            .map_err(|_| "获取思绪集目录失败")?
            .clone()
            .ok_or("思绪集目录尚未初始化")?;
        let started = std::time::Instant::now();
        log::info!("[Recall] 开始初始化 repository 与内存读模型");
        let repo = SqliteRecallRepository::new(&root);
        repo.initialize()?;
        if LegacyFileRecallImporter::new(&root, repo.clone()).has_legacy_source() {
            log::info!("[Recall] 检测到旧文件目录，等待用户通过 Guided Flow 确认迁移");
        }
        warmup_recall_repository(&repo, &self.imdb, &self.tag_pool)?;
        self.embedding_cache
            .write()
            .map_err(|_| "获取嵌入缓存锁失败")?
            .clear();
        self.clear_retrieval_cache()?;
        *self
            .repository
            .write()
            .map_err(|_| "获取思绪集仓储锁失败")? = Some(Arc::new(repo));
        self.archive_reload.store(false, Ordering::SeqCst);
        log::info!(
            "[Recall] repository 与内存读模型已就绪，耗时 {} ms",
            started.elapsed().as_millis()
        );
        Ok(())
    }
    pub(crate) fn reset_archive_owner(&self) {
        let mut admission = self.admission.lock().unwrap_or_else(|e| e.into_inner());
        if admission
            .owner
            .as_ref()
            .is_some_and(|(_, restoring)| *restoring)
        {
            admission.orphaned = true;
        } else {
            admission.owner = None;
        }
    }
    pub(crate) fn archive(
        &self,
        root: &Path,
        request: serde_json::Value,
    ) -> Result<serde_json::Value, String> {
        use serde_json::json;
        let object = request.as_object().ok_or("思绪集归档请求无效")?;
        let action = request
            .get("action")
            .and_then(|v| v.as_str())
            .filter(|s| ["begin", "validate", "end", "recover"].contains(s))
            .ok_or("思绪集归档请求无效")?;
        let id = request
            .get("id")
            .and_then(|v| v.as_str())
            .filter(|s| uuid::Uuid::parse_str(s).is_ok())
            .ok_or("思绪集归档请求无效")?;
        if object
            .keys()
            .any(|k| k != "action" && k != "id" && !(action == "begin" && k == "mode"))
        {
            return Err("思绪集归档请求无效".into());
        }
        let mut admission = self.admission.lock().map_err(|_| "思绪集归档状态不可用")?;
        if action == "recover" {
            if !admission.orphaned {
                return Ok(json!(if admission.owner.is_some() {
                    "busy"
                } else {
                    "ready"
                }));
            }
            if admission.active > 0 {
                return Ok(json!("busy"));
            }
            self.archive_reload.store(true, Ordering::SeqCst);
            admission.owner = None;
            admission.orphaned = false;
            return Ok(json!("ready"));
        }
        if action == "begin" {
            let restoring = match request.get("mode").and_then(|v| v.as_str()) {
                Some("capture") => false,
                Some("restore") => true,
                _ => return Err("思绪集归档请求无效".into()),
            };
            if admission.owner.is_some()
                || admission.active > 0
                || self
                    .backup_sessions
                    .lock()
                    .map_err(|_| "备份会话状态不可用")?
                    .has_pending()
            {
                return Ok(json!("busy"));
            }
            *self.archive_root.lock().map_err(|_| "获取思绪集目录失败")? = Some(root.into());
            admission.owner = Some((id.into(), restoring));
            let prepared = if restoring {
                archive::settle(root)
            } else {
                archive::prepare(root)
            };
            if prepared.is_err() {
                admission.owner = None;
                return Ok(json!("invalid"));
            }
            return Ok(json!("ready"));
        }
        if admission
            .owner
            .as_ref()
            .is_none_or(|(owner, _)| owner != id)
        {
            return Ok(json!("changed"));
        }
        if action == "validate" {
            return Ok(json!(if archive::validate(root).is_ok() {
                "ready"
            } else {
                "invalid"
            }));
        }
        if admission
            .owner
            .as_ref()
            .is_some_and(|(_, restoring)| *restoring)
        {
            self.archive_reload.store(true, Ordering::SeqCst);
        }
        admission.owner = None;
        admission.orphaned = false;
        Ok(json!("ready"))
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::recall::{backup_sessions, core::RecallCollection};
    use serde_json::json;
    fn seed(state: &RecallState) -> RecallCollection {
        let collection:RecallCollection=serde_json::from_value(json!({"meta":{"id":uuid::Uuid::new_v4(),"name":"Saved","vectorization":{"isIndexed":false,"modelUsed":"","dimension":0,"totalTokens":0}},"entries":[{"id":uuid::Uuid::new_v4(),"key":"fixture","content":"captured"}]})).unwrap();
        state
            .repository()
            .unwrap()
            .save_collection(&collection)
            .unwrap();
        state.refresh_from_repository().unwrap();
        collection
    }
    #[test]
    fn physical_jobs_and_prepared_backup_sessions_hold_admission() {
        let root = tempfile::tempdir().unwrap();
        let state = RecallState::new();
        state.initialize(root.path()).unwrap();
        let collection = seed(&state);
        let id = uuid::Uuid::new_v4().to_string();
        let begin = json!({"action":"begin","id":id,"mode":"capture"});
        let operation = state.enter().unwrap();
        let physical = operation.clone();
        drop(operation);
        assert_eq!(state.archive(root.path(), begin.clone()).unwrap(), "busy");
        drop(physical);
        let prepared = backup_sessions::execute(
            state.repository().unwrap().as_ref(),
            &state.backup_sessions,
            "_recall_backup_prepare_export",
            &json!({"recallId":collection.meta.id}),
            |_, _, _| unreachable!(),
        )
        .unwrap();
        assert_eq!(state.archive(root.path(), begin.clone()).unwrap(), "busy");
        backup_sessions::execute(
            state.repository().unwrap().as_ref(),
            &state.backup_sessions,
            "_recall_backup_discard_export",
            &json!({"token":prepared["token"]}),
            |_, _, _| unreachable!(),
        )
        .unwrap();
        assert_eq!(state.archive(root.path(), begin).unwrap(), "ready");
        assert!(state.enter().is_err());
        assert!(state.initialize(root.path()).is_err());
        assert_eq!(
            state
                .archive(
                    root.path(),
                    json!({"action":"end","id":uuid::Uuid::new_v4()})
                )
                .unwrap(),
            "changed"
        );
        state.reset_archive_owner();
        assert!(state.enter().is_ok());
    }
    #[test]
    fn orphaned_restore_stays_frozen_and_next_access_reloads_all_read_models() {
        let root = tempfile::tempdir().unwrap();
        let state = RecallState::new();
        state.initialize(root.path()).unwrap();
        let collection = seed(&state);
        state
            .embedding_cache
            .write()
            .unwrap()
            .insert("stale".into(), (vec![1.0], 0));
        let id = uuid::Uuid::new_v4();
        assert_eq!(
            state
                .archive(
                    root.path(),
                    json!({"action":"begin","id":id,"mode":"restore"})
                )
                .unwrap(),
            "ready"
        );
        rusqlite::Connection::open(root.path().join("recall/recall.db")).unwrap().execute_batch("UPDATE recall_entries SET content='Restored'; UPDATE recall_collections SET name='Restored'").unwrap();
        state.reset_archive_owner();
        assert!(state.enter().is_err());
        assert_eq!(
            state
                .archive(
                    root.path(),
                    json!({"action":"recover","id":uuid::Uuid::new_v4()})
                )
                .unwrap(),
            "ready"
        );
        let _access = state.enter().unwrap();
        assert!(state.embedding_cache.read().unwrap().is_empty());
        let imdb = state.imdb.read().unwrap();
        let base = imdb.bases[&collection.meta.id].read().unwrap();
        assert_eq!(base.meta.name, "Restored");
        assert_eq!(base.entries[&collection.entries[0].id].content, "Restored");
    }
}

#[cfg(test)]
mod startup_tests {
    use super::*;

    #[test]
    fn fresh_startup_defers_database_creation_until_frontend_ready() {
        let root = tempfile::tempdir().unwrap();
        let state = RecallState::new();
        state.prepare_startup(root.path());
        assert_eq!(
            state.warmup_if_ready(false).unwrap(),
            StartupStatus::WaitingForFrontend
        );
        assert!(!root.path().join("recall/recall.db").exists());
        assert_eq!(state.warmup_if_ready(true).unwrap(), StartupStatus::Ready);
        let first = state.repository().unwrap();
        assert!(first.main_db_path().is_file());
        assert!(first.vector_db_path().is_file());
        state.warmup_if_ready(true).unwrap();
        assert!(Arc::ptr_eq(&first, &state.repository().unwrap()));
    }

    #[test]
    fn startup_waits_for_recovery_in_either_readiness_order() {
        for frontend_first in [false, true] {
            let root = tempfile::tempdir().unwrap();
            std::fs::create_dir_all(root.path().join("backend/repository-restores")).unwrap();
            std::fs::write(
                root.path()
                    .join("backend/repository-restores/journal.sqlite"),
                b"owned by backend",
            )
            .unwrap();
            let state = RecallState::new();
            state.prepare_startup(root.path());
            assert!(state.enter().is_err());
            assert!(state.initialize(root.path()).is_err());
            if frontend_first {
                assert_eq!(
                    state.warmup_if_ready(true).unwrap(),
                    StartupStatus::WaitingForRecovery
                );
            }
            assert!(!root.path().join("recall/recall.db").exists());
            assert_eq!(
                state
                    .archive(
                        root.path(),
                        serde_json::json!({
                            "action":"recover", "id":uuid::Uuid::new_v4()
                        })
                    )
                    .unwrap(),
                "ready"
            );
            if !frontend_first {
                assert_eq!(
                    state.warmup_if_ready(false).unwrap(),
                    StartupStatus::WaitingForFrontend
                );
                assert!(!root.path().join("recall/recall.db").exists());
            }
            assert_eq!(
                state.warmup_if_ready(!frontend_first).unwrap(),
                StartupStatus::Ready
            );
            assert!(state
                .repository()
                .unwrap()
                .list_collections()
                .unwrap()
                .is_empty());
        }
    }

    #[test]
    fn first_access_and_background_warmup_share_one_repository() {
        let root = tempfile::tempdir().unwrap();
        let state = Arc::new(RecallState::new());
        state.prepare_startup(root.path());
        // A request before the UI readiness signal can initialize the repository.
        let operation = state.enter().unwrap();
        let first = state.repository().unwrap();
        drop(operation);
        let barrier = Arc::new(std::sync::Barrier::new(2));
        let workers: Vec<_> = [true, false]
            .into_iter()
            .map(|background| {
                let state = state.clone();
                let barrier = barrier.clone();
                std::thread::spawn(move || {
                    barrier.wait();
                    if background {
                        state.warmup_if_ready(true).unwrap();
                    } else {
                        let _access = state.enter().unwrap();
                    }
                    state.repository().unwrap()
                })
            })
            .collect();
        for worker in workers {
            assert!(Arc::ptr_eq(&first, &worker.join().unwrap()));
        }
    }

    #[test]
    fn background_warmup_reports_database_errors_and_can_retry() {
        let root = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(root.path().join("recall")).unwrap();
        let db = root.path().join("recall/recall.db");
        std::fs::write(&db, b"invalid sqlite database").unwrap();
        let state = RecallState::new();
        state.prepare_startup(root.path());
        assert!(state.warmup_if_ready(true).is_err());
        assert!(state.repository().is_err());
        std::fs::remove_file(db).unwrap();
        assert_eq!(state.warmup_if_ready(false).unwrap(), StartupStatus::Ready);
        assert!(state
            .repository()
            .unwrap()
            .list_collections()
            .unwrap()
            .is_empty());
    }
}
