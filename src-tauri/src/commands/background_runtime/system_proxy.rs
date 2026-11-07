//! Private OS/PAC discovery for Bun; request bytes and TLS stay in the Worker.
use serde_json::{json, Value};
use std::time::Duration;

fn target(params: &Value) -> Result<String, &'static str> {
    let input = params
        .get("url")
        .and_then(Value::as_str)
        .ok_or("系统代理目标地址无效")?;
    if input.len() > 16 * 1024 {
        return Err("系统代理目标地址过长");
    }
    let url = url::Url::parse(input).map_err(|_| "系统代理目标地址无效")?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("系统代理目标需使用 HTTP/HTTPS 地址");
    }
    Ok(url.to_string())
}

async fn resolve(params: Value) -> Result<String, &'static str> {
    let url = target(&params)?;
    tokio::task::spawn_blocking(move || {
        let mut resolver = proxyres::resolver::Resolver::new();
        resolver
            .get_proxies_for_url(&url)
            .map_err(|_| "读取系统代理配置失败")?;
        if !resolver.wait(Some(Duration::from_secs(20))) {
            return Err("系统代理解析超时，请检查代理配置后重试");
        }
        if resolver.error().is_some() {
            return Err("系统代理解析失败，请检查代理配置后重试");
        }
        let proxies = resolver.proxies();
        if proxies.is_empty() {
            return Err("系统代理未返回可用地址");
        }
        Ok(proxies.join(";"))
    })
    .await
    .map_err(|_| "系统代理解析服务已退出")?
}

pub(super) async fn handle(id: u64, method: &str, params: Value) -> Value {
    let result = if method == "llm.proxy.resolve" {
        resolve(params).await
    } else {
        Err("后台宿主能力不可用")
    };
    match result {
        Ok(result) => json!({"type": "host-response", "id": id, "ok": true, "result": result}),
        Err(message) => json!({"type": "host-response", "id": id, "ok": false,
            "error": {"code": "HOST_PROXY_FAILED", "message": message}}),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // A private capability must reject file URLs and credentials before handing
    // a target to OS/PAC code; error replies must not echo secrets or paths.
    #[tokio::test]
    async fn rejects_unsafe_targets_and_unknown_capabilities() {
        for url in [
            "file:///private/token",
            "https://user:secret@example.com",
            "socks5://localhost:1080",
        ] {
            let response = handle(7, "llm.proxy.resolve", json!({"url": url})).await;
            assert_eq!(response["ok"], false);
            assert_eq!(response["id"], 7);
            assert!(!response.to_string().contains(url));
        }
        assert_eq!(handle(8, "network.fetch", Value::Null).await["ok"], false);
    }
}
