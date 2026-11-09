//! Physical native work retained through Worker exit.
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};
/** Hold native ownership even when its Worker generation disconnects during a write. */
pub(super) struct Operations {
    permits: Arc<Semaphore>,
    controls: Arc<Semaphore>,
    closing: AtomicBool,
}
impl Default for Operations {
    fn default() -> Self {
        Self {
            permits: Arc::new(Semaphore::new(32)),
            controls: Arc::new(Semaphore::new(2)),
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
    pub(super) fn admit_control(&self) -> Result<OwnedSemaphorePermit, String> {
        let permit = self
            .controls
            .clone()
            .try_acquire_owned()
            .map_err(|_| "归档控制请求较多，请稍后重试".to_string())?;
        if self.closing.load(Ordering::SeqCst) {
            return Err("应用正在退出".into());
        }
        Ok(permit)
    }
    pub(super) async fn drain(&self) {
        self.closing.store(true, Ordering::SeqCst);
        let _ = self.permits.clone().acquire_many_owned(32).await;
        let _ = self.controls.clone().acquire_many_owned(2).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn exit_waits_for_native_ownership_and_closes_admission() {
        let operations = Operations::default();
        let lease = operations.admit().unwrap();
        let mut drain = Box::pin(operations.drain());
        assert!(
            tokio::time::timeout(std::time::Duration::from_millis(1), &mut drain)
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
}

#[cfg(test)]
mod archive_control_tests {
    use super::*;
    #[tokio::test]
    async fn completion_controls_keep_bounded_capacity_and_join_physical_shutdown() {
        let operations = Operations::default();
        let ordinary: Vec<_> = (0..32).map(|_| operations.admit().unwrap()).collect();
        assert!(operations.admit().is_err());
        let first = operations.admit_control().unwrap();
        let second = operations.admit_control().unwrap();
        assert!(operations.admit_control().is_err());
        let mut drain = Box::pin(operations.drain());
        drop(ordinary);
        assert!(
            tokio::time::timeout(std::time::Duration::from_millis(1), &mut drain)
                .await
                .is_err()
        );
        drop(first);
        drop(second);
        tokio::time::timeout(std::time::Duration::from_secs(1), &mut drain)
            .await
            .unwrap();
        assert!(operations.admit_control().is_err());
    }
}
