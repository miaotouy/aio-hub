// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");

pub mod commands;
mod repository;
pub mod types;

pub(crate) use repository::KnowledgeRepository;
use std::sync::{Arc, RwLock};

pub struct KnowledgeState {
    repository: RwLock<Option<Arc<KnowledgeRepository>>>,
}

impl KnowledgeState {
    pub fn new() -> Self {
        Self {
            repository: RwLock::new(None),
        }
    }

    pub fn ensure_initialized(&self, app_data_dir: &std::path::Path) -> Result<(), String> {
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

    pub fn repository(&self) -> Result<Arc<KnowledgeRepository>, String> {
        self.repository
            .read()
            .map_err(|_| "获取 Knowledge repository 读锁失败".to_string())?
            .clone()
            .ok_or_else(|| "Knowledge repository 尚未初始化".to_string())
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
