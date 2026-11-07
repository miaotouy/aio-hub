//! Publish a Bun-owned transcription through the native asset catalog.
use crate::commands::asset_manager::{
    get_asset_by_id, update_asset_derived_data, AssetCatalog, DerivedDataInfo,
};
use serde::Deserialize;
use serde_json::Value;
use tauri::{AppHandle, Manager};
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Reference {
    asset_id: String,
    path: String,
    provider: String,
    updated_at: String,
    warning: Option<String>,
}
fn segment(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 256
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
}
fn parse(value: Value) -> Result<Reference, String> {
    let input: Reference = serde_json::from_value(value).map_err(|_| "转写结果引用无效")?;
    let parts: Vec<_> = input.path.split('/').collect();
    if !segment(&input.asset_id)
        || parts.len() != 5
        || parts[0] != "derived"
        || !parts[1..4].iter().all(|p| segment(p))
        || parts[3] != input.asset_id
        || parts[4] != "transcription.md"
        || input.provider.is_empty()
        || input.provider.len() > 1024
        || input.provider.contains('\0')
        || input.updated_at.len() > 40
        || chrono::DateTime::parse_from_rfc3339(&input.updated_at).is_err()
        || input
            .warning
            .as_ref()
            .is_some_and(|v| v.len() > 4096 || v.contains('\0'))
    {
        return Err("转写结果引用无效".into());
    }
    Ok(input)
}
pub(super) async fn run(app: AppHandle, value: Value) -> Result<Value, String> {
    let input = parse(value)?;
    let asset = get_asset_by_id(
        app.clone(),
        app.state::<AssetCatalog>(),
        input.asset_id.clone(),
    )
    .await?
    .ok_or("转写资产已删除")?;
    let normalized = asset.path.replace('\\', "/");
    let parts: Vec<_> = normalized.split('/').collect();
    if parts.len() < 3
        || !segment(parts[0])
        || !segment(parts[1])
        || input.path
            != format!(
                "derived/{}/{}/{}/transcription.md",
                parts[0], parts[1], asset.id
            )
    {
        return Err("转写结果与当前资产不匹配".into());
    }
    let asset = update_asset_derived_data(
        app.clone(),
        app.state::<AssetCatalog>(),
        input.asset_id,
        "transcription".into(),
        DerivedDataInfo {
            path: Some(input.path),
            updated_at: input.updated_at,
            provider: Some(input.provider),
            error: None,
            warning: input.warning,
        },
    )
    .await?;
    serde_json::to_value(asset).map_err(|error| error.to_string())
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn transcription_reference_is_bound_and_bounded() {
        let valid = json!({"assetId":"asset", "path":"derived/audio/2026/asset/transcription.md", "provider":"profile:model", "updatedAt":"2026-11-08T00:00:00Z", "warning":"部分内容为空"});
        assert!(parse(valid.clone()).is_ok());
        for path in [
            "../escape",
            "derived/audio/2026/other/transcription.md",
            "derived/audio/2026/asset/../transcription.md",
            "C:/transcription.md",
        ] {
            let mut value = valid.clone();
            value["path"] = json!(path);
            assert!(parse(value).is_err());
        }
        let mut value = valid.clone();
        value["warning"] = json!("x".repeat(4097));
        assert!(parse(value).is_err());
        let mut value = valid;
        value["key"] = json!("other");
        assert!(parse(value).is_err());
    }
}
