// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
use napi::{Error, Result};
use napi_derive::napi;
use std::{path::Path, sync::Mutex};
#[napi]
pub struct FileMetadataSnapshot {
    snapshot: Mutex<Option<aiohub_file_metadata::MetadataSnapshot>>,
}
fn metadata_error(error: std::io::Error) -> Error {
    let code = if error.kind() == std::io::ErrorKind::Unsupported {
        "FILE_METADATA_UNSUPPORTED"
    } else {
        "FILE_METADATA_CAPTURE"
    };
    Error::from_reason(format!("{code}: {error}"))
}
#[napi]
pub async fn assert_file_replacement_supported(path: String) -> Result<()> {
    tokio::task::spawn_blocking(move || {
        aiohub_file_metadata::assert_replacement_supported(Path::new(&path)).map_err(metadata_error)
    })
    .await
    .map_err(|e| Error::from_reason(e.to_string()))?
}
#[napi]
pub async fn capture_file_metadata(path: String) -> Result<FileMetadataSnapshot> {
    tokio::task::spawn_blocking(move || {
        aiohub_file_metadata::MetadataSnapshot::capture(Path::new(&path))
            .map(|snapshot| FileMetadataSnapshot {
                snapshot: Mutex::new(Some(snapshot)),
            })
            .map_err(metadata_error)
    })
    .await
    .map_err(|e| Error::from_reason(e.to_string()))?
}
#[napi]
impl FileMetadataSnapshot {
    #[napi]
    pub fn dispose(&self) {
        if let Ok(mut snapshot) = self.snapshot.lock() {
            snapshot.take();
        }
    }
    #[napi]
    pub async fn apply(&self, path: String) -> Result<()> {
        let snapshot = self
            .snapshot
            .lock()
            .map_err(|_| Error::from_reason("Metadata snapshot is unavailable"))?
            .take()
            .ok_or_else(|| Error::from_reason("Metadata snapshot has already been released"))?;
        tokio::task::spawn_blocking(move || {
            snapshot
                .apply(Path::new(&path))
                .map_err(|e| Error::from_reason(format!("FILE_METADATA_APPLY: {e}")))
        })
        .await
        .map_err(|e| Error::from_reason(e.to_string()))?
    }
}
