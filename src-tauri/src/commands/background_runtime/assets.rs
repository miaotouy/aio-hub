//! Private catalog operations admitted by the shared backend management service.
use crate::commands::asset_manager::*;
use serde::Deserialize;
use serde_json::Value;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use tauri::{AppHandle, Manager};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};
/** Hold native ownership even when its Worker generation disconnects during a write. */
pub(super) struct Operations {
    permits: Arc<Semaphore>,
    closing: AtomicBool,
}
impl Default for Operations {
    fn default() -> Self {
        Self {
            permits: Arc::new(Semaphore::new(32)),
            closing: AtomicBool::new(false),
        }
    }
}
impl Operations {
    pub(super) fn admit(&self) -> Result<OwnedSemaphorePermit, String> {
        let permit = self
            .permits
            .clone()
            .try_acquire_owned()
            .map_err(|_| "资产管理请求较多，请稍后重试".to_string())?;
        // Taking the permit before the closing check linearizes admission with drain.
        if self.closing.load(Ordering::SeqCst) {
            return Err("应用正在退出".into());
        }
        Ok(permit)
    }
    pub(super) async fn drain(&self) {
        self.closing.store(true, Ordering::SeqCst);
        let _ = self.permits.clone().acquire_many_owned(32).await;
    }
}

#[derive(Deserialize)]
#[serde(
    tag = "command",
    content = "args",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Request {
    GetAssetBasePath {},
    ListAllAssets {},
    GetAssetById {
        asset_id: String,
    },
    ListAssetsPaginated {
        payload: ListAssetsPaginatedPayload,
    },
    GetAssetStats {},
    FindDuplicateFiles {},
    ImportAssetFromPath {
        original_path: String,
        options: Option<AssetImportOptions>,
    },
    ImportAssetFromBytes {
        bytes: Vec<u8>,
        original_name: String,
        options: Option<AssetImportOptions>,
    },
    AddAssetSource {
        asset_id: String,
        origin: AssetOrigin,
    },
    RemoveAssetSource {
        asset_id: String,
        source_module: String,
    },
    RemoveAssetCompletely {
        asset_id: String,
    },
    RemoveAssetsCompletely {
        asset_ids: Vec<String>,
    },
    RebuildHashIndex {},
    RebuildCatalogIndex {},
    SaveAssetThumbnail {
        asset_id: String,
        base64_data: String,
    },
    UpdateAudioWaveform {
        asset_id: String,
        waveform: Vec<u8>,
    },
    UpdateAssetDerivedData {
        asset_id: String,
        key: String,
        data: DerivedDataInfo,
    },
    RemoveAssetDerivedData {
        asset_id: String,
        key: String,
    },
    FindAssetByHash {
        hash: String,
        source_to_add: Option<AssetOrigin>,
    },
}
fn encode<T: serde::Serialize>(value: T) -> Result<Value, String> {
    serde_json::to_value(value).map_err(|error| error.to_string())
}
pub(super) async fn run(app: AppHandle, value: Value) -> Result<Value, String> {
    let request: Request = serde_json::from_value(value).map_err(|_| "资产管理请求无效")?;
    let writing = !matches!(
        &request,
        Request::GetAssetBasePath {}
            | Request::ListAllAssets {}
            | Request::GetAssetById { .. }
            | Request::ListAssetsPaginated { .. }
            | Request::GetAssetStats {}
            | Request::FindDuplicateFiles {}
    );
    let result = async {
        let catalog = app.state::<AssetCatalog>();
        match request {
            Request::GetAssetBasePath {} => encode(get_asset_base_path(app.clone())?),
            Request::ListAllAssets {} => encode(list_all_assets(app.clone())?),
            Request::GetAssetById { asset_id } => {
                encode(get_asset_by_id(app.clone(), catalog, asset_id).await?)
            }
            Request::ListAssetsPaginated { payload } => {
                encode(list_assets_paginated(app.clone(), catalog, payload).await?)
            }
            Request::GetAssetStats {} => encode(get_asset_stats(catalog).await?),
            Request::FindDuplicateFiles {} => encode(find_duplicate_files(app.clone()).await?),
            Request::ImportAssetFromPath {
                original_path,
                options,
            } => {
                encode(import_asset_from_path(app.clone(), catalog, original_path, options).await?)
            }
            Request::ImportAssetFromBytes {
                bytes,
                original_name,
                options,
            } => encode(
                import_asset_from_bytes(app.clone(), catalog, bytes, original_name, options)
                    .await?,
            ),
            Request::AddAssetSource { asset_id, origin } => {
                encode(add_asset_source(app.clone(), catalog, asset_id, origin).await?)
            }
            Request::RemoveAssetSource {
                asset_id,
                source_module,
            } => encode(remove_asset_source(app.clone(), catalog, asset_id, source_module).await?),
            Request::RemoveAssetCompletely { asset_id } => {
                encode(remove_asset_completely(app.clone(), catalog, asset_id).await?)
            }
            Request::RemoveAssetsCompletely { asset_ids } => {
                encode(remove_assets_completely(app.clone(), catalog, asset_ids).await?)
            }
            Request::RebuildHashIndex {} => encode(rebuild_hash_index(app.clone()).await?),
            Request::RebuildCatalogIndex {} => {
                encode(rebuild_catalog_index(app.clone(), catalog).await?)
            }
            Request::SaveAssetThumbnail {
                asset_id,
                base64_data,
            } => encode(save_asset_thumbnail(app.clone(), catalog, asset_id, base64_data).await?),
            Request::UpdateAudioWaveform { asset_id, waveform } => {
                encode(update_audio_waveform(app.clone(), catalog, asset_id, waveform).await?)
            }
            Request::UpdateAssetDerivedData {
                asset_id,
                key,
                data,
            } => {
                encode(update_asset_derived_data(app.clone(), catalog, asset_id, key, data).await?)
            }
            Request::RemoveAssetDerivedData { asset_id, key } => {
                encode(remove_asset_derived_data(app.clone(), catalog, asset_id, key).await?)
            }
            Request::FindAssetByHash {
                hash,
                source_to_add,
            } => encode(find_asset_by_hash(app.clone(), catalog, hash, source_to_add).await?),
        }
    }
    .await;
    if writing {
        app.state::<AssetCatalog>().flush().await?;
    }
    result
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[tokio::test]
    async fn exit_waits_for_native_ownership_and_closes_admission() {
        let operations = Operations::default();
        let lease = operations.admit().unwrap();
        let drain = operations.drain();
        tokio::pin!(drain);
        assert!(
            tokio::time::timeout(std::time::Duration::from_millis(20), &mut drain)
                .await
                .is_err()
        );
        assert!(operations.admit().is_err());
        drop(lease);
        tokio::time::timeout(std::time::Duration::from_secs(1), &mut drain)
            .await
            .unwrap();
        assert!(operations.admit().is_err());
    }
    #[test]
    fn management_protocol_accepts_byte_arrays_and_rejects_arbitrary_commands() {
        assert!(serde_json::from_value::<Request>(json!({"command":"import_asset_from_bytes","args":{"bytes":[0,255],"originalName":"fixture.bin"}})).is_ok());
        assert!(
            serde_json::from_value::<Request>(json!({"command":"get_asset_stats","args":{}}))
                .is_ok()
        );
        for input in [
            json!({"command":"read_text_file","args":{"relativePath":"fixture"}}),
            json!({"command":"get_asset_stats","args":{"root":"escape"}}),
            json!({"command":"import_asset_from_bytes","args":{"bytes":[256],"originalName":"fixture.bin"}}),
        ] {
            assert!(serde_json::from_value::<Request>(input).is_err());
        }
    }
}
