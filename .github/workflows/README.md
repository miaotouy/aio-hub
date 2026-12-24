# GitHub Actions 自动构建说明

本项目使用 GitHub Actions 实现自动化构建和发布流程。

## 📋 Workflow 列表

### 1. `build.yml` - 桌面构建

**触发条件：**

- 推送版本标签（如 `v0.1.9`、`v1.0.0`）
- 手动触发（在 GitHub Actions 页面）

**构建平台：**

- ✅ Windows (x64) - 生成 `.exe` 安装程序和 `-Portable.zip` 便携包
- ✅ macOS (Intel) - 生成 `.dmg` 镜像
- ✅ macOS (Apple Silicon) - 生成 `.dmg` 镜像
- ✅ Linux (x64) - 生成 `.deb` 和 `.AppImage`
- ✅ Linux Flatpak (x64) - 生成 `.flatpak`

macOS Intel 使用 `macos-15-intel`，Apple Silicon 使用 `macos-latest`，让 Bun
安装的 Koffi、Canvas 原生依赖与构建目标保持一致。Linux GNU 包中的 Koffi 仅携带
`linux_<arch>` 运行库；同一 npm 包内的 `musl_<arch>` 运行库会让 AppImage 打包器
因缺少 musl 依赖而退出。Tauri Action 构建开启 `--verbose`，便于直接查看打包器错误。

Flatpak 与其他平台并行运行。每个任务完成后立即将安装包、updater 产物及签名上传到该次 Actions 运行的 Artifacts。

### 2. `release-desktop.yml` - 桌面发布草稿

桌面构建成功且产物齐全后，自动创建或更新草稿 Release。标签构建使用对应的版本标签，手动运行的分支构建使用 `main` 草稿。存在签名 updater 产物时，会生成并上传 `latest.json`。

平台仍在排队或构建失败时，可在 Actions 选择「桌面发布草稿」，点击 **Run workflow**，填入标签构建页面网址末尾的数字。工作流会将该次运行已上传的产物放进同一标签的草稿，并在运行摘要列出待补文件。平台补齐后，自动发布工作流会更新草稿，也可再次手动运行。标签草稿已有的发布说明会保留，正式发布仍在 Releases 页面操作。

发布工作流需先进入默认分支，GitHub 才能在桌面构建完成时自动触发它。

### 3. `pr-check.yml` - PR 检查

**触发条件：**

- Pull Request 到 `main` 或 `dev` 分支
- 推送到 `main` 或 `dev` 分支

**检查内容：**

- TypeScript 类型检查
- Rust 代码检查（cargo check）
- Rust 单元测试（cargo test）

### 4. `build-mobile.yml` - 移动端构建和发布

Android release APK 会在构建时签名，并在上传前通过 `apksigner` 验签。正式 tag
构建必须配置稳定的 Android 发布密钥；手动草稿构建可使用工作流临时生成的测试密钥。

## 🚀 如何使用

### 发布新版本

1. **更新版本号**

   使用 `bun run version:set -- desktop <version>` 更新根 `package.json` 的桌面版本，再运行 `bun run version:check`。

2. **提交更改**

   ```bash
   git add .
   git commit -m "chore: bump version to 0.1.9"
   git push
   ```

3. **创建并推送标签**

   ```bash
   # 创建标签
   git tag v0.1.9

   # 推送标签到远程仓库
   git push origin v0.1.9
   ```

4. **等待构建完成**

   前往 [GitHub Actions](https://github.com/miaotouy/aio-hub/actions) 页面查看构建进度。

   构建时间参考：
   - Windows: 约 10-15 分钟
   - macOS: 约 15-20 分钟
   - Linux: 约 8-12 分钟

5. **发布 Release**

   构建完成后，会自动创建一个草稿 Release：
   - 前往 [Releases](https://github.com/miaotouy/aio-hub/releases) 页面
   - 编辑草稿 Release，补充更新日志
   - 点击 "Publish release" 正式发布

### 手动触发构建

1. 前往 [GitHub Actions](https://github.com/miaotouy/aio-hub/actions) 页面
2. 选择「桌面构建」工作流
3. 点击 "Run workflow" 按钮
4. 选择分支并触发

### 预发布版本

对于 Beta 或 Alpha 版本，在标签中包含相应关键字：

```bash
git tag v0.1.9-beta.1
git push origin v0.1.9-beta.1
```

系统会自动将其标记为预发布版本（Pre-release）。

## 🔧 本地测试构建

在推送标签前，建议先在本地测试构建：

```bash
# 安装依赖
bun install

# 构建前端
bun run build

# 构建 Tauri 应用
bun tauri build
```

构建产物位于：

- Windows: `src-tauri/target/release/bundle/nsis/`
- macOS: `src-tauri/target/release/bundle/dmg/`
- Linux: `src-tauri/target/release/bundle/deb/` 和 `appimage/`

## ⚙️ 配置说明

### 环境变量

普通安装包构建不需要额外配置环境变量，`GITHUB_TOKEN` 由 GitHub 自动提供。

应用内更新需要 Tauri updater 签名密钥。启用 `bundle.createUpdaterArtifacts` 前，需要在仓库设置中添加 Secrets：

```text
TAURI_SIGNING_PRIVATE_KEY
TAURI_SIGNING_PRIVATE_KEY_PASSWORD
```

配置位置：

1. 前往仓库的 Settings > Secrets and variables > Actions
2. 点击 "New repository secret"
3. 添加所需的密钥

详细步骤见 `docs/guide/release-updater.md`。

Android 正式发布还需要在同一位置配置以下 Secrets：

```text
ANDROID_KEYSTORE_BASE64
ANDROID_KEYSTORE_PASSWORD
ANDROID_KEY_ALIAS
ANDROID_KEY_PASSWORD
```

`ANDROID_KEYSTORE_BASE64` 是发布 keystore 文件的 Base64 内容。其余三项分别为
keystore 密码、密钥别名和密钥密码。发布密钥必须安全备份并在后续版本中保持不变，
否则 Android 不允许覆盖安装升级。

### 修改构建配置

如需修改构建平台或参数，编辑 `.github/workflows/build.yml`：

```yaml
strategy:
  matrix:
    include:
      - platform: "windows-latest"
        target: "x86_64-pc-windows-msvc"
        bundles: "nsis" # 可选: msi, nsis
```

## 📝 注意事项

1. **版本号一致性**

   版本标签需与根 `package.json` 的桌面版本一致，例如 `0.8.0-alpha.4` 对应 `v0.8.0-alpha.4`。

2. **标签命名规范**

   必须使用 `v` 开头的语义化版本标签（如 `v1.0.0`），否则不会触发构建。

3. **Release 草稿**

   产物齐全后自动生成草稿 Release，手动生成草稿时也可以先上传已有平台的包。正式发布前可以：
   - 检查构建产物
   - 补充更新日志
   - 修改发布说明

4. **构建失败处理**

   可以在 Actions 页面查看详细日志并重跑失败任务。同一次运行中其他平台已上传的产物仍可用于草稿。

5. **缓存机制**

   工作流会缓存 Rust 编译产物和依赖，首次构建较慢，后续构建会快很多。

## 🐛 常见问题

**Q: 推送标签后没有触发构建？**

A: 检查标签格式是否正确（必须是 `v*.*.*`），可以在 Actions 页面手动触发。

**Q: 构建失败怎么办？**

A:

1. 查看 Actions 页面的详细日志
2. 检查版本号是否一致
3. 确保代码可以在本地成功构建
4. 查看是否有依赖冲突或缺失

**Q: 如何修改 Release 说明模板？**

A: 编辑 `release-desktop.yml` 中「生成发布说明」步骤写出的 `release-notes.md` 内容。新建草稿时该文件用于 GitHub Release 正文，生成 updater `latest.json` 时使用当前标签草稿的正文。

**Q: 能否支持更多平台？**

A: 可以在 `matrix.include` 中添加更多平台配置，但需要注意 GitHub Actions 的限额。

## 📚 相关资源

- [Tauri Action 文档](https://github.com/tauri-apps/tauri-action)
- [GitHub Actions 文档](https://docs.github.com/en/actions)
- [Tauri 构建指南](https://tauri.app/v1/guides/building/)
