use std::{env, fs, path::PathBuf};

fn main() {
    // 监听 public/skills 目录变化，确保 dev 模式下资源文件变更能触发重编译
    println!("cargo:rerun-if-changed=../public/skills");
    let root = PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap()).join("..");
    let package_path = root.join("package.json");
    println!("cargo:rerun-if-changed={}", package_path.display());
    let package: serde_json::Value = serde_json::from_str(
        &fs::read_to_string(&package_path).expect("failed to read package.json"),
    )
    .expect("failed to parse package.json");
    let version = package["version"]
        .as_str()
        .expect("package.json version is missing");
    println!("cargo:rustc-env=AIOHUB_APP_VERSION={version}");
    // Cargo examples do not inherit Tauri's application resource; native probes need ComCtl32 v6 too.
    #[cfg(windows)]
    {
        println!("cargo:rustc-link-arg-examples=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg-examples=/MANIFESTDEPENDENCY:type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'");
    }
    if tauri_build::is_dev() {
        // Tauri checks bundle resource paths even during a development compile.
        fs::create_dir_all(root.join(".tmp/tauri-js-runtime-bundle"))
            .expect("failed to create bundle runtime directory");
    }
    tauri_build::build()
}
