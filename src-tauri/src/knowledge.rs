// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");

pub(crate) mod archive;
pub mod commands;
mod repository;
pub mod types;

pub(crate) use repository::KnowledgeRepository;
use std::ops::Deref;
use std::sync::{Arc, Mutex, RwLock};

#[derive(Default)]
struct Admission {
    active: usize,
    archive: Option<(String, bool)>,
    orphaned: bool,
}
struct Operation<'a>(&'a KnowledgeState);
impl Drop for Operation<'_> {
    fn drop(&mut self) {
        self.0
            .admission
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .active -= 1;
    }
}
pub struct KnowledgeAccess<'a> {
    repository: Arc<KnowledgeRepository>,
    _operation: Operation<'a>,
}
impl Deref for KnowledgeAccess<'_> {
    type Target = KnowledgeRepository;
    fn deref(&self) -> &Self::Target {
        &self.repository
    }
}

impl AsRef<KnowledgeRepository> for KnowledgeAccess<'_> {
    fn as_ref(&self) -> &KnowledgeRepository {
        &self.repository
    }
}

pub struct KnowledgeState {
    repository: RwLock<Option<Arc<KnowledgeRepository>>>,
    admission: Mutex<Admission>,
    reinitialize: std::sync::atomic::AtomicBool,
}

impl KnowledgeState {
    pub fn new() -> Self {
        Self {
            repository: RwLock::new(None),
            admission: Mutex::new(Admission::default()),
            reinitialize: std::sync::atomic::AtomicBool::new(false),
        }
    }

    pub(crate) fn prepare_startup(&self, root: &std::path::Path) {
        if root
            .join("backend/repository-restores/journal.sqlite")
            .try_exists()
            .unwrap_or(true)
        {
            let mut admission = self.admission.lock().unwrap_or_else(|e| e.into_inner());
            admission.archive = Some(("startup".into(), true));
            admission.orphaned = true;
        }
    }
    fn enter(&self) -> Result<Operation<'_>, String> {
        let mut admission = self.admission.lock().map_err(|_| "知识库归档状态不可用")?;
        if admission.archive.is_some() {
            return Err("知识库配置归档正在操作，请等待完成后重试".into());
        }
        admission.active += 1;
        Ok(Operation(self))
    }

    pub(crate) fn reset_archive_owner(&self) {
        let mut admission = self.admission.lock().unwrap_or_else(|e| e.into_inner());
        if admission
            .archive
            .as_ref()
            .is_some_and(|(_, restoring)| *restoring)
        {
            admission.orphaned = true;
        } else {
            admission.archive = None;
        }
    }

    pub(crate) fn archive(
        &self,
        root: &std::path::Path,
        request: serde_json::Value,
    ) -> Result<serde_json::Value, String> {
        use serde_json::json;
        let action = request
            .get("action")
            .and_then(|v| v.as_str())
            .ok_or("知识库归档请求无效")?;
        let id = request
            .get("id")
            .and_then(|v| v.as_str())
            .filter(|s| uuid::Uuid::parse_str(s).is_ok())
            .ok_or("知识库归档请求无效")?;
        let object = request.as_object().ok_or("知识库归档请求无效")?;
        if object
            .keys()
            .any(|key| key != "action" && key != "id" && !(action == "begin" && key == "mode"))
        {
            return Err("知识库归档请求无效".into());
        }
        let mut admission = self.admission.lock().map_err(|_| "知识库归档状态不可用")?;
        if action == "recover" {
            if !admission.orphaned {
                return Ok(json!(if admission.archive.is_some() {
                    "busy"
                } else {
                    "ready"
                }));
            }
            if admission.active > 0 {
                return Ok(json!("busy"));
            }
            if admission.orphaned {
                self.reinitialize
                    .store(true, std::sync::atomic::Ordering::SeqCst);
            }
            admission.archive = None;
            admission.orphaned = false;
            return Ok(json!("ready"));
        }
        if action == "begin" {
            let restoring = match request.get("mode").and_then(|v| v.as_str()) {
                Some("restore") => true,
                Some("capture") => false,
                _ => return Err("知识库归档请求无效".into()),
            };
            if admission.active > 0 || admission.archive.is_some() {
                return Ok(json!("busy"));
            }
            admission.archive = Some((id.into(), restoring));
            let prepared = if restoring {
                archive::settle(root)
            } else {
                archive::prepare(root)
            };
            if prepared.is_err() {
                admission.archive = None;
                return Ok(json!("invalid"));
            }
            return Ok(json!("ready"));
        }
        if admission
            .archive
            .as_ref()
            .is_none_or(|(owner, _)| owner != id)
        {
            return Ok(json!("changed"));
        }
        match action {
            "validate" => Ok(json!(if archive::validate(root).is_ok() {
                "ready"
            } else {
                "invalid"
            })),
            "end" => {
                if admission
                    .archive
                    .as_ref()
                    .is_some_and(|(_, restoring)| *restoring)
                {
                    self.reinitialize
                        .store(true, std::sync::atomic::Ordering::SeqCst);
                }
                admission.archive = None;
                admission.orphaned = false;
                Ok(json!("ready"))
            }
            _ => Err("知识库归档请求无效".into()),
        }
    }

    pub fn ensure_initialized(&self, app_data_dir: &std::path::Path) -> Result<(), String> {
        let _operation = self.enter()?;
        let mut owner = self
            .repository
            .write()
            .map_err(|_| "获取 Knowledge repository 写锁失败".to_string())?;
        if owner.is_none() {
            let repository = Arc::new(KnowledgeRepository::new(app_data_dir));
            repository.initialize()?;
            *owner = Some(repository);
        }
        Ok(())
    }

    pub fn repository(&self) -> Result<KnowledgeAccess<'_>, String> {
        let operation = self.enter()?;
        let owner = self
            .repository
            .write()
            .map_err(|_| "获取 Knowledge repository 写锁失败")?;
        let repository = owner.clone().ok_or("Knowledge repository 尚未初始化")?;
        if self.reinitialize.load(std::sync::atomic::Ordering::SeqCst) {
            repository.initialize()?;
            self.reinitialize
                .store(false, std::sync::atomic::Ordering::SeqCst);
        }
        Ok(KnowledgeAccess {
            repository,
            _operation: operation,
        })
    }

    #[cfg(test)]
    pub(crate) fn initialized_for_test(app_data_dir: &std::path::Path) -> Self {
        let state = Self::new();
        state
            .ensure_initialized(app_data_dir)
            .expect("Knowledge test repository should initialize");
        state
    }
}

impl Default for KnowledgeState {
    fn default() -> Self {
        Self::new()
    }
}

pub use commands::*;

#[cfg(test)]
mod state_tests {
    use super::KnowledgeState;
    #[test]
    fn repeated_initialization_keeps_saved_libraries_usable() {
        let root = tempfile::tempdir().unwrap();
        let state = KnowledgeState::new();
        state.ensure_initialized(root.path()).unwrap();
        let first = state.repository().unwrap();
        let library = first.create_library("Saved", None, None).unwrap();
        state.ensure_initialized(root.path()).unwrap();
        let second = state.repository().unwrap();
        assert_eq!(first.list_libraries().unwrap()[0].id, library.id);
        assert_eq!(second.list_libraries().unwrap()[0].id, library.id);
    }
}

#[cfg(test)]
mod archive_owner_tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn accepted_access_blocks_archive_and_a_hold_blocks_all_native_access() {
        let root = tempfile::tempdir().unwrap();
        let state = KnowledgeState::initialized_for_test(root.path());
        let id = uuid::Uuid::new_v4().to_string();
        let begin = json!({"action":"begin","id":id,"mode":"capture"});
        let access = state.repository().unwrap();
        assert_eq!(state.archive(root.path(), begin.clone()).unwrap(), "busy");
        drop(access);
        assert_eq!(state.archive(root.path(), begin).unwrap(), "ready");
        assert!(state.repository().is_err());
        assert!(state.ensure_initialized(root.path()).is_err());
        assert_eq!(
            state
                .archive(
                    root.path(),
                    json!({"action":"end","id":uuid::Uuid::new_v4().to_string()})
                )
                .unwrap(),
            "changed"
        );
        assert!(state.repository().is_err());
        assert_eq!(
            state
                .archive(root.path(), json!({"action":"end","id":id}))
                .unwrap(),
            "ready"
        );
        assert!(state.repository().is_ok());
    }
    #[test]
    fn interrupted_restore_keeps_native_access_frozen_until_backend_recovery() {
        let root = tempfile::tempdir().unwrap();
        let state = KnowledgeState::initialized_for_test(root.path());
        let id = uuid::Uuid::new_v4().to_string();
        assert_eq!(
            state
                .archive(
                    root.path(),
                    json!({"action":"begin","id":id,"mode":"restore"})
                )
                .unwrap(),
            "ready"
        );
        state.reset_archive_owner();
        assert!(state.repository().is_err());
        assert_eq!(
            state
                .archive(
                    root.path(),
                    json!({"action":"recover","id":uuid::Uuid::new_v4().to_string()})
                )
                .unwrap(),
            "ready"
        );
        assert!(state.repository().is_ok());
    }
}
