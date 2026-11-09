//! Native integration harness; no production RPC or debug endpoint is added.
#[path = "../src/commands/background_runtime/browser.rs"]
mod browser;
use serde_json::{json, Value};
use std::{
    io::Write,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
};
use tauri::Manager;
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::Command,
    sync::Mutex,
    task::JoinSet,
};
async fn probe(app: tauri::AppHandle, args: Vec<String>) -> Result<i32, String> {
    let [bun, root, base, scenario]: [String; 4] =
        args.try_into().map_err(|_| "invalid probe args")?;
    let owner = Arc::new(browser::Owner::default());
    let mut child = Command::new(bun)
        .arg(PathBuf::from(&root).join("browser-probe.cjs"))
        .args([&root, &base, &scenario])
        .current_dir(&root)
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::inherit())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| e.to_string())?;
    let input = Arc::new(Mutex::new(child.stdin.take().ok_or("stdin")?));
    let mut lines = BufReader::new(child.stdout.take().ok_or("stdout")?).lines();
    let mut work = JoinSet::new();
    let counts = Arc::new(Mutex::new(Vec::new()));
    let mut result = Value::Null;
    while let Some(line) = lines.next_line().await.map_err(|e| e.to_string())? {
        let message: Value = serde_json::from_str(&line).map_err(|e| e.to_string())?;
        if message["type"] == "result" {
            result = message["result"].clone();
            continue;
        }
        let id = message["id"].as_u64().ok_or("id")?;
        let method = message["method"].as_str().ok_or("method")?;
        let params = message["params"].clone();
        let capture = if method == "context.browser.capture" {
            Some(owner.admit(params.clone()))
        } else {
            None
        };
        let app = app.clone();
        let owner = owner.clone();
        let root = PathBuf::from(&root);
        let input = input.clone();
        let counts = counts.clone();
        work.spawn(async move {
            let value = if let Some(capture) = capture {
                match capture {
                    Ok(capture) => capture.run(app.clone(), root).await,
                    Err(error) => Err(error),
                }
            } else {
                owner.cancel(params).await
            };
            let count = app
                .webview_windows()
                .keys()
                .filter(|label| browser::is_page(label))
                .count();
            counts.lock().await.push(count);
            let response = browser::response(id, value);
            let mut writer = input.lock().await;
            let _ = writer.write_all(format!("{response}\n").as_bytes()).await;
        });
    }
    owner.reset().await.map_err(|_| "native cleanup")?;
    while work.join_next().await.is_some() {}
    let code = child
        .wait()
        .await
        .map_err(|e| e.to_string())?
        .code()
        .unwrap_or(1);
    let remaining = app
        .webview_windows()
        .keys()
        .filter(|label| browser::is_page(label))
        .count();
    println!(
        "{}",
        json!({"result":result,"counts":*counts.lock().await,"remaining":remaining})
    );
    std::io::stdout().flush().map_err(|e| e.to_string())?;
    Ok(code)
}
fn main() {
    let args = std::env::args().skip(1).collect::<Vec<_>>();
    let finished = Arc::new(AtomicBool::new(false));
    let done = finished.clone();
    let mut context = tauri::generate_context!();
    context.config_mut().app.windows.clear();
    // The native transport and production label guard both protect this deliberately privileged sentinel.
    let app = tauri::Builder::default()
        .invoke_handler(|invoke: tauri::ipc::Invoke<tauri::Wry>| {
            if browser::is_page(invoke.message.webview_ref().label()) {
                invoke.resolver.reject("此页面无应用命令权限");
            } else {
                invoke.resolver.resolve("privileged");
            }
            true
        })
        .setup(move |app| {
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let code = match probe(handle.clone(), args).await {
                    Ok(code) => code,
                    Err(error) => {
                        eprintln!("probe failed: {error}");
                        1
                    }
                };
                done.store(true, Ordering::SeqCst);
                handle.exit(code);
            });
            Ok(())
        })
        .build(context)
        .expect("native probe initialization");
    let code = app.run_return(move |_, event| {
        if let tauri::RunEvent::ExitRequested { api, .. } = event {
            if !finished.load(Ordering::SeqCst) {
                api.prevent_exit();
            }
        }
    });
    std::process::exit(code);
}
