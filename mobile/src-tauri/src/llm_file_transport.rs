use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use reqwest::{
    header::{HeaderMap, HeaderName, HeaderValue},
    Method,
};
use serde::{Deserialize, Serialize};
use tauri::AppHandle;
use tokio::{io::AsyncReadExt, sync::Mutex as AsyncMutex};
use tokio_util::{io::ReaderStream, sync::CancellationToken};

use crate::asset_manager::{self, AssetManagerState};

const MAX_PATH_LENGTH: usize = 4096;
const MAX_CONTENT_TYPE_LENGTH: usize = 255;
const MAX_RESPONSE_SIZE: usize = 128 * 1024 * 1024;
// Keep these inline limits aligned with the desktop chat request budget.
const MAX_INLINE_FILE_BYTES: u64 = 12 * 1024 * 1024;
const MAX_INLINE_TOTAL_BYTES: u64 = 16 * 1024 * 1024;

#[derive(Default)]
pub struct NativeRequestState {
    requests: Mutex<HashMap<String, CancellationToken>>,
}

#[derive(Default)]
pub struct NativeStreamState {
    streams: AsyncMutex<HashMap<String, Arc<AsyncMutex<ActiveNativeStream>>>>,
}

struct ActiveNativeStream {
    response: reqwest::Response,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeFileRequest {
    request_id: String,
    method: String,
    url: String,
    headers: HashMap<String, String>,
    body: NativeRequestBody,
    timeout_ms: Option<u64>,
    network: Option<NativeNetworkOptions>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct NativeNetworkOptions {
    proxy_url: Option<String>,
    relax_invalid_certs: Option<bool>,
    http1_only: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
enum NativeRequestBody {
    Json { value: serde_json::Value },
    Multipart { parts: Vec<MultipartPart> },
    FileRef { r#ref: FileReference },
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case", deny_unknown_fields)]
enum FileReference {
    LocalFileRef {
        path: String,
        #[serde(rename = "contentType")]
        content_type: Option<String>,
    },
    ManagedAssetRef {
        #[serde(rename = "assetId")]
        asset_id: String,
    },
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct MultipartPart {
    name: String,
    body: MultipartPartBody,
    filename: Option<String>,
    content_type: Option<String>,
    headers: Option<HashMap<String, String>>,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
enum MultipartPartBody {
    Text { value: String },
    Bytes { base64: String },
    FileRef { r#ref: FileReference },
}

struct ResolvedFileReference {
    path: PathBuf,
    content_type: Option<String>,
    filename: String,
    size_bytes: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeFileResponse {
    status: u16,
    status_text: String,
    headers: HashMap<String, String>,
    body: Vec<u8>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeStreamResponseStart {
    status: u16,
    status_text: String,
    headers: HashMap<String, String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error_body: Option<Vec<u8>>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeStreamChunk {
    body: Vec<u8>,
    done: bool,
}

#[tauri::command]
pub async fn send_llm_file_request(
    app: AppHandle,
    request: NativeFileRequest,
    state: tauri::State<'_, NativeRequestState>,
    asset_state: tauri::State<'_, AssetManagerState>,
) -> Result<NativeFileResponse, String> {
    validate_request(&request)?;
    let cancellation = register_request(&state, &request.request_id)?;
    let request_id = request.request_id.clone();
    let result = tokio::select! {
        _ = cancellation.cancelled() => Err("Native file request cancelled".to_string()),
        result = execute_request(&app, asset_state.inner(), request, cancellation.clone()) => result,
    };

    remove_request(&state, &request_id);
    result
}

#[tauri::command]
pub async fn start_llm_stream_request(
    app: AppHandle,
    request: NativeFileRequest,
    state: tauri::State<'_, NativeRequestState>,
    stream_state: tauri::State<'_, NativeStreamState>,
    asset_state: tauri::State<'_, AssetManagerState>,
) -> Result<NativeStreamResponseStart, String> {
    validate_request(&request)?;
    let cancellation = register_request(&state, &request.request_id)?;
    let request_id = request.request_id.clone();
    let result = send_request(&app, asset_state.inner(), request, cancellation.clone()).await;
    let response = match result {
        Ok(response) => response,
        Err(error) => {
            remove_request(&state, &request_id);
            return Err(error);
        }
    };
    let status = response.status();
    let status_text = status.canonical_reason().unwrap_or_default().to_string();
    let headers = response_headers(&response);
    if !status.is_success() {
        let error_body = tokio::select! {
            _ = cancellation.cancelled() => Err("Native stream request cancelled".to_string()),
            result = read_limited_response(response) => result,
        };
        remove_request(&state, &request_id);
        return error_body.map(|error_body| NativeStreamResponseStart {
            status: status.as_u16(),
            status_text,
            headers,
            error_body: Some(error_body),
        });
    }

    let start = NativeStreamResponseStart {
        status: status.as_u16(),
        status_text,
        headers,
        error_body: None,
    };
    let mut streams = stream_state.streams.lock().await;
    if cancellation.is_cancelled() {
        remove_request(&state, &request_id);
        return Err("Native stream request cancelled".into());
    }
    streams.insert(
        request_id,
        Arc::new(AsyncMutex::new(ActiveNativeStream { response })),
    );
    Ok(start)
}

#[tauri::command]
pub async fn read_llm_stream_chunk(
    request_id: String,
    state: tauri::State<'_, NativeRequestState>,
    stream_state: tauri::State<'_, NativeStreamState>,
) -> Result<NativeStreamChunk, String> {
    let cancellation = state
        .requests
        .lock()
        .map_err(|_| "Native request state is unavailable".to_string())?
        .get(&request_id)
        .cloned()
        .ok_or_else(|| "Native stream request was not found".to_string())?;

    // Clone the per-stream entry while holding the registry lock, then release
    // the registry before awaiting network I/O. Independent conversations can
    // therefore read their streams concurrently, while reads for the same
    // request remain serialized by the entry mutex.
    let stream = stream_state
        .streams
        .lock()
        .await
        .get(&request_id)
        .cloned()
        .ok_or_else(|| "Native stream response was not found".to_string())?;
    let result = {
        let mut stream = stream.lock().await;
        tokio::select! {
            _ = cancellation.cancelled() => Err("Native stream request cancelled".to_string()),
            result = stream.response.chunk() => result
                .map_err(|error| format!("Failed to read native stream response: {error}")),
        }
    };

    match result {
        Ok(Some(chunk)) => Ok(NativeStreamChunk {
            body: chunk.to_vec(),
            done: false,
        }),
        Ok(None) => {
            stream_state.streams.lock().await.remove(&request_id);
            remove_request(&state, &request_id);
            Ok(NativeStreamChunk {
                body: Vec::new(),
                done: true,
            })
        }
        Err(error) => {
            stream_state.streams.lock().await.remove(&request_id);
            remove_request(&state, &request_id);
            Err(error)
        }
    }
}

#[tauri::command]
pub async fn cancel_llm_stream_request(
    request_id: String,
    state: tauri::State<'_, NativeRequestState>,
    stream_state: tauri::State<'_, NativeStreamState>,
) -> Result<bool, String> {
    let request_removed = cancel_and_remove_native_request(&request_id, &state)?;
    let stream_removed = stream_state
        .streams
        .lock()
        .await
        .remove(&request_id)
        .is_some();
    Ok(request_removed || stream_removed)
}

#[tauri::command]
pub fn cancel_llm_file_request(
    request_id: String,
    state: tauri::State<'_, NativeRequestState>,
) -> Result<bool, String> {
    cancel_native_request(request_id, &state)
}

fn register_request(
    state: &NativeRequestState,
    request_id: &str,
) -> Result<CancellationToken, String> {
    let cancellation = CancellationToken::new();
    let mut requests = state
        .requests
        .lock()
        .map_err(|_| "Native request state is unavailable".to_string())?;
    if requests
        .insert(request_id.to_string(), cancellation.clone())
        .is_some()
    {
        return Err("A native request with this id is already running".into());
    }
    Ok(cancellation)
}

fn remove_request(state: &NativeRequestState, request_id: &str) {
    if let Ok(mut requests) = state.requests.lock() {
        requests.remove(request_id);
    }
}

fn cancel_and_remove_native_request(
    request_id: &str,
    state: &NativeRequestState,
) -> Result<bool, String> {
    let mut requests = state
        .requests
        .lock()
        .map_err(|_| "Native request state is unavailable".to_string())?;
    if let Some(token) = requests.remove(request_id) {
        token.cancel();
        return Ok(true);
    }
    Ok(false)
}

fn cancel_native_request(request_id: String, state: &NativeRequestState) -> Result<bool, String> {
    let requests = state
        .requests
        .lock()
        .map_err(|_| "Native request state is unavailable".to_string())?;
    if let Some(token) = requests.get(&request_id) {
        token.cancel();
        return Ok(true);
    }
    Ok(false)
}

fn validate_request(request: &NativeFileRequest) -> Result<(), String> {
    if request.request_id.is_empty() || request.request_id.len() > 255 {
        return Err("Invalid native request id".into());
    }
    let url = reqwest::Url::parse(&request.url).map_err(|_| "Invalid upstream URL")?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("Unsupported upstream URL scheme".into());
    }
    Method::from_bytes(request.method.as_bytes()).map_err(|_| "Unsupported HTTP method")?;
    parse_headers(&request.headers)?;
    Ok(())
}

async fn execute_request(
    app: &AppHandle,
    asset_state: &AssetManagerState,
    request: NativeFileRequest,
    cancellation: CancellationToken,
) -> Result<NativeFileResponse, String> {
    let response = send_request(app, asset_state, request, cancellation.clone()).await?;
    let status = response.status();
    let headers = response_headers(&response);
    let body = tokio::select! {
        _ = cancellation.cancelled() => return Err("Native file request cancelled".into()),
        result = read_limited_response(response) => result?,
    };

    Ok(NativeFileResponse {
        status: status.as_u16(),
        status_text: status.canonical_reason().unwrap_or_default().to_string(),
        headers,
        body,
    })
}

async fn send_request(
    app: &AppHandle,
    asset_state: &AssetManagerState,
    mut request: NativeFileRequest,
    cancellation: CancellationToken,
) -> Result<reqwest::Response, String> {
    let mut builder = reqwest::Client::builder();
    if let Some(timeout_ms) = request.timeout_ms.filter(|value| *value > 0) {
        builder = builder.timeout(Duration::from_millis(timeout_ms));
    }
    if let Some(network) = &request.network {
        if network.relax_invalid_certs.unwrap_or(false) {
            builder = builder.danger_accept_invalid_certs(true);
        }
        if network.http1_only.unwrap_or(false) {
            builder = builder.http1_only();
        }
        if let Some(proxy_url) = network
            .proxy_url
            .as_deref()
            .filter(|value| !value.is_empty())
        {
            builder = builder
                .proxy(reqwest::Proxy::all(proxy_url).map_err(|_| "Invalid native proxy URL")?);
        }
    }
    let client = builder
        .build()
        .map_err(|_| "Failed to initialize native HTTP client".to_string())?;
    let method = Method::from_bytes(request.method.as_bytes())
        .map_err(|_| "Unsupported HTTP method".to_string())?;
    let headers = parse_headers(&request.headers)?;
    let mut outgoing = client.request(method, &request.url).headers(headers);

    outgoing = match &mut request.body {
        NativeRequestBody::Json { value } => {
            let mut inline_remaining = MAX_INLINE_TOTAL_BYTES;
            expand_json_file_refs(app, asset_state, value, false, &mut inline_remaining).await?;
            outgoing.json(value)
        }
        NativeRequestBody::FileRef { r#ref } => {
            let resolved = resolve_file_reference(app, asset_state, r#ref).await?;
            let file = tokio::fs::File::open(&resolved.path)
                .await
                .map_err(|_| "Failed to read top-level file reference".to_string())?;
            let body = reqwest::Body::wrap_stream(ReaderStream::new(file));
            if let Some(content_type) = &resolved.content_type {
                outgoing = outgoing.header(reqwest::header::CONTENT_TYPE, content_type);
            }
            outgoing.body(body)
        }
        NativeRequestBody::Multipart { parts } => {
            let form = build_multipart_form(app, asset_state, std::mem::take(parts)).await?;
            outgoing.multipart(form)
        }
    };

    tokio::select! {
        _ = cancellation.cancelled() => Err("Native file request cancelled".into()),
        result = outgoing.send() => result.map_err(|error| format!("Native file request failed: {error}")),
    }
}

async fn read_limited_response(mut response: reqwest::Response) -> Result<Vec<u8>, String> {
    let mut result = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| format!("Failed to read native response: {error}"))?
    {
        if result.len().saturating_add(chunk.len()) > MAX_RESPONSE_SIZE {
            return Err("Native response exceeds the size limit".into());
        }
        result.extend_from_slice(&chunk);
    }
    Ok(result)
}

async fn expand_json_file_refs(
    app: &AppHandle,
    asset_state: &AssetManagerState,
    value: &mut serde_json::Value,
    raw_base64: bool,
    inline_remaining: &mut u64,
) -> Result<(), String> {
    match value {
        serde_json::Value::Object(map) => {
            if matches!(
                map.get("kind").and_then(serde_json::Value::as_str),
                Some("local-file-ref" | "managed-asset-ref")
            ) {
                let file_ref =
                    serde_json::from_value::<FileReference>(serde_json::Value::Object(map.clone()))
                        .map_err(|_| "Invalid tagged file reference".to_string())?;
                let resolved = resolve_file_reference(app, asset_state, &file_ref).await?;
                let max_raw_bytes = MAX_INLINE_FILE_BYTES.min(*inline_remaining) / 4 * 3;
                let oversized = || {
                    format!(
                        "附件「{}」超出内联媒体大小限制。请压缩、剪成片段，或减少本次发送的附件。",
                        resolved.filename
                    )
                };
                if resolved.size_bytes > max_raw_bytes {
                    return Err(oversized());
                }
                let file = tokio::fs::File::open(&resolved.path)
                    .await
                    .map_err(|_| "Failed to open tagged file reference".to_string())?;
                let mut bytes = Vec::new();
                file.take(max_raw_bytes + 1)
                    .read_to_end(&mut bytes)
                    .await
                    .map_err(|_| "Failed to read tagged file reference".to_string())?;
                if bytes.len() as u64 > max_raw_bytes {
                    return Err(oversized());
                }
                *inline_remaining -= (bytes.len() as u64).div_ceil(3) * 4;
                let content_type = resolved
                    .content_type
                    .as_deref()
                    .unwrap_or("application/octet-stream");
                *value = serde_json::Value::String(encode_json_file_bytes(
                    &bytes,
                    content_type,
                    raw_base64,
                ));
                return Ok(());
            }
            for (key, child) in map.iter_mut() {
                Box::pin(expand_json_file_refs(
                    app,
                    asset_state,
                    child,
                    key == "data",
                    inline_remaining,
                ))
                .await?;
            }
        }
        serde_json::Value::String(text) => {
            let base64 = if raw_base64 {
                Some(text.as_str())
            } else {
                text.strip_prefix("data:")
                    .and_then(|value| value.split_once(";base64,"))
                    .map(|(_, data)| data)
            };
            if let Some(base64) = base64 {
                let bytes = base64.len() as u64;
                if bytes > MAX_INLINE_FILE_BYTES || bytes > *inline_remaining {
                    return Err("本次请求的内联媒体过大。请压缩、剪成片段，或减少附件。".into());
                }
                *inline_remaining -= bytes;
            }
        }
        serde_json::Value::Array(values) => {
            for child in values {
                Box::pin(expand_json_file_refs(
                    app,
                    asset_state,
                    child,
                    false,
                    inline_remaining,
                ))
                .await?;
            }
        }
        _ => {}
    }
    Ok(())
}

fn encode_json_file_bytes(bytes: &[u8], content_type: &str, raw_base64: bool) -> String {
    let encoded = STANDARD.encode(bytes);
    if raw_base64 {
        encoded
    } else {
        format!("data:{content_type};base64,{encoded}")
    }
}

async fn build_multipart_form(
    app: &AppHandle,
    asset_state: &AssetManagerState,
    parts: Vec<MultipartPart>,
) -> Result<reqwest::multipart::Form, String> {
    let mut form = reqwest::multipart::Form::new();
    for part in parts {
        if part.name.is_empty() || part.name.len() > 1024 {
            return Err("Invalid multipart part name".into());
        }
        let mut request_part = match part.body {
            MultipartPartBody::Text { value } => reqwest::multipart::Part::text(value),
            MultipartPartBody::Bytes { base64 } => reqwest::multipart::Part::bytes(
                STANDARD
                    .decode(base64)
                    .map_err(|_| "Invalid multipart byte payload".to_string())?,
            ),
            MultipartPartBody::FileRef { r#ref } => {
                let resolved = resolve_file_reference(app, asset_state, &r#ref).await?;
                let file = tokio::fs::File::open(&resolved.path)
                    .await
                    .map_err(|_| "Failed to read multipart file reference".to_string())?;
                let body = reqwest::Body::wrap_stream(ReaderStream::new(file));
                let mut request_part =
                    reqwest::multipart::Part::stream_with_length(body, resolved.size_bytes);
                if part.filename.is_none() {
                    request_part = request_part.file_name(resolved.filename);
                }
                if part.content_type.is_none() {
                    if let Some(content_type) = resolved.content_type.as_deref() {
                        request_part = request_part
                            .mime_str(content_type)
                            .map_err(|_| "Invalid multipart content type".to_string())?;
                    }
                }
                request_part
            }
        };
        if let Some(filename) = part.filename {
            request_part = request_part.file_name(filename);
        }
        if let Some(content_type) = part.content_type {
            request_part = request_part
                .mime_str(&content_type)
                .map_err(|_| "Invalid multipart content type".to_string())?;
        }
        if let Some(headers) = part.headers {
            request_part = request_part.headers(parse_headers(&headers)?);
        }
        form = form.part(part.name, request_part);
    }
    Ok(form)
}

fn validate_file_ref(file_ref: &FileReference) -> Result<(), String> {
    match file_ref {
        FileReference::LocalFileRef { path, content_type } => {
            if path.is_empty()
                || path.len() > MAX_PATH_LENGTH
                || content_type
                    .as_deref()
                    .is_some_and(|value| value.is_empty() || value.len() > MAX_CONTENT_TYPE_LENGTH)
            {
                return Err("Invalid tagged local file reference".into());
            }
        }
        FileReference::ManagedAssetRef { asset_id } => {
            if asset_id.is_empty() || asset_id.len() > 255 {
                return Err("Invalid managed asset reference".into());
            }
        }
    }
    Ok(())
}

async fn resolve_file_reference(
    app: &AppHandle,
    asset_state: &AssetManagerState,
    file_ref: &FileReference,
) -> Result<ResolvedFileReference, String> {
    validate_file_ref(file_ref)?;
    match file_ref {
        FileReference::LocalFileRef { path, content_type } => {
            let path = PathBuf::from(path);
            let metadata = tokio::fs::metadata(&path)
                .await
                .map_err(|_| "Failed to inspect local file reference".to_string())?;
            if !metadata.is_file() {
                return Err("Local file reference is not a file".into());
            }
            let filename = path
                .file_name()
                .map(|value| value.to_string_lossy().into_owned())
                .filter(|value| !value.is_empty())
                .unwrap_or_else(|| "upload.bin".into());
            Ok(ResolvedFileReference {
                path,
                content_type: content_type.clone(),
                filename,
                size_bytes: metadata.len(),
            })
        }
        FileReference::ManagedAssetRef { asset_id } => {
            let asset =
                asset_manager::resolve_managed_asset_read(app, asset_state, asset_id).await?;
            let metadata = tokio::fs::metadata(&asset.path)
                .await
                .map_err(|_| "Failed to inspect managed asset".to_string())?;
            if !metadata.is_file() {
                return Err("Managed asset object is not a file".into());
            }
            Ok(ResolvedFileReference {
                path: asset.path,
                content_type: Some(asset.mime_type),
                filename: asset.display_name,
                size_bytes: metadata.len(),
            })
        }
    }
}

fn parse_headers(headers: &HashMap<String, String>) -> Result<HeaderMap, String> {
    let mut parsed = HeaderMap::new();
    for (name, value) in headers {
        if matches!(
            name.to_ascii_lowercase().as_str(),
            "host" | "content-length"
        ) {
            continue;
        }
        let name = HeaderName::from_bytes(name.as_bytes())
            .map_err(|_| "Invalid native request header".to_string())?;
        let value = HeaderValue::from_bytes(value.as_bytes())
            .map_err(|_| "Invalid native request header".to_string())?;
        parsed.append(name, value);
    }
    Ok(parsed)
}

fn response_headers(response: &reqwest::Response) -> HashMap<String, String> {
    response
        .headers()
        .iter()
        .filter_map(|(name, value)| {
            value
                .to_str()
                .ok()
                .map(|value| (name.to_string(), value.to_string()))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_lookalike_file_refs_with_extra_fields() {
        let value = serde_json::json!({
            "kind": "local-file-ref",
            "path": "/tmp/image.png",
            "extra": true
        });
        let result = serde_json::from_value::<FileReference>(value);
        assert!(result.is_err());
    }

    #[test]
    fn accepts_strict_managed_asset_refs_without_path_fields() {
        let value = serde_json::json!({
            "kind": "managed-asset-ref",
            "assetId": "asset-1"
        });
        let result = serde_json::from_value::<FileReference>(value).unwrap();
        assert!(matches!(
            result,
            FileReference::ManagedAssetRef { asset_id } if asset_id == "asset-1"
        ));

        let lookalike = serde_json::json!({
            "kind": "managed-asset-ref",
            "assetId": "asset-1",
            "path": "/private/object"
        });
        assert!(serde_json::from_value::<FileReference>(lookalike).is_err());
    }

    #[test]
    fn encodes_inline_data_without_a_data_url_prefix() {
        assert_eq!(encode_json_file_bytes(b"abc", "image/png", true), "YWJj");
        assert_eq!(
            encode_json_file_bytes(b"abc", "image/png", false),
            "data:image/png;base64,YWJj"
        );
    }

    #[test]
    fn stream_cancellation_removes_and_signals_the_request() {
        let state = NativeRequestState::default();
        let cancellation = register_request(&state, "stream-1").unwrap();

        assert!(cancel_and_remove_native_request("stream-1", &state).unwrap());
        assert!(cancellation.is_cancelled());
        assert!(!state.requests.lock().unwrap().contains_key("stream-1"));
        assert!(!cancel_and_remove_native_request("stream-1", &state).unwrap());
    }

    #[test]
    fn validates_request_url_and_headers() {
        let request = NativeFileRequest {
            request_id: "test".into(),
            method: "POST".into(),
            url: "file:///tmp/secret".into(),
            headers: HashMap::new(),
            body: NativeRequestBody::Json {
                value: serde_json::json!({}),
            },
            timeout_ms: None,
            network: None,
        };
        assert_eq!(
            validate_request(&request).unwrap_err(),
            "Unsupported upstream URL scheme"
        );
    }
}
