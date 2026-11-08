// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
//! Native media inspection and OS recycling. Asset files and indexes are owned by Bun.
use base64::{engine::general_purpose, Engine as _};
use image::DynamicImage;
use lofty::file::{AudioFile, TaggedFileExt};
use lofty::probe::Probe;
use serde::Deserialize;
use serde_json::{json, Value};
use std::io::Cursor;
use std::path::PathBuf;
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Inspection {
    path: PathBuf,
    asset_type: Kind,
    generate_thumbnail: bool,
}
#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Image,
    Audio,
    Video,
    Document,
    Other,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Trash {
    path: PathBuf,
}
fn thumbnail(image: DynamicImage) -> Result<Option<String>, String> {
    if image.width() <= 400 && image.height() <= 400 {
        return Ok(None);
    }
    let image = image
        .resize_to_fill(400, 400, image::imageops::FilterType::Lanczos3)
        .to_rgb8();
    let mut output = Cursor::new(Vec::new());
    image
        .write_to(&mut output, image::ImageFormat::Jpeg)
        .map_err(|e| e.to_string())?;
    Ok(Some(general_purpose::STANDARD.encode(output.into_inner())))
}
fn inspect_media(request: Inspection) -> Result<Value, String> {
    if !request.path.is_absolute() || !request.path.is_file() {
        return Err("媒体文件路径无效".into());
    }
    let mut metadata = json!({});
    let mut preview = None;
    match request.asset_type {
        Kind::Image => {
            if let Ok(image) = image::open(&request.path) {
                metadata = json!({"width":image.width(),"height":image.height()});
                if request.generate_thumbnail {
                    preview = thumbnail(image)?;
                }
            }
        }
        Kind::Audio => {
            if let Ok(file) = Probe::open(&request.path).and_then(|p| p.read()) {
                let duration = file.properties().duration().as_secs_f64();
                metadata = json!({"duration":duration});
                if request.generate_thumbnail {
                    let picture = file
                        .primary_tag()
                        .or_else(|| file.first_tag())
                        .and_then(|tag| tag.pictures().first());
                    if let Some(picture) = picture {
                        if let Ok(image) = image::load_from_memory(picture.data()) {
                            preview = thumbnail(image)?;
                        }
                    }
                }
            }
        }
        _ => {}
    }
    Ok(json!({"metadata":metadata,"thumbnailBase64":preview}))
}
pub(super) async fn inspect(params: Value) -> Result<Value, String> {
    let request = serde_json::from_value(params).map_err(|_| "媒体检查参数无效".to_string())?;
    tauri::async_runtime::spawn_blocking(move || inspect_media(request))
        .await
        .map_err(|e| e.to_string())?
}
pub(super) async fn trash(params: Value) -> Result<Value, String> {
    let request: Trash =
        serde_json::from_value(params).map_err(|_| "回收站参数无效".to_string())?;
    if !request.path.is_absolute() {
        return Err("回收站路径无效".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        trash::delete(request.path)
            .map(|_| Value::Null)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn native_inspection_returns_dimensions_and_a_bounded_preview_without_writing_asset_files() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("image.png");
        image::RgbImage::new(800, 600).save(&file).unwrap();
        let result = inspect_media(Inspection {
            path: file,
            asset_type: Kind::Image,
            generate_thumbnail: true,
        })
        .unwrap();
        assert_eq!(result["metadata"], json!({"width":800,"height":600}));
        let bytes = general_purpose::STANDARD
            .decode(result["thumbnailBase64"].as_str().unwrap())
            .unwrap();
        let preview = image::load_from_memory(&bytes).unwrap();
        assert_eq!((preview.width(), preview.height()), (400, 400));
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }
    #[test]
    fn rejects_redirectable_command_fields_and_relative_media_paths() {
        assert!(serde_json::from_value::<Inspection>(
            json!({"path":"fixture","assetType":"image","generateThumbnail":false,"root":"escape"})
        )
        .is_err());
        assert!(inspect_media(Inspection {
            path: "relative.png".into(),
            asset_type: Kind::Image,
            generate_thumbnail: false
        })
        .is_err());
    }
}
