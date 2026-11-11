// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
use napi::{Error, Result};
use napi_derive::napi;
use std::{path::Path, sync::Mutex};
#[path = "../../../src-tauri/src/data_directory_lock.rs"]
mod implementation;

#[napi]
pub struct DataDirectoryLock {
    guard: Mutex<Option<implementation::DataDirectoryLock>>,
}
#[napi]
impl DataDirectoryLock {
    #[napi(constructor)]
    pub fn new(root: String) -> Result<Self> {
        let guard = implementation::DataDirectoryLock::acquire(Path::new(&root))
            .map_err(Error::from_reason)?;
        Ok(Self {
            guard: Mutex::new(Some(guard)),
        })
    }
    /// Called only after all background and native work has drained.
    #[napi]
    pub fn release(&self) {
        self.guard.lock().unwrap().take();
    }
}
