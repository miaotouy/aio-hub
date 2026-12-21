# 原生插件开发 (Native Plugin)

原生插件通过动态链接库（DLL/SO/Dylib）提供 C ABI。Tauri 与 Electron 共用 Bun 后台，由后台为每个插件创建受管子进程，按保存态管理加载、调用、取消和退出。同步 C 调用在该子进程执行，页面刷新与关闭后，已受理的工具任务继续运行。

- **稳定 ABI**：沿用 `call` 与 `free_string`，现有动态库可以复用。
- **共享执行**：多个窗口及 Agent 调用进入同一后台服务，配置与启用策略从后台读取。
- **进程生命周期**：崩溃、阻塞或超时在插件进程内收尾；取消、禁用、替换和应用退出等待实际进程树回收。

插件拥有当前用户的进程权限，安装前应确认来源。独立进程用于执行和崩溃隔离。

## 编写 manifest.json

与 JS 插件类似，原生插件也需要 `manifest.json`，但 `type` 需指定为 `native`，并提供 `native` 配置块。

```json
{
  "id": "my-native-plugin",
  "name": "我的原生插件",
  "version": "1.0.0",
  "description": "原生插件描述",
  "author": "你的名字",
  "host": {
    "appVersion": ">=0.8.0",
    "apiVersion": 3
  },
  "type": "native",
  "native": {
    "reloadable": false,
    "library": {
      "win32-x64": "dev-bin/win32-x64/my_native_plugin.dll",
      "darwin-x64": "dev-bin/darwin-x64/libmy_native_plugin.dylib",
      "linux-x64": "dev-bin/linux-x64/libmy_native_plugin.so"
    }
  },
  "methods": [
    {
      "name": "add",
      "description": "计算两个数的和",
      "parameters": [
        { "name": "a", "type": "number", "required": true },
        { "name": "b", "type": "number", "required": true }
      ],
      "returnType": "Promise<{sum: number}>"
    }
  ]
}
```

### `native` 配置项

- **`library`**: 一个对象，按平台和架构 (`<os>-<arch>`) 指定动态库文件的相对路径。
- **`reloadable`**：保留库自身的安全卸载声明，默认 `false`。宿主通过结束插件进程完成禁用和更新；存在原生常驻线程的库可保持 `false`，应用本身继续运行。子进程退出前保持动态库加载，避免在线程执行期间卸载代码。

### 方法声明

由于原生插件没有 TypeScript 代码可供扫描，**必须**在 `manifest.json` 的 `methods` 数组中显式声明所有可调用方法。每个方法的字段与 JS 插件 `getMetadata()` 中的一致。

> 通用字段详见 [插件开发总览 - Manifest 通用字段](./index.md#manifest-通用字段)

## 实现插件逻辑 (ABI 契约)

为了让 AIO Hub 能以统一的方式调用所有原生插件，每个动态库都必须导出一个遵循特定签名的 C-ABI 函数：`call`。

### 导出函数 `call`

- **签名**: `unsafe extern "C" fn call(method_name: *const c_char, payload: *const c_char) -> *mut c_char`
- **参数**:
  - `method_name`: C 字符串，表示要调用的方法名。
  - `payload`: C 字符串，表示 JSON 格式的参数。
- **返回值**:
  - `*mut c_char`: C 字符串，表示 JSON 格式的返回值。**此内存必须由插件分配**。

### 内存管理

插件应同时导出 `free_string`，宿主复制返回字节后调用它释放分配，无论后续 UTF-8／JSON 解析是否成功。返回字节上限 16 MiB。旧包缺少释放函数时，分配随插件进程退出回收。

- **签名**: `unsafe extern "C" fn free_string(ptr: *mut c_char)`

### Rust 实现示例

这是一个原生插件的 `lib.rs` 示例，它实现了一个 `add` 方法：

```rust
use std::ffi::{CStr, CString};
use std::os::raw::c_char;
use serde::{Deserialize, Serialize};
use serde_json;

// 输入参数结构
#[derive(Deserialize)]
struct AddParams {
    a: i32,
    b: i32,
}

// 返回值结构
#[derive(Serialize)]
struct AddResult {
    sum: i32,
}

// 统一的入口函数
#[no_mangle]
pub unsafe extern "C" fn call(method_name_ptr: *const c_char, payload_ptr: *const c_char) -> *mut c_char {
    let method_name = CStr::from_ptr(method_name_ptr).to_str().unwrap_or("");
    let payload = CStr::from_ptr(payload_ptr).to_str().unwrap_or("");

    let result_str = match method_name {
        "add" => {
            match serde_json::from_str::<AddParams>(payload) {
                Ok(params) => {
                    let result = AddResult { sum: params.a + params.b };
                    serde_json::to_string(&result).unwrap_or_else(|e| format!(r#"{{"error":"{}"}}"#, e))
                }
                Err(e) => format!(r#"{{"error":"Invalid params: {}"}}"#, e),
            }
        }
        _ => format!(r#"{{"error":"Method '{}' not found"}}"#, method_name),
    };

    CString::new(result_str).unwrap().into_raw()
}

// 内存释放函数，由 AIO Hub 后端调用
#[no_mangle]
pub unsafe extern "C" fn free_string(ptr: *mut c_char) {
    if !ptr.is_null() {
        let _ = CString::from_raw(ptr);
    }
}
```

## 运行时安全与热重载

AIO Hub 的原生插件系统实现了基于引用计数的安全调用机制：

- 当一个插件方法被调用时，其引用计数会增加。
- 调用结束后，引用计数会减少。
- 只有当插件的 `reloadable` 标记为 `true` 且引用计数为零时，该插件才能被安全地卸载。

这个机制确保了即使在插件更新或禁用时，正在进行的调用也不会被中断，从而保证了应用的稳定性。

## 构建配置示例

一个典型的 Rust 原生插件 `Cargo.toml`：

```toml
[package]
name = "my_native_plugin"
version = "1.0.0"
edition = "2021"

[lib]
crate-type = ["cdylib"]  # 关键：编译为动态链接库

[dependencies]
serde = { version = "1.0", features = ["derive"] }
serde_json = "1.0"
```

编译命令：

```bash
cargo build --release
```

Cargo 产物应由构建脚本复制到稳定开发或发布目录。最终动态库路径必须与 `manifest.json` 当前平台键对应的 `library` 字段匹配，并对该文件执行实际加载验证。

## 调用、取消与恢复

后台核对清单声明的平台库路径与来源修订，只开放 `methods` 中声明的方法。每次 ABI 调用收到 `{ method, params, settings, environment }` 的 JSON 载荷；其中配置按安装／开发身份读取，运行环境只包含公开的程序路径偏好。

- `call` 返回的合法 JSON 进入工具结果；其他 UTF-8 文本作为字符串返回。
- 空指针、无效 UTF-8、过大响应、加载失败与进程崩溃按工具错误结算。
- 单次请求默认 300 秒。显式取消、超时或禁用会回收阻塞的插件进程，等待实际退出后释放工具租约；后续调用按原清单启动新进程。
- 窗口通过 `aiohub-sdk` 的 `execute` 调用插件；刷新、导航与关闭只移除观察。同步输入生命周期需要收尾时，可使用 `tools.cancelAndDrain` 等待任务及资源排空。

相关回归位于 `src/backend/plugins/native.test.ts`，使用本机 Rust 编译器生成轻量动态库，验证真实 ABI、内存释放、取消、故障恢复和路径边界。

## 下一步

- 想开发独立子进程插件？请参阅 [Sidecar 插件开发](./sidecar-plugin.md)
- 想了解通用的调用与配置方式？请参阅 [插件开发总览](./index.md)
