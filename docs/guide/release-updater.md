# 应用内更新发布说明

本文记录桌面端应用内更新的 GitHub Release asset 方案。当前代码已接入 Tauri updater，发布流水线已准备好在存在签名产物时生成 `latest.json`。

## 从 0.7.1 升级或回退

升级前退出应用，备份当前数据目录。0.8 会把会话迁入数据库，并在保存智能体时写入新版消息内容块。需要回到 0.7.1 时，请把升级后的目录另存，再用升级前的备份启动旧版；直接让旧版读取新版智能体可能导致预设和模型配置加载失败。

## 当前已准备

- `build.yml` 将安装包、updater 产物及签名上传到对应的 Actions 构建运行。
- Windows Tauri 便携版发布为 `AIO-Hub-v<版本>-windows-x64-Portable.zip`。解压整个 ZIP，再运行其中的 EXE；配置和数据保存在解压目录下的 `data/`。
- `release-desktop.yml` 从指定构建运行下载产物、上传到 Release 草稿，并运行 `bun run release:updater-manifest`。
- `scripts/generate-updater-manifest.ts` 会扫描 `release-files` 中有同名 `.sig` 的 updater artifact，并生成 `latest.json`。
- 如果没有签名 updater artifact，脚本会跳过生成清单，普通 Release 仍可发布。

## 内置 Skill 随版本更新

Windows Tauri 安装器在写入新版资源前清空安装目录的 `skills/`，覆盖安装及应用内更新都会清除旧模板。模板目录与新旧应用数据目录重叠，或旧文件占用导致清理失败时，安装会停止并提示调整位置或关闭占用程序。Electron 安装包沿用 electron-builder 整体替换旧程序目录的流程。

`bun run build:portable` 复用输出目录时，也会先清空随包 `skills/`，保留 `data/`。用户手动更新便携版时，退出应用，保留 `data/`，移除旧的随包 `skills/` 后再解压新版完整文件。

应用启动后，技能管理服务再按各 Skill 的 `metadata.version` 更新已安装的内置副本，保留 `.env`、启用状态和智能体绑定。发布时修改了内置 Skill 的说明、脚本或资源，需要同步提升其资料版本，详见 [Skill Manager 架构](../../src/tools/skill-manager/ARCHITECTURE.md#52-内置技能更新)。

## 你需要准备

### 1. 生成 updater signing key

在本机生成一次密钥：

```bash
bunx tauri signer generate -w ~/.tauri/aiohub-updater.key
```

生成后会得到：

- 私钥：`~/.tauri/aiohub-updater.key`
- 公钥：`~/.tauri/aiohub-updater.key.pub`

私钥不要提交到仓库。

### 2. 配置 GitHub Actions Secrets

在 GitHub 仓库的 `Settings > Secrets and variables > Actions` 中添加：

```text
TAURI_SIGNING_PRIVATE_KEY
TAURI_SIGNING_PRIVATE_KEY_PASSWORD
```

`TAURI_SIGNING_PRIVATE_KEY` 填私钥文件内容。若生成密钥时没有设置密码，`TAURI_SIGNING_PRIVATE_KEY_PASSWORD` 可以留空或不创建。

### 3. 启用 Tauri updater 配置

拿到公钥后，再修改 `src-tauri/tauri.conf.json`。不要在没有真实公钥时提交占位值。

```json
{
  "bundle": {
    "createUpdaterArtifacts": true
  },
  "plugins": {
    "updater": {
      "windows": {
        "installMode": "passive"
      },
      "endpoints": [
        "https://github.com/miaotouy/aio-hub/releases/latest/download/latest.json"
      ],
      "pubkey": "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IEMyQTExNzU3RkZBNEQ0MjkKUldRcDFLVC9WeGVod3RFTVBQWHJ0R3lhUmNJSlFHbnhocTRNTlhRdzVzMmdtSGk2RC9sWjZLbU4K"
    }
  }
}
```

注意：上面是需要合并到现有 JSON 的片段，不是完整配置文件。

> ✅ **当前状态**: 上述配置已写入 `src-tauri/tauri.conf.json`，公钥已填入。密钥文件位于 `~/.tauri/aiohub-updater.key`，请妥善保管私钥。

### 4. 发布测试版本

1. 修改并校验桌面端版本：

   ```bash
   bun run version:set -- desktop 0.6.7
   bun run version:check
   ```

   桌面应用版本以根 `package.json` 为唯一来源，`src-tauri/tauri.conf.json`
   通过路径读取该版本。Cargo package 使用固定内部版本，不随应用发版修改。

2. 创建并推送与应用版本一致的 tag，例如 `v0.6.7`。
3. 等待 GitHub Actions 在桌面产物齐全后创建草稿 Release。某个平台排队或构建失败时，可以先在 Actions 中手动运行「桌面发布草稿」，填入该标签构建的 run ID。补齐后会更新同一个草稿，保留已编辑的发布说明。
4. 检查 Release assets 中是否出现：
   - updater artifact，例如 `.nsis.zip`、`.AppImage.tar.gz`、`.app.tar.gz`
   - 对应 `.sig`
   - `latest.json`
5. 发布草稿 Release。
6. 从旧版本应用内点击"检查更新"，验证下载、安装、重启。

#### Tauri 更新验收记录与待复验项

2026-10-02 使用本地测试源完成 Windows Tauri 签名更新，覆盖检查、下载及产物验签、覆盖安装和重启。正式构建使用本机 HTTP 测试源时，需要在临时 updater 配置中显式允许 HTTP。

- 核对实际签名构建的草稿 Release 有对应平台的更新产物、签名及 `latest.json`，发布后从旧安装版走一轮在线更新。
- 对照真实下载超时及 GitHub 不可达场景，确认应用反馈和回退入口。
- 便携版按自身分发形式单独验证更新行为。

### 5. 移动端版本与 tag

移动应用版本以 `mobile/package.json` 为唯一来源。使用版本命令修改版本时，脚本会
同时递增 Android `versionCode`：

```bash
bun run version:set -- mobile 0.1.2-beta.1
bun run version:check
```

需要指定 Android `versionCode` 时可以传入
`--android-version-code <number>`。Android 发布 tag 使用 `mv<version>`，例如
`mv0.1.2-beta.1`；iOS 测试构建 tag 使用 `miv<version>`。`mv` / `miv` 只属于
Git tag，不写入应用 SemVer。

## 更新通道 (Update Channel)

应用内置两种更新通道，用户可在**设置 > 关于 > 更新通道**中查看和切换：

| 通道                | 说明                                  | 检查源                                | 安装方式                           |
| ------------------- | ------------------------------------- | ------------------------------------- | ---------------------------------- |
| **稳定版 (Stable)** | 仅检查经过充分测试的正式版本          | Tauri Updater → GitHub Latest Release | 应用内自动安装                     |
| **预发布版 (Beta)** | 包含最新的 Alpha / Beta / RC 预览版本 | GitHub All Releases（取最新）         | 稳定版可自动安装；预发布版手动下载 |

### 自动识别默认通道

应用启动时会自动判断当前版本，决定默认的更新通道：

- 如果当前版本号包含非数字字符（如 `alpha`、`beta`、`rc`、`-` 等），默认通道为 **预发布版 (Beta)**。
- 如果当前版本号是纯数字版本（如 `0.6.2`），默认通道为 **稳定版 (Stable)**。

用户手动选择的通道会持久化到 `localStorage`（key: `aiohub_update_channel`），覆盖自动识别的结果。

### 检查逻辑

**稳定版通道**：

1. 优先调用 Tauri Updater（`tauri-plugin-updater` 的 `check()`），使用配置的 `latest.json`。
2. 如果 Tauri updater 发现新版本 → 支持应用内自动安装。
3. 如果 Tauri updater 无新版本，或检查失败 → 回退到 GitHub API (`/releases/latest`) 兜底展示。
4. 兜底结果的 `installable: false`，用户需手动下载。

**预发布版通道**：

1. 直接请求 GitHub API (`/releases`)，获取所有 releases 列表，取第一个（最新的）release。
2. 如果该 release 的版本号是稳定版（无 pre-release 标识）→ 再尝试 Tauri Updater，如果匹配则支持应用内自动安装。
3. 如果该 release 是预发布版（版本号包含 alpha/beta/rc 等）→ 仅展示更新信息，用户需前往 GitHub 手动下载（`installable: false`）。

### 持久化存储

用户选择的更新通道存储在 `localStorage` 中，key 为 `aiohub_update_channel`，值为 `"stable"` 或 `"beta"`。因 localStorage 是应用自有域的持久化存储，版本更新不会丢失用户偏好。

## GitHub latest 的限制

`https://github.com/miaotouy/aio-hub/releases/latest/download/latest.json` 更适合 stable 通道。GitHub 的 latest 通常不会把 prerelease 当作 latest，所以 alpha / beta 预览通道后续建议改为独立清单地址，例如 GitHub Pages、独立静态域名或轻量更新接口。

在 preview 通道完善前，alpha / beta 版本仍保留 GitHub Releases 手动下载兜底。

## 清单格式

生成的 `latest.json` 形如：

```json
{
  "version": "v0.6.4",
  "notes": "Release notes in Markdown",
  "pub_date": "2026-06-24T00:00:00.000Z",
  "platforms": {
    "windows-x86_64-nsis": {
      "signature": "SIGNATURE_CONTENT",
      "url": "https://github.com/miaotouy/aio-hub/releases/download/v0.6.4/AIO.Hub_0.6.4_x64-setup.nsis.zip"
    }
  }
}
```

`signature` 必须是 `.sig` 文件内容。不能写 `.sig` 文件路径，也不能写 `.sig` 下载 URL。

## 后台资源安装验证（2026-11-07，Windows x64）

Tauri 现有 NSIS 模板已通过独立应用身份的 0.0.1 → 0.0.2 本地安装升级样例。安装器覆盖主程序和 `background-runtime/bun.exe`、`worker.cjs`，原渠道配置 revision、样例凭据与自定义数据目录保持。安装后使用现有 Release 验收构建检查真实窗口：虚拟渠道流式、诊断、取消和退出回收通过。

另将样例安装目录中的 Bun 副本置为无效文件、Worker 换成旧产物，再由同版安装器覆盖，后台恢复 Bun 1.4.4 和共享运行时 `0.28.0-bun-worker`。标准卸载移除程序与卸载/协议注册，专用数据和 DataDir 偏好按保留数据策略保留。

该记录覆盖本地安装器与资源更新；应用内更新的签名、下载与重启流程见前述发布步骤。其余平台和 Electron 的安装升级待办见[设备待验证清单](../Plan/device-validation-pending.md#桌面端)。

## Electron 更新

Electron 与 Tauri 分别使用各自的安装包和更新元数据。正式 Electron 打包配置指向同一 GitHub 仓库，打包命令保持 --publish never，由发布操作统一上传产物。

1. 在对应系统与 CPU 架构运行 bun run electron:package。Windows 使用正式代码签名配置生成 NSIS，macOS 使用签名配置生成 DMG 和 ZIP，Linux 生成 AppImage 与 deb。正式 Windows/macOS 构建启用 forceCodeSigning，缺少可用签名配置时会失败。本地构建使用手动下载入口。
2. 将生成的安装包、更新用 ZIP、blockmap 和渠道 YAML 一同上传对应桌面版本的 Release。稳定版使用 latest.yml、latest-mac.yml、latest-linux.yml；预发布按 alpha/beta 等版本渠道生成，并保留打包器生成的相关渠道文件。YAML 中的 URL、SHA-512 与安装包需来自同一次构建。
3. Windows 正式构建保留签名和 publisherName 元数据，macOS 保留签名及发布所需的公证配置。上传后以已安装的旧版验证检查、下载、安装和重启；不得用手改哈希或关闭签名校验替代正式产物。
4. 发布相同渠道的多个 CPU 架构时，汇总并核对渠道元数据中的架构文件，避免后上传的同名 YAML 覆盖其他架构。当前打包入口生成本机架构。

关于页按选定渠道检查 Electron 更新。自动更新源暂不可用时，会在最近 100 个 Release 中选择匹配系统、架构和安装方式的 Electron 安装包；开发、便携版和 deb 同样使用该下载入口。当前渠道缺少兼容包时会明确提示。

`build.yml` 和 `release-desktop.yml` 负责 Tauri 构建和发布。Electron 正式产物按上述步骤构建并上传。当前已验证真实 Electron 的本地更新元数据读取、下载、哈希错误拒绝与取消。安装升级链路可使用独立应用身份、本地测试证书、两个版本及本地更新源验证；正式发布后再核对发布渠道和平台产物。Windows 本地签名跨版本升级已有宿主与 Windows 10 VM 记录；升级后页面存储的实时 API 读回、正式签名分发和更新渠道验收见[设备待验证清单](../Plan/device-validation-pending.md#桌面端)。
