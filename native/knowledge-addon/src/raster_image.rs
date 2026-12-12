// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

use image::{
    AnimationDecoder, DynamicImage, GenericImageView, ImageDecoder, ImageFormat, ImageReader,
};
use napi::bindgen_prelude::*;
use napi_derive::napi;
use serde::Deserialize;
use std::io::Cursor;
use std::sync::{Arc, Mutex};
use tokio_util::sync::CancellationToken;

const MAX_INPUT: usize = 64 * 1024 * 1024;
const MAX_PIXELS: u64 = 32 * 1024 * 1024;
fn error(value: impl std::fmt::Display) -> Error {
    Error::from_reason(value.to_string())
}
fn check(cancel: &CancellationToken) -> Result<()> {
    if cancel.is_cancelled() {
        return Err(error("图片操作已取消"));
    }
    Ok(())
}
#[napi(object)]
pub struct RasterDimensions {
    pub width: u32,
    pub height: u32,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct EncodeOptions {
    start_y: Option<u32>,
    end_y: Option<u32>,
    width: Option<u32>,
    height: Option<u32>,
    format: Option<String>,
    quality: Option<f32>,
}

/** One decoded bitmap per operation group. All codecs and pixel loops run off the JS thread. */
#[napi]
pub struct RasterImageRuntime {
    image: Arc<Mutex<Option<LoadedImage>>>,
    cancel: CancellationToken,
}
#[napi]
impl RasterImageRuntime {
    #[napi(constructor)]
    pub fn new() -> Self {
        Self {
            image: Arc::new(Mutex::new(None)),
            cancel: CancellationToken::new(),
        }
    }
    #[napi]
    pub fn close(&self) {
        self.cancel.cancel();
        if let Ok(mut image) = self.image.try_lock() {
            *image = None;
        }
    }
    #[napi]
    pub async fn load(&self, input: Buffer) -> Result<RasterDimensions> {
        if input.len() > MAX_INPUT {
            return Err(error("图片超过 64 MiB，请缩小图片后重试"));
        }
        let state = self.image.clone();
        let cancel = self.cancel.clone();
        // Copy before moving into spawn_blocking so the JS-owned buffer need not outlive native work.
        let bytes = input.to_vec();
        tokio::task::spawn_blocking(move || {
            check(&cancel)?;
            let mut reader = ImageReader::new(Cursor::new(bytes.as_slice()))
                .with_guessed_format()
                .map_err(error)?;
            let mut limits = image::Limits::default();
            limits.max_image_width = Some(50000);
            limits.max_image_height = Some(50000);
            limits.max_alloc = Some(MAX_PIXELS * 8);
            reader.limits(limits);
            let format = reader.format();
            let mut decoder = reader.into_decoder().map_err(error)?;
            let (width, height) = decoder.dimensions();
            if width == 0 || height == 0 || u64::from(width) * u64::from(height) > MAX_PIXELS {
                return Err(error("图片像素过多，请缩小图片后重试"));
            }
            let orientation = decoder.orientation().map_err(error)?;
            let mut bitmap = DynamicImage::from_decoder(decoder).map_err(error)?;
            check(&cancel)?;
            bitmap.apply_orientation(orientation);
            let result = RasterDimensions {
                width: bitmap.width(),
                height: bitmap.height(),
            };
            let mut image = state.lock().map_err(error)?;
            check(&cancel)?;
            *image = Some(LoadedImage {
                bitmap: DynamicImage::ImageRgba8(bitmap.into_rgba8()),
                source: format
                    .filter(|f| {
                        matches!(f, ImageFormat::Gif | ImageFormat::WebP | ImageFormat::Png)
                    })
                    .map(|f| (f, bytes)),
                orientation,
            });
            Ok(result)
        })
        .await
        .map_err(error)?
    }
    #[napi]
    pub async fn row_variances(&self) -> Result<Vec<f64>> {
        let state = self.image.clone();
        let cancel = self.cancel.clone();
        tokio::task::spawn_blocking(move || {
            check(&cancel)?;
            let guard = state.lock().map_err(error)?;
            let bitmap = guard.as_ref().ok_or_else(|| error("图片已释放"))?;
            let rgba = bitmap
                .bitmap
                .as_rgba8()
                .ok_or_else(|| error("图片像素格式无效"))?;
            let width = rgba.width() as usize;
            let mut rows = Vec::with_capacity(rgba.height() as usize);
            for (y, row) in rgba.as_raw().chunks_exact(width * 4).enumerate() {
                if y % 64 == 0 {
                    check(&cancel)?;
                }
                // Match the shared browser planner's luminance variance, including alpha handling.
                let gray = |pixel: &[u8]| {
                    0.299 * f64::from(pixel[0])
                        + 0.587 * f64::from(pixel[1])
                        + 0.114 * f64::from(pixel[2])
                };
                let mean = row.chunks_exact(4).map(gray).sum::<f64>() / width as f64;
                rows.push(
                    row.chunks_exact(4)
                        .map(|p| (gray(p) - mean).powi(2))
                        .sum::<f64>()
                        / width as f64,
                );
            }
            check(&cancel)?;
            Ok(rows)
        })
        .await
        .map_err(error)?
    }
    #[napi]
    pub async fn encode(&self, configuration: String) -> Result<Buffer> {
        let options: EncodeOptions = serde_json::from_str(&configuration).map_err(error)?;
        let state = self.image.clone();
        let cancel = self.cancel.clone();
        tokio::task::spawn_blocking(move || {
            check(&cancel)?;
            let guard = state.lock().map_err(error)?;
            let loaded = guard.as_ref().ok_or_else(|| error("图片已释放"))?;
            let original = &loaded.bitmap;
            let start = options.start_y.unwrap_or(0);
            let end = options.end_y.unwrap_or(original.height());
            if start >= end || end > original.height() {
                return Err(error("图片裁剪范围无效"));
            }
            let width = options.width.unwrap_or(original.width());
            let height = options.height.unwrap_or(end - start);
            if width == 0
                || height == 0
                || width > original.width()
                || height > end - start
                || u64::from(width) * u64::from(height) > MAX_PIXELS
            {
                return Err(error("图片输出尺寸无效"));
            }
            let quality = options.quality.unwrap_or(0.85);
            if !quality.is_finite() || !(0.1..=1.0).contains(&quality) {
                return Err(error("图片质量需在 0.1 到 1 之间"));
            }
            if options.format.as_deref() == Some("webp") && start == 0 && end == original.height() {
                if let Some(data) = loaded.animated_webp(width, height, quality, &cancel)? {
                    return Ok(data.into());
                }
            }
            let mut bitmap = original.crop_imm(0, start, original.width(), end - start);
            // Canvas composites JPEG over white before resampling. Resizing unassociated RGBA first
            // produces dark fringes at the boundary between transparent and opaque pixels.
            if options.format.as_deref() == Some("jpeg") {
                let mut rgba = bitmap.into_rgba8();
                for pixel in rgba.pixels_mut() {
                    let alpha = u32::from(pixel[3]);
                    for i in 0..3 {
                        pixel[i] =
                            ((u32::from(pixel[i]) * alpha + 255 * (255 - alpha) + 127) / 255) as u8;
                    }
                    pixel[3] = 255;
                }
                bitmap = DynamicImage::ImageRgba8(rgba);
            }
            if bitmap.dimensions() != (width, height) {
                if options.format.as_deref() == Some("jpeg") {
                    bitmap =
                        bitmap.resize_exact(width, height, image::imageops::FilterType::Lanczos3);
                } else {
                    bitmap =
                        DynamicImage::ImageRgba8(resize_rgba(bitmap.into_rgba8(), width, height));
                }
            }
            check(&cancel)?;
            let mut encoded = Vec::new();
            match options.format.as_deref().unwrap_or("png") {
                "png" => bitmap
                    .write_to(&mut Cursor::new(&mut encoded), ImageFormat::Png)
                    .map_err(error)?,
                "jpeg" => {
                    let mut rgba = bitmap.into_rgba8();
                    for pixel in rgba.pixels_mut() {
                        let alpha = u32::from(pixel[3]);
                        for i in 0..3 {
                            pixel[i] = ((u32::from(pixel[i]) * alpha + 255 * (255 - alpha) + 127)
                                / 255) as u8;
                        }
                        pixel[3] = 255;
                    }
                    let rgb = DynamicImage::ImageRgba8(rgba).into_rgb8();
                    image::codecs::jpeg::JpegEncoder::new_with_quality(
                        &mut encoded,
                        (quality * 100.0).round() as u8,
                    )
                    .encode_image(&rgb)
                    .map_err(error)?;
                }
                "webp" => {
                    let rgba = bitmap.into_rgba8();
                    encoded = webp::Encoder::from_rgba(rgba.as_raw(), width, height)
                        .encode(quality * 100.0)
                        .to_vec();
                }
                _ => return Err(error("不支持的图片输出格式")),
            }
            check(&cancel)?;
            if encoded.len() > MAX_INPUT {
                return Err(error("图片输出超过 64 MiB"));
            }
            Ok(encoded.into())
        })
        .await
        .map_err(error)?
    }
}

struct LoadedImage {
    bitmap: DynamicImage,
    source: Option<(ImageFormat, Vec<u8>)>,
    orientation: image::metadata::Orientation,
}

fn resize_rgba(mut rgba: image::RgbaImage, width: u32, height: u32) -> image::RgbaImage {
    // Resample associated alpha like Canvas; straight RGBA interpolation darkens edges.

    for pixel in rgba.pixels_mut() {
        let alpha = u32::from(pixel[3]);
        for i in 0..3 {
            pixel[i] = ((u32::from(pixel[i]) * alpha + 127) / 255) as u8;
        }
    }
    let mut resized =
        image::imageops::resize(&rgba, width, height, image::imageops::FilterType::Lanczos3);
    for pixel in resized.pixels_mut() {
        let alpha = u32::from(pixel[3]);
        for i in 0..3 {
            pixel[i] = if alpha == 0 {
                0
            } else {
                ((u32::from(pixel[i]) * 255 + alpha / 2) / alpha).min(255) as u8
            };
        }
    }
    resized
}
impl LoadedImage {
    fn animated_webp(
        &self,
        width: u32,
        height: u32,
        quality: f32,
        cancel: &CancellationToken,
    ) -> Result<Option<Vec<u8>>> {
        let Some((format, bytes)) = &self.source else {
            return Ok(None);
        };
        let reader = Cursor::new(bytes.as_slice());
        let (loops, frames) = match format {
            ImageFormat::Gif => {
                let decoder = image::codecs::gif::GifDecoder::new(reader).map_err(error)?;
                (decoder.loop_count(), decoder.into_frames())
            }
            ImageFormat::WebP => {
                let decoder = image::codecs::webp::WebPDecoder::new(reader).map_err(error)?;
                if !decoder.has_animation() {
                    return Ok(None);
                }
                (decoder.loop_count(), decoder.into_frames())
            }
            ImageFormat::Png => {
                let decoder = image::codecs::png::PngDecoder::new(reader).map_err(error)?;
                if !decoder.is_apng().map_err(error)? {
                    return Ok(None);
                }
                let decoder = decoder.apng().map_err(error)?;
                (decoder.loop_count(), decoder.into_frames())
            }
            _ => return Ok(None),
        };
        let loops = match loops {
            image::metadata::LoopCount::Infinite => 0,
            image::metadata::LoopCount::Finite(n) => u16::try_from(n.get()).map_err(error)?,
        };
        // Stream composited frames into WebP RIFF; retaining all decoded frames is costly.
        let mut out = b"RIFF\0\0\0\0WEBPVP8X\x0a\0\0\0\x02\0\0\0".to_vec();
        let canvas = [
            &(width - 1).to_le_bytes()[..3],
            &(height - 1).to_le_bytes()[..3],
        ]
        .concat();
        out.extend(&canvas);
        out.extend(b"ANIM\x06\0\0\0\0\0\0\0");
        out.extend(loops.to_le_bytes());
        let mut count = 0;
        for frame in frames {
            check(cancel)?;
            let frame = frame.map_err(error)?;
            let delay = std::time::Duration::from(frame.delay()).as_millis();
            if delay > 0xffffff {
                return Err(error("动图帧时长超过 WebP 上限"));
            }
            let mut bitmap = DynamicImage::ImageRgba8(frame.into_buffer());
            bitmap.apply_orientation(self.orientation);
            let mut rgba = bitmap.into_rgba8();
            if rgba.dimensions() != (width, height) {
                rgba = resize_rgba(rgba, width, height);
            }
            let still = webp::Encoder::from_rgba(&rgba, width, height)
                .encode_simple(false, quality * 100.0)
                .map_err(|e| error(format!("WebP 编码失败: {e:?}")))?;
            // libwebp emits a VP8X header before ALPH + VP8 for transparent frames.
            let payload = if &still[12..16] == b"VP8X" {
                out[20] |= 0x10;
                &still[30..]
            } else {
                &still[12..]
            };
            if out.len() + 24 + payload.len() > MAX_INPUT {
                return Err(error("图片输出超过 64 MiB"));
            }
            out.extend(b"ANMF");
            out.extend((16 + payload.len() as u32).to_le_bytes());
            out.extend([0; 6]);
            out.extend(&canvas);
            out.extend(&(delay as u32).to_le_bytes()[..3]);
            out.push(2); // Replace the entire canvas, including transparent pixels.
            out.extend(payload);
            count += 1;
        }
        if count < 2 {
            return Ok(None);
        }
        let size = (out.len() - 8) as u32;
        out[4..8].copy_from_slice(&size.to_le_bytes());
        Ok(Some(out))
    }
}
