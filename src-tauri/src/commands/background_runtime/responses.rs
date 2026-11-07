use super::{WorkerError, WorkerResponse, PROTOCOL_VERSION};
use serde_json::Value;
use std::collections::HashMap;
use tokio::sync::{oneshot, Mutex};
type Reply = Result<Value, WorkerError>;
#[derive(Default)]
struct Pending {
    requests: HashMap<String, oneshot::Sender<Reply>>,
    closed: Option<WorkerError>,
}
/// One router per Worker generation. Late replies cannot consume results for a different request.
#[derive(Default)]
pub(super) struct WorkerResponses(Mutex<Pending>);
impl WorkerResponses {
    pub(super) async fn is_closed(&self) -> bool {
        self.0.lock().await.closed.is_some()
    }
    pub(super) async fn subscribe(
        &self,
        id: String,
    ) -> Result<oneshot::Receiver<Reply>, WorkerError> {
        let mut state = self.0.lock().await;
        if let Some(error) = &state.closed {
            return Err(error.clone());
        }
        let (sender, receiver) = oneshot::channel();
        state.requests.insert(id, sender);
        Ok(receiver)
    }
    pub(super) async fn deliver(&self, response: WorkerResponse) {
        let sender = self.0.lock().await.requests.remove(&response.id);
        if let Some(sender) = sender {
            let result = if response.protocol_version != PROTOCOL_VERSION {
                Err(WorkerError {
                    code: "PROTOCOL_VERSION_MISMATCH".into(),
                    message: "后台通信版本不匹配，请重启应用".into(),
                    retryable: false,
                })
            } else if response.ok {
                response
                    .result
                    .ok_or_else(|| WorkerError::from("后台 Worker 响应缺少结果"))
            } else {
                Err(response.error.unwrap_or(WorkerError {
                    code: "RUNTIME_CALL_FAILED".into(),
                    message: "后台 Worker 请求失败".into(),
                    retryable: false,
                }))
            };
            let _ = sender.send(result);
        }
    }
    pub(super) async fn close(&self, error: WorkerError) {
        let requests = {
            let mut state = self.0.lock().await;
            state.closed = Some(error.clone());
            std::mem::take(&mut state.requests)
        };
        for sender in requests.into_values() {
            let _ = sender.send(Err(error.clone()));
        }
    }
    pub(super) async fn wait(
        &self,
        id: &str,
        receiver: oneshot::Receiver<Reply>,
        timeout_ms: u64,
    ) -> Reply {
        let response =
            tokio::time::timeout(std::time::Duration::from_millis(timeout_ms), receiver).await;
        self.0.lock().await.requests.remove(id);
        match response {
            Ok(Ok(result)) => result,
            Ok(Err(_)) => Err(WorkerError::from("后台 Worker 已退出")),
            Err(_) => Err(WorkerError {
                code: "RUNTIME_CALL_TIMEOUT".into(),
                message: "后台 Worker 请求超时".into(),
                retryable: true,
            }),
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn response(id: &str, result: Value) -> WorkerResponse {
        WorkerResponse {
            protocol_version: PROTOCOL_VERSION,
            id: id.into(),
            ok: true,
            result: Some(result),
            error: None,
        }
    }
    #[tokio::test]
    async fn routes_out_of_order_replies_and_preserves_null() {
        let replies = WorkerResponses::default();
        let first = replies.subscribe("long-request".into()).await.unwrap();
        let cancel = replies.subscribe("cancel".into()).await.unwrap();
        replies.deliver(response("cancel", json!(true))).await;
        assert_eq!(
            replies.wait("cancel", cancel, 1000).await.unwrap(),
            json!(true)
        );
        replies.deliver(response("long-request", Value::Null)).await;
        assert_eq!(
            replies.wait("long-request", first, 1000).await.unwrap(),
            Value::Null
        );
    }
    #[tokio::test]
    async fn timeout_and_worker_exit_settle_only_their_own_waiters() {
        let replies = WorkerResponses::default();
        let late = replies.subscribe("late".into()).await.unwrap();
        let active = replies.subscribe("active".into()).await.unwrap();
        assert_eq!(
            replies.wait("late", late, 1).await.unwrap_err().code,
            "RUNTIME_CALL_TIMEOUT"
        );
        replies.deliver(response("late", json!("ignored"))).await;
        replies.close(WorkerError::from("worker exited")).await;
        assert_eq!(
            replies
                .wait("active", active, 1000)
                .await
                .unwrap_err()
                .message,
            "worker exited"
        );
        assert!(replies.subscribe("new".into()).await.is_err());
    }
}
