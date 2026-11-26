// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

const path = require("node:path");
const packageInfo = require("../package.json");
const local = process.env.AIO_ELECTRON_LOCAL_BUILD === "1";

/** @type {import("electron-builder").Configuration} */
module.exports = {
  appId: "com.mty.aiohub.electron",
  productName: "AIO Hub Electron",
  executableName: "AIO Hub Electron",
  directories: {
    app: "dist-electron",
    output: "release-electron",
    buildResources: "src-tauri/icons",
  },
  electronVersion: packageInfo.devDependencies.electron,
  // Builds target the current host architecture and reuse the locked runtime.
  electronDist: path.join(
    path.dirname(require.resolve("electron/package.json")),
    "dist"
  ),
  asar: true,
  asarUnpack: [
    "native-runtime/**/*.node",
    "renderer/tokenizers/**/*",
    "pdf-runtime/**/*",
  ],
  // Host code is bundled; include only explicitly staged Node-API addons.
  beforeBuild: async () => false,
  files: [
    "main.cjs",
    "preload.cjs",
    "code-formatter-worker.cjs",
    "window-automation-worker.cjs",
    "icon.png",
    "package.json",
    "renderer/**/*",
    "native-runtime/**/*",
    "!native-runtime/koffi/**/*",
    "pdf-runtime/**/*",
    "!node_modules/**/*",
  ],
  extraResources: [
    { from: "dist-electron/ocr-runtime", to: "app.asar.unpacked/ocr-runtime" },
    // electron-builder skips nested node_modules when copying resource directories.
    {
      from: "dist-electron/ocr-runtime/node_modules/tesseract.js-core",
      to: "app.asar.unpacked/ocr-runtime/node_modules/tesseract.js-core",
    },
    { from: "dist-electron/sidecars", to: "sidecars" },
    { from: "dist-electron/background-runtime", to: "background-runtime" },
    { from: "public/canvases", to: "canvases" },
    { from: "public/skills", to: "skills" },
    { from: "public/agent-presets", to: "agent-presets" },
  ],
  artifactName: "AIO-Hub-Electron-${version}-${os}-${arch}.${ext}",
  publish: local ? null : [{ provider: "github", owner: "miaotouy", repo: "aio-hub" }],
  // Official Windows/macOS builds require signing; --local keeps unsigned development builds.
  forceCodeSigning: !local,
  generateUpdatesFilesForAllChannels: true,
  protocols: [{ name: "AIO Hub", schemes: ["aiohub"] }],
  win: {
    target: ["nsis", "portable"],
    icon: "src-tauri/icons/icon.ico",
    signExecutable: !local,
  },
  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    installerLanguages: ["en_US", "zh_CN"],
    displayLanguageSelector: true,
    installerIcon: "src-tauri/icons/installer.ico",
    uninstallerIcon: "src-tauri/icons/installer.ico",
    license: "LICENSE",
    shortcutName: "AIO Hub Electron",
    artifactName: "AIO-Hub-Electron-${version}-${arch}-Setup.${ext}",
    deleteAppDataOnUninstall: false,
  },
  portable: {
    artifactName: "AIO-Hub-Electron-${version}-${arch}-Portable.${ext}",
  },
  mac: {
    target: ["dmg", "zip"],
    icon: "src-tauri/icons/icon.icns",
    category: "public.app-category.developer-tools",
    ...(local ? { identity: null } : {}),
  },
  deb: {
    // Add the executable used by Cookie crypto while retaining Electron's default dependencies.
    fpm: ["--depends", "libsecret-tools"],
  },
  linux: {
    target: ["AppImage", "deb"],
    icon: "src-tauri/icons/128x128.png",
    category: "Utility",
    maintainer: "miaotouy <miaotouy@users.noreply.github.com>",
  },
};
