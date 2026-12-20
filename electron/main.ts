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

import { ContextFilePolicyReader } from "./context-file-policy";
import { ManagedBrowser } from "./managed-browser";
import { ComfyEditorWindows } from "./comfy-editor-window";
import { VcpAdminWindow } from "./vcp-admin-window";
import { createBackgroundHostServices } from "./background-host-services";
import {
  app,
  BrowserWindow,
  WebContentsView,
  clipboard,
  ClipboardItem,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  net,
  protocol,
  screen,
  session,
  shell,
  Tray,
  utilityProcess,
} from "electron";
import type {
  IpcMainInvokeEvent,
  IpcMainEvent,
  OpenDialogOptions,
  SaveDialogOptions,
} from "electron";
import fs from "node:fs/promises";
import { watch as watchFiles } from "node:fs";
import { installDevToolsShortcuts } from "./devtools-shortcuts";
import { installContextMenu } from "./context-menu";
import path from "node:path";
import os from "node:os";
import { pathToFileURL } from "node:url";
import { createHash, randomUUID } from "node:crypto";
import {
  IPC_REQUEST,
  IPC_EVENT,
  IPC_ASSET,
  IPC_CHANNEL,
  IPC_FILE_WATCH,
  IPC_WEBVIEW_PARENT,
  IPC_DRAG_DROP,
  IPC_FILE_DROP_FALLBACK,
} from "./shared";
import { resolveUserDataPath } from "./data-path";
import { PendingDeepLinks, readDeepLinks } from "./deep-links";
import { HttpRequests } from "./http";
import { ManagedWebviews, type ViewDocument } from "./managed-webviews";
import { resolveSdkSidecar } from "./sdk-sidecars";
import { ShellProcesses } from "./shell-processes";
import { ExternalPlayer } from "./external-player";
import { windowBackgroundColor } from "./window-color";
import { nativeHttpFetch } from "./llm-http";
import { chromiumFetch } from "./chromium-fetch";
import { readDevControl, devControlIdentity } from "./dev-control";
import { AgentControl } from "./agent-control";
import type { HttpRequestOptions } from "./shared";
import type { HostReply, HostMetadata, EventTarget } from "./shared";
import {
  externalUrl,
  isTrustedDocument,
  localRendererUrl,
  rendererFile,
  scopedPath,
} from "./security";
import { fileOperation, filePath } from "./filesystem";
import { fileCommand } from "./file-commands";
import { regexFileCommand } from "./regex-files";
import { tempFileCommand } from "./temp-files";
import { ColorPicker } from "./color-picker";
import { LlmInspector } from "./llm-inspector";
import { AppUpdates } from "./app-updates";
import { autoUpdater } from "electron-updater";
import { NodeModelPreferences } from "../src/background-runtime/host/model-preferences";
import { getSystemWallpapers, dragInputState } from "./desktop-system";
import { DragSessions } from "./drag-sessions";
import { desktopOpen } from "./desktop-open";
import { DirectoryTrees } from "./directory-tree";
import { DirectoryJanitor } from "./directory-janitor";
import { ContentDeduplicator } from "./content-deduplicator";
import { DirectorySearch } from "./directory-search";
import { SymlinkMover } from "./symlink-mover";
import { SystemPulse } from "./system-pulse";
import { WebDistillery, distilleryNetworkOptions } from "./web-distillery";
import { ImageCapture } from "./image-capture";
import { WindowAutomation } from "./window-automation";
import { CodeFormatter } from "./code-formatter";
import { BackgroundRuntime } from "./background-runtime";
import { spawnBackgroundBun } from "./background-bun-process";
import { acquireDataDirectoryLock, type DataDirectoryLock } from "./data-directory-lock";
import { AssetRuntimeClient } from "./asset-runtime-client";
import { WindowResizes } from "./window-resize";
import { applyWindowEffect } from "./window-effects";
import { DesktopControls, readDesktopSettings } from "./desktop-controls";
import { WindowStateStore, restoreWindowState } from "./window-state";
import { HostShutdown } from "./host-shutdown";
import { WorkspaceWindows } from "./workspace-windows";
import { toWindowMonitor } from "./window-monitor";
import { CanvasPreviews } from "./canvas-preview";
import { VisualPreviews } from "./visual-preview";
import { inspectAssetMedia } from "./asset-media";
import { ConfigArchive } from "./config-archive";
import { parseNativeDragDrop } from "./drag-drop";
import { FileWatches } from "./file-watches";
import { ImageClipboard } from "./image-clipboard";
import { ClipboardMonitor } from "./clipboard-monitor";
import {
  allowLocalFonts,
  normalizeFontFamilies,
  FONT_FAMILIES_SCRIPT,
} from "./system-fonts";
import { FFmpegProcesses } from "./ffmpeg";
import { GitCommands } from "./git";
import { gitNetworkOptions } from "./git-network";
import { searchMediaGeneratorData } from "./media-search";
import type { LlmKeyState } from "../src/llm-apis/configuration/keyStateRuntime";
import { CHAT_CONTEXT_PROGRESS } from "../src/shared/runtime/chat-context";
import { LLM_KEY_STATE_EVENT } from "../src/llm-apis/configuration/keyProtocol";
import type { LlmConfiguration } from "../src/llm-apis/configuration/configurationRuntime";
import { LlmChatPersistence } from "./llm-chat-persistence";

import { PluginResources } from "./plugin-resources";
import { Sidecars } from "./sidecars";
import { Knowledge } from "./knowledge";
import { Recall } from "./recall";
import { RecallBackupClient } from "./recall-backup-client";

protocol.registerSchemesAsPrivileged([
  {
    scheme: "aiohub",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
  {
    scheme: "asset",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);
const devControl = readDevControl(app.isPackaged, process.env);
if (devControl) {
  app.commandLine.appendSwitch("remote-debugging-address", "127.0.0.1");
  app.commandLine.appendSwitch(
    "remote-debugging-port",
    String(devControl.port)
  );
}
app.setName("AIO Hub Electron");
const userData = resolveUserDataPath({
  packaged: app.isPackaged,
  dataDirectory: process.env.AIO_DATA_DIR,
  portableDirectory: process.env.PORTABLE_EXECUTABLE_DIR,
});
if (userData) app.setPath("userData", userData);
if (process.platform === "win32")
  app.setAppUserModelId("com.mty.aiohub.electron");
const devOrigin = process.env.AIO_ELECTRON_RENDERER_URL
  ? localRendererUrl(process.env.AIO_ELECTRON_RENDERER_URL)
  : undefined;
const hostRoot = app.getAppPath();
const runtimeRoot = app.isPackaged
  ? path.join(process.resourcesPath, "app.asar.unpacked")
  : hostRoot;
let dataDirectoryLock: DataDirectoryLock | undefined;
const rendererRoot = path.join(hostRoot, "renderer");
const builtinRoot = devOrigin ? path.join(process.cwd(), "public") : path.join(runtimeRoot, "renderer");
const windows = new Map<string, BrowserWindow>();
const vcpAdminWindow = new VcpAdminWindow();
const comfyEditorWindows = new ComfyEditorWindows(() => windows.get("main"), publishOwned);
const transparentWindows = new WeakSet<BrowserWindow>();
const windowDecorations = new WeakMap<BrowserWindow, boolean>();
const externalPlayer = new ExternalPlayer({
  root: app.getAppPath(), windows, create: createWindow,
  toDip: rect => screen.screenToDipRect(null, rect),
});
const agentControl = new AgentControl(app.getPath("userData"), {
  devBuild: !app.isPackaged,
  runtimeDirectory: path.join(app.isPackaged ? process.resourcesPath : hostRoot, "background-runtime"),
  windows: () => [...windows].filter(([, win]) => !win.isDestroyed()).map(([label]) => label),
  deliver: (label, event, payload) => {
    const win = windows.get(label);
    return Boolean(win && !win.isDestroyed() && publishOwned(win.webContents.id, event, payload));
  },
  status: status => publish("agent-control:status", status),
});
const shellProcesses = new ShellProcesses(publishOwned, program => resolveSdkSidecar(path.join(app.isPackaged ? process.resourcesPath : hostRoot, "sidecars"), program));
const appUpdates = new AppUpdates({
  version: app.getVersion(),
  available: async () => {
    if (!app.isPackaged || process.env.PORTABLE_EXECUTABLE_FILE || (process.platform === "linux" && !process.env.APPIMAGE)) return false;
    return fs.access(path.join(process.resourcesPath, "app-update.yml")).then(() => true, () => false);
  },
  create: () => autoUpdater,
  emit: publishOwned,
  report: error => {
    console.error("应用更新失败", error);
    if (hostDrained) {
      dialog.showErrorBox("更新安装失败", "请重新启动应用，或从发布页下载安装包。\n" + error.message);
      app.exit(1);
    }
  },
});
const colorPicker = new ColorPicker(hostRoot, publishOwned);
const inspectorPreferences = new NodeModelPreferences(app.getPath("userData"));
const llmInspector = new LlmInspector({
  emit: publishOwned,
  fetch: async (url, init) => nativeHttpFetch(url, init, {}, address => session.defaultSession.resolveProxy(address), await inspectorPreferences.loadProxy(init.signal ?? undefined)),
});
const httpRequests = new HttpRequests((url, init, options) =>
  options.native
    ? nativeHttpFetch(url, init, options.native, address => session.defaultSession.resolveProxy(address))
    : chromiumFetch(url, init)
);
const sidecars = new Sidecars({
  root: app.getPath("userData"),
  workspaceRoot: devOrigin ? process.cwd() : undefined,
  emit: publishOwned,
});
const knowledge = new Knowledge(app.getPath("userData"), hostRoot);
const recall = new Recall(app.getPath("userData"), hostRoot, undefined, (event, payload) => publish(event, payload), action => knowledge.withAccess(action));
const assetManager = new AssetRuntimeClient((method, payload) => backgroundRuntime.callPrivate(method, payload));
const recallBackup = new RecallBackupClient((method, payload) =>
  backgroundRuntime.callPrivate(method, payload)
);
const configArchive = new ConfigArchive(
  app.getPath("userData"),
  app.getVersion(), {},
  { call: (method, payload) => backgroundRuntime.call(0, method, payload) as never }
);
const llmKeyState: Pick<LlmKeyState, "run"> = {
  run: command => backgroundRuntime.call(0, "keys.call", command) as ReturnType<LlmKeyState["run"]>,
};
const llmConfiguration: Pick<LlmConfiguration, "load" | "save"> = {
  load: () => backgroundRuntime.call(0, "configuration.load", null) as ReturnType<LlmConfiguration["load"]>,
  save: (profiles, expectedRevision) => backgroundRuntime.call(0, "configuration.save", { profiles, expectedRevision }) as ReturnType<LlmConfiguration["save"]>,
};
const llmChatPersistence = new LlmChatPersistence(app.getPath("userData"));
const directoryTrees = new DirectoryTrees();
const directoryJanitor = new DirectoryJanitor({ trashItem: file => shell.trashItem(file), emit: publishOwned });
const directorySearch = new DirectorySearch(app.getAppPath(), { emit: publishOwned });
const symlinkMover = new SymlinkMover(app.getAppPath(), { emit: publishOwned });
const systemPulse = new SystemPulse(app.getAppPath(), { emit: publishOwned });
const imageCapture = new ImageCapture(app.getAppPath());
const managedBrowser = new ManagedBrowser();
const backgroundRuntime = new BackgroundRuntime({
  onBrowserOwnerClosed: () => managedBrowser.reset(),
  onKnowledgeOwnerClosed: () => knowledge.resetArchiveOwner(),
  onRecallOwnerClosed: () => recall.resetArchiveOwner(),
  services: createBackgroundHostServices({
    browser: managedBrowser,
    trashItem: filename => shell.trashItem(filename),
    builtinSkillRoot: path.join(builtinRoot, "skills"),
    recall,
    knowledge,
    environment: {
      assetStorageEnabled: true,
      browserCaptureEnabled: true,
      knowledgeArchiveEnabled: true,
      recallArchiveEnabled: true,
      appVersion: app.getVersion(),
      appMode: app.isPackaged ? "release" : "development",
      agentPresetRoot: path.join(builtinRoot, "agent-presets"),
      canvasTemplateRoot: path.join(builtinRoot, "canvases/templates/builtin"),
      pluginDevelopmentRoot: app.isPackaged ? undefined : process.env.AIO_PLUGIN_DEVELOPMENT_ROOT,
      root: app.getPath("userData"), runtimeRoot,
    },
    files: new ContextFilePolicyReader(app.getPath("userData"), async () =>
      ["desktop", "documents", "downloads"].flatMap(name => {
        try { return [app.getPath(name as "desktop" | "documents" | "downloads")]; }
        catch { return []; }
      })
    ),
    assetStorage: { inspectMedia: inspectAssetMedia, trashItem: filename => shell.trashItem(filename) },
    resolveProxy: (url) => session.defaultSession.resolveProxy(url),
    configuration: llmConfiguration,
    keys: llmKeyState,
  }),
  onBackupOwnerClosed: async () => {
    await recall.resetBackupSessions();
  },
  onRecallBackupProgress: (payload) => publish("recall-backup-progress", payload),
  onAssetEvent: (event, payload) => publish(event, payload),
  onAgentsChanged: () => publish("agents://changed", null),
  onChatGenerationsChanged: (ids) => publish("chat-generation://changed", ids),
  onChatContextProgress: (event) => publish(CHAT_CONTEXT_PROGRESS, event),
  onChatSearchEvent: (event) => publish("chat-search://event", event),
  onUserProfilesChanged: () => publish('user-profiles://changed', null),
  onPipelineSettingsChanged: () => publish('chat-pipeline://changed', null),
  onChatSettingsChanged: () => publish('chat-settings://changed', null),
  onQuickActionsChanged: () => publish('quick-actions://changed', null),
  onWorldbooksChanged: () => publish('worldbooks://changed', null),
  onRecallWorkspaceChanged: () => publish('recall-workspace://changed', null),
  onCanvasFilesChanged: () => publish('canvas-files://changed', null),
  onVisualPreviewChanged: () => publish('visual-preview://changed', null),
  onCanvasRuntimeChanged: () => publish('canvas-runtime://changed', null),
  onSkillSettingsChanged: () => publish('skill-settings://changed', null),
  onVcpSettingsChanged: () => publish('vcp-settings://changed', null),
  onAssetSettingsChanged: () => publish('asset-settings://changed', null),
  onSessionImportsChanged: () => publish('session-imports://changed', null),
  onSubAgentNavigationChanged: () => publish('sub-agent-navigation://changed', null),
  onTranscriptionSettingsChanged: () => publish('transcription-settings://changed', null),
  onDistillerySettingsChanged: () => publish('distillery-settings://changed', null),
  onDistilleryRecipesChanged: () => publish('distillery-recipes://changed', null),
  onDistilleryCookiesChanged: () => publish('distillery-cookies://changed', null),
  onVcpRuntimeChanged: () => publish('vcp-runtime://changed', null),
  onVcpEmoticonsChanged: () => publish('vcp-emoticons://changed', null),
  onToolSettingsChanged: () => publish('tool-settings://changed', null),
  onStartupChanged: () => publish('startup://changed', null),
  onPluginsChanged: () => publish('plugins://changed', null),
  onKeyState: snapshot => publish(LLM_KEY_STATE_EVENT, snapshot),
  spawnWorker: () => spawnBackgroundBun(path.join(app.isPackaged ? process.resourcesPath : hostRoot, "background-runtime")),
});
const codeFormatter = new CodeFormatter({
  root: app.getPath("userData"),
  spawnWorker: () => utilityProcess.fork(
    path.join(hostRoot, "code-formatter-worker.cjs"),
    [path.join(hostRoot, "native-runtime/knowledge-addon.node")],
    { stdio: "pipe", execArgv: [], serviceName: "AIO Hub Code Formatter" }
  ),
});
const windowAutomation = new WindowAutomation({
  spawnWorker: () => utilityProcess.fork(
    path.join(hostRoot, "window-automation-worker.cjs"),
    [path.join(hostRoot, "native-runtime/knowledge-addon.node")],
    { stdio: "pipe", execArgv: [], serviceName: "AIO Hub Window Automation" }
  ),
});
const webDistillery = new WebDistillery(app.getAppPath(), { networkOptions: () => distilleryNetworkOptions(app.getPath("userData")) });
const contentDeduplicator = new ContentDeduplicator(app.getAppPath(), { trashItem: file => shell.trashItem(file), emit: publishOwned });
const fileWatches = new FileWatches((owner, message) => {
  const document = documents().find(document => document.contents.id === owner);
  if (!document || document.contents.isDestroyed()) return false;
  document.contents.send(IPC_FILE_WATCH, message);
  return true;
});
const imageClipboard = new ImageClipboard({
  read: async () => {
    const item = (await clipboard.read()).find((item) =>
      item.types.some((type) => type.startsWith("image/"))
    );
    const format = item?.types.includes("image/png")
      ? "image/png"
      : item?.types.find((type) => type.startsWith("image/"));
    if (!item || !format)
      throw Object.assign(new Error("剪贴板中没有图片，请先复制图片"), {
        code: "CLIPBOARD_EMPTY",
      });
    const blob = await item.getType(format);
    if (!("arrayBuffer" in blob) || blob.size > 256 * 1024 * 1024)
      throw new Error("剪贴板图片过大，请缩小后重试");
    return new Uint8Array(await blob.arrayBuffer());
  },
  write: (png) =>
    clipboard.write([
      new ClipboardItem({
        "image/png": new Blob([new Uint8Array(png).buffer as ArrayBuffer], {
          type: "image/png",
        }),
      }),
    ]),
  decode: (bytes) => {
    const image = nativeImage.createFromBuffer(Buffer.from(bytes));
    if (image.isEmpty())
      throw new Error("图片无法解码，请选择 PNG、JPEG 或 ICO 图片");
    const { width, height } = image.getSize();
    return { bytes: new Uint8Array(image.toPNG()), width, height };
  },
});
const clipboardMonitor = new ClipboardMonitor({
  readText: () => clipboard.readText(),
  emit: (owner, content) => publishOwned(owner, "clipboard-changed", content),
  onError: (error) => console.warn("剪贴板监听读取失败", String(error)),
});
const ffmpeg = new FFmpegProcesses({ emit: publishOwned });
const gitCommands = new GitCommands({ trash: (file) => shell.trashItem(file), emit: publishOwned, networkOptions: () => gitNetworkOptions(app.getPath("userData")) });
const channelEpochs = new Map<number, number>();
function disposeSearchOwner(owner: number) {
  channelEpochs.set(owner, (channelEpochs.get(owner) ?? 0) + 1);
}
function commandChannelTokens(value: unknown): Set<string> {
  const tokens = new Set<string>(),
    seen = new Set<object>(),
    stack = [value];
  while (stack.length) {
    const entry = stack.pop();
    if (
      !entry ||
      typeof entry !== "object" ||
      seen.has(entry) ||
      ArrayBuffer.isView(entry) ||
      entry instanceof ArrayBuffer
    )
      continue;
    seen.add(entry);
    const token = (entry as Record<string, unknown>).__aiohubChannel;
    if (typeof token === "string" && /^[0-9a-f-]{36}$/i.test(token))
      tokens.add(token);
    else for (const value of Object.values(entry)) stack.push(value);
  }
  return tokens;
}
const canvasPreviews = new CanvasPreviews(
  app.getPath("userData"),
  (file, request) =>
    net.fetch(pathToFileURL(file).href, {
      method: request.method,
      headers: request.headers,
    })
);
const tokens = new Map<number, string>();
const assets = new Map<string, Map<string, Promise<string>>>();
function windowAssetPath(contentsId: number, src: string): string | undefined {
  if (!src.startsWith("asset://local/")) return;
  const token = tokens.get(contentsId);
  const url = new URL(src);
  if (!token || url.searchParams.get("token") !== token) return;
  try {
    const file = filePath(decodeURIComponent(url.pathname.slice(1)), undefined, basePaths());
    if (assets.get(token)?.has(file)) return file;
  } catch {
    // Only offer file actions for a local resource registered by this window.
  }
}
const pluginResources = new PluginResources(app.getPath("userData"), (token) =>
  assets.has(token)
);
const subscriptions = new Map<
  number,
  Map<number, { event: string; target?: EventTarget }>
>();
const initialDeepLinks = readDeepLinks(process.argv);
const deepLinks = new PendingDeepLinks(initialDeepLinks);
// Chromium scopes the process singleton to userData; isolated data roots stay independent.
if (!app.requestSingleInstanceLock({ urls: initialDeepLinks })) {
  dialog.showErrorBox(
    "无法打开数据目录",
    "该数据目录已被另一个实例使用，请关闭该实例，或选择其他数据目录后重试"
  );
  app.exit(0);
}
const workspaceWindows = new WorkspaceWindows({
  windows,
  create: createWindow,
  emit: publish,
  transparent: process.platform === "win32",
});
const dragSessions = new DragSessions({
  workspace: workspaceWindows, windows,
  cursor: () => screen.getCursorScreenPoint(),
  input: () => dragInputState(app.getAppPath()),
  emit: publishOwned,
  error: error => console.error("拖拽分离失败", error),
});
const detached = workspaceWindows.detached;
const desktopControls = new DesktopControls({
  createTray: createSystemTray,
  showMain: showMainWindow,
  hideMain: () => windows.get("main")?.hide(),
  minimizeMain: () => windows.get("main")?.minimize(),
  hasCompanions: () => windows.size > 1,
  confirmExit: confirmApplicationExit,
  emitSettings: (sectionId) =>
    emitMainEvent("navigate-to-settings", { sectionId }),
});
const windowResizes = new WindowResizes((error) =>
  console.warn("窗口缩放恢复失败", error)
);
const cancelWindowResize = (owner: number) => {
  try {
    windowResizes.cancel(owner);
  } catch (error) {
    console.warn("窗口缩放恢复失败", error);
  }
};
let quitting = false;
let hostDrained = false;
let logQueue = Promise.resolve<unknown>(undefined);
const windowStates = new WindowStateStore(app.getPath("userData"));
const unknownOperation = (name: string): never => {
  throw Object.assign(
    new Error("当前操作未注册，请更新应用后重试"),
    { code: "UNKNOWN_OPERATION", capability: name }
  );
};
const str = (value: unknown): string => {
  if (typeof value !== "string") throw new Error("参数需为字符串");
  return value;
};
const bool = (value: unknown): boolean => {
  if (typeof value !== "boolean") throw new Error("参数需为布尔值");
  return value;
};
const record = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("参数需为对象");
  return value as Record<string, unknown>;
};
function documentMetadata(windowLabel: string, webviewLabel?: string): HostMetadata {
  const platform =
    process.platform === "win32"
      ? "windows"
      : process.platform === "darwin"
        ? "macos"
        : "linux";
  return {
    platform: "electron",
    label: windowLabel,
    ...(webviewLabel ? { webviewLabel } : {}),
    appName: "AIO Hub",
    appVersion: app.getVersion(),
    ...(devControl && !webviewLabel ? { devControl: true } : {}),
    os: {
      platform,
      type: platform,
      arch:
        (
          { x64: "x86_64", ia32: "x86", arm64: "aarch64" } as Record<
            string,
            string
          >
        )[os.arch()] ?? os.arch(),
      version: os.release(),
      hostname: os.hostname(),
      locale: app.getLocale(),
    },
  };
}
function disposeDocument(contentsId: number) {
  subscriptions.delete(contentsId);
  httpRequests.disposeOwner(contentsId);
  fileWatches.disposeOwner(contentsId);
  clipboardMonitor.disposeOwner(contentsId);
  ffmpeg.disposeOwner(contentsId);
  gitCommands.disposeOwner(contentsId);
  directoryTrees.disposeOwner(contentsId);
  directoryJanitor.disposeOwner(contentsId);
  contentDeduplicator.disposeOwner(contentsId);
  directorySearch.disposeOwner(contentsId);
  symlinkMover.disposeOwner(contentsId);
  systemPulse.disposeOwner(contentsId);
  webDistillery.disposeOwner(contentsId);
  imageCapture.disposeOwner(contentsId);
  windowAutomation.disposeOwner(contentsId);
  externalPlayer.disposeOwner(contentsId);
  shellProcesses.disposeOwner(contentsId);
  colorPicker.disposeOwner(contentsId);
  llmInspector.disposeOwner(contentsId);
  appUpdates.disposeOwner(contentsId);
  codeFormatter.disposeOwner(contentsId);
  backgroundRuntime.disposeOwner(contentsId);
  sidecars.disposeOwner(contentsId);
  disposeSearchOwner(contentsId);
  cancelWindowResize(contentsId);
  dragSessions.disposeOwner(contentsId);
  workspaceWindows.disposeOwner(contentsId);
  visualPreviews.disposeOwner(contentsId);
  canvasPreviews.disposeOwner(contentsId);
  managedWebviews.disposeOwner(contentsId);
}
const childDocuments = {
  register(document: ViewDocument, token: string) {
    tokens.set(document.contents.id, token);
    assets.set(token, new Map());
  },
  dispose: disposeDocument,
  unregister(owner: number) {
    const token = tokens.get(owner);
    if (token) assets.delete(token);
    tokens.delete(owner);
    channelEpochs.delete(owner);
  },
};
const visualPreviews = new VisualPreviews({
  ...childDocuments,
  root: hostRoot,
  devOrigin,
  metadata: label => ({ ...documentMetadata(label), devControl: false }),
  create: options => new BrowserWindow(options),
});
const managedWebviews = new ManagedWebviews({
  windows, root: hostRoot, devOrigin,
  metadata: (label, parent) => documentMetadata(parent, label) as unknown as Record<string, unknown>,
  create: webPreferences => new WebContentsView({ webPreferences }),
  sessionFromPath: directory => {
    const isolated = session.fromPath(directory);
    if (isolated === session.defaultSession) throw new Error("外部子视图需要使用独立于应用的存储目录");
    return isolated;
  },
  scale: win => screen.getDisplayMatching(win.getBounds()).scaleFactor,
  ...childDocuments,
  publish: (event, payload, label) => publish(event, payload, { kind: "Webview", label }),
});
function documents(): ViewDocument[] {
  return [...[...windows].filter(([,win]) => !win.isDestroyed()).map(([label,win]) => ({ label, windowLabel: label, window: win, contents: win.webContents })), ...managedWebviews.documents()];
}
function trusted(
  event: IpcMainInvokeEvent | IpcMainEvent,
  operation?: string,
  args?: Record<string, unknown>
): ViewDocument {
  const document = documents().find(document => document.contents === event.sender) ??
    visualPreviews.documentFor(event.sender, event.senderFrame?.url ?? "", operation, args);
  if (
    !document ||
    event.senderFrame !== event.sender.mainFrame ||
    event.senderFrame?.origin !== (devOrigin ?? "aiohub://app") ||
    !isTrustedDocument(event.senderFrame?.url ?? "", devOrigin)
  )
    throw new Error("IPC 来源未获授权");
  return document;
}
const targetLabel = (target?: EventTarget) =>
  typeof target === "string" ? target : target?.label;
/** Deliver private operation events only to subscriptions in the owning document. */
function publishOwned(owner: number, event: string, payload: unknown): boolean {
  const document = documents().find(document => !document.contents.isDestroyed() && document.contents.id === owner);
  if (!document) return false;
  for (const [id, sub] of subscriptions.get(owner) ?? []) {
    if (sub.event !== event) continue;
    const scope = targetLabel(sub.target);
    if (scope && scope !== document.label && !(typeof sub.target === "object" && sub.target.kind === "Window" && scope === document.windowLabel)) continue;
    document.contents.send(IPC_EVENT, { event, id, payload, windowLabel: document.label });
  }
  return true;
}
function publish(event: string, payload?: unknown, target?: EventTarget) {
  const destination = targetLabel(target);
  for (const document of documents()) {
    if (document.contents.isDestroyed()) continue;
    for (const [id, sub] of subscriptions.get(document.contents.id) ?? []) {
      if (sub.event !== event) continue;
      const scope = targetLabel(sub.target);
      const actual = typeof target === "object" && target.kind === "Window" ? document.windowLabel : document.label;
      if (destination && (scope ? scope !== destination : actual !== destination)) continue;
      document.contents.send(IPC_EVENT, { event, id, payload, windowLabel: destination });
    }
  }
}

function basePaths(): Record<number, string> {
  const data = app.getPath("userData");
  return {
    1: app.getPath("music"),
    2: path.join(app.getPath("userData"), "cache"),
    3: app.getPath("appData"),
    4: app.getPath("appData"),
    5: app.getPath("appData"),
    6: app.getPath("documents"),
    7: app.getPath("downloads"),
    8: app.getPath("pictures"),
    9: path.join(os.homedir(), "Public"),
    10: app.getPath("videos"),
    11: rendererRoot,
    12: app.getPath("temp"),
    13: data,
    14: data,
    15: data,
    16: path.join(data, "cache"),
    17: path.join(data, "logs"),
    18: app.getPath("desktop"),
    19: path.dirname(app.getPath("exe")),
    20:
      process.platform === "win32"
        ? path.join(process.env.WINDIR ?? "C:/Windows", "Fonts")
        : "/usr/share/fonts",
    21: os.homedir(),
    22: app.getPath("temp"),
    23: path.join(os.homedir(), "Templates"),
  };
}
function pathOperation(method: string, args: unknown[]) {
  const bases = basePaths();
  const directories: Record<string, number> = {
    audioDir: 1,
    cacheDir: 2,
    configDir: 3,
    dataDir: 4,
    localDataDir: 5,
    documentDir: 6,
    downloadDir: 7,
    pictureDir: 8,
    publicDir: 9,
    videoDir: 10,
    resourceDir: 11,
    tempDir: 12,
    appConfigDir: 13,
    appDataDir: 14,
    appLocalDataDir: 15,
    appCacheDir: 16,
    appLogDir: 17,
    desktopDir: 18,
    executableDir: 19,
    fontDir: 20,
    homeDir: 21,
    runtimeDir: 22,
    templateDir: 23,
  };
  if (directories[method]) return bases[directories[method]];
  switch (method) {
    case "join":
      return path.join(...args.map(str));
    case "resolve":
      return path.resolve(...args.map(str));
    case "normalize":
      return path.normalize(str(args[0]));
    case "isAbsolute":
      return path.isAbsolute(str(args[0]));
    case "dirname":
      return path.dirname(str(args[0]));
    case "basename":
      return path.basename(
        str(args[0]),
        args[1] === undefined ? undefined : str(args[1])
      );
    case "extname":
      return path.extname(str(args[0])).slice(1);
    case "resolveResource":
      return scopedPath(rendererRoot, str(args[0]));
    default:
      return unknownOperation("path." + method);
  }
}
const size = (value: unknown, factor: number) => {
  const v = record(value);
  const f = v.type === "Physical" ? factor : 1;
  const width = Math.round(Number(v.width) / f),
    height = Math.round(Number(v.height) / f);
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width < 1 ||
    height < 1
  )
    throw new Error("窗口尺寸无效");
  return [width, height] as const;
};
function windowCall(
  label: string,
  method: string,
  value?: unknown,
  owner?: number
): unknown {
  const win = windows.get(label);
  if (!win || win.isDestroyed()) throw new Error("窗口已关闭：" + label);
  const factor = screen.getDisplayMatching(win.getBounds()).scaleFactor;
  switch (method) {
    case "show":
      win.show();
      return;
    case "hide":
      if (label === "main") return desktopControls.hideMain();
      win.hide();
      return;
    case "close":
      win.close();
      return;
    case "destroy":
      saveWindowBeforeClose(label);
      win.destroy();
      return;
    case "minimize":
      win.minimize();
      return;
    case "maximize":
      win.maximize();
      return;
    case "unmaximize":
      win.unmaximize();
      return;
    case "unminimize":
      win.restore();
      return;
    case "toggleMaximize":
      if (win.isMaximized()) win.unmaximize();
      else win.maximize();
      return;
    case "setFocus":
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      return;
    case "isFullscreen":
      return win.isFullScreen();
    case "isMaximized":
      return win.isMaximized();
    case "isMinimized":
      return win.isMinimized();
    case "isFocused":
      return win.isFocused();
    case "isAlwaysOnTop":
      return win.isAlwaysOnTop();
    case "isVisible":
      return win.isVisible();
    case "isResizable":
      return win.isResizable();
    case "isDecorated":
      return windowDecorations.get(win) ?? false;
    case "scaleFactor":
      return factor;
    case "innerSize":
    case "outerSize": {
      const bounds = method === "innerSize" ? win.getContentBounds() : win.getBounds();
      const physical = process.platform === "win32"
        ? screen.dipToScreenRect(win, bounds)
        : { width: Math.round(bounds.width * factor), height: Math.round(bounds.height * factor) };
      return { width: physical.width, height: physical.height };
    }
    case "innerPosition":
    case "outerPosition": {
      const bounds = method === "innerPosition" ? win.getContentBounds() : win.getBounds();
      const physical = process.platform === "win32"
        ? screen.dipToScreenRect(win, bounds)
        : { x: Math.round(bounds.x * factor), y: Math.round(bounds.y * factor) };
      return { x: physical.x, y: physical.y };
    }
    case "setTitle":
      win.setTitle(str(value));
      return;
    case "setResizable":
      win.setResizable(Boolean(value));
      return;
    case "setAlwaysOnTop":
      win.setAlwaysOnTop(Boolean(value));
      return;
    case "setShadow":
      win.setHasShadow(Boolean(value));
      return;
    case "setSkipTaskbar":
      win.setSkipTaskbar(Boolean(value));
      return;
    case "setFullscreen":
      win.setFullScreen(Boolean(value));
      return;
    case "setDecorations": {
      const decorations = bool(value);
      if (process.platform !== "win32" && decorations === windowDecorations.get(win)) return;
      return externalPlayer.setDecorations(win, decorations).then(() => { windowDecorations.set(win, decorations); });
    }
    case "setSize":
      win.setSize(...size(value, factor));
      return;
    case "setMinSize":
      win.setMinimumSize(...size(value, factor));
      return;
    case "setMaxSize":
      win.setMaximumSize(...size(value, factor));
      return;
    case "setPosition": {
      const v = record(value);
      const f = v.type === "Physical" ? factor : 1;
      const x = Math.round(Number(v.x) / f),
        y = Math.round(Number(v.y) / f);
      if (!Number.isFinite(x) || !Number.isFinite(y))
        throw new Error("窗口位置无效");
      const point = v.type === "Physical" && process.platform === "win32"
        ? screen.screenToDipPoint({ x: Number(v.x), y: Number(v.y) })
        : { x, y };
      win.setPosition(Math.round(point.x), Math.round(point.y));
      return;
    }
    case "setBackgroundColor":
      win.setBackgroundColor(windowBackgroundColor(value));
      return;
    case "startResizeDragging":
      return windowResizes.begin(win, owner ?? -1, value);
    case "updateResizeDragging":
      return windowResizes.update(win, owner ?? -1, value);
    case "endResizeDragging":
      return windowResizes.end(win, owner ?? -1, value);
    case "startDragging":
      return; // Native Chromium app-region performs the drag; no renderer coordinate polling.
    default:
      return unknownOperation("window." + method);
  }
}
function saveWindow(label: string) {
  const win = windows.get(label);
  if (!win || win.isDestroyed()) throw new Error("窗口已关闭");
  windowStates.save([[label, win]]);
}
function snapshotWindows() {
  windowStates.save(windows);
}
function saveWindowBeforeClose(label: string) {
  try {
    saveWindow(label);
  } catch (error) {
    console.warn("关闭前窗口配置保存失败", error);
  }
}
async function createWindow(
  label: string,
  options: Record<string, unknown> = {}
) {
  if (!/^[a-zA-Z0-9_:.-]{1,128}$/.test(label)) throw new Error("窗口标识无效");
  if (windows.has(label)) {
    windowCall(label, "setFocus");
    return;
  }
  if (managedWebviews.all().some(view => view.label === label)) throw new Error("标识已被子 WebView 使用：" + label);
  const route = typeof options.url === "string" ? options.url : "/";
  const url = new URL(route, devOrigin ?? "aiohub://app/");
  if (!isTrustedDocument(url.href, devOrigin))
    throw new Error("窗口仅允许加载应用页面");
  const token = randomUUID();
  const metadata = documentMetadata(label);
  const positive = (value: unknown, fallback: number) =>
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 1 &&
    value <= 16384
      ? Math.round(value)
      : fallback;
  const win = new BrowserWindow({
    width: positive(options.width, 1280),
    height: positive(options.height, 800),
    minWidth: positive(options.minWidth, 600),
    minHeight: positive(options.minHeight, 400),
    title: typeof options.title === "string" ? options.title : devOrigin ? "AIO Hub (Dev)" : "AIO Hub",
    frame: options.decorations === true,
    show: false,
    backgroundColor: options.transparent === true ? "#00000000" : "#191919",
    transparent: options.transparent === true,
    skipTaskbar: options.skipTaskbar === true,
    icon: path.join(hostRoot, "icon.png"),
    resizable: options.resizable !== false,
    alwaysOnTop: options.alwaysOnTop === true,
    webPreferences: {
      preload: path.join(hostRoot, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      webviewTag: false,
      additionalArguments: [
        "--aio-bootstrap=" +
          encodeURIComponent(JSON.stringify({ metadata, assetToken: token })),
      ],
    },
  });
  if (devOrigin && label === "main") {
    // Keep the dev marker when the renderer loads its default HTML title.
    win.on("page-title-updated", (event) => event.preventDefault());
  }
  installDevToolsShortcuts(win.webContents);
  windows.set(label, win);
  windowDecorations.set(win, options.decorations === true);
  if (options.transparent === true) transparentWindows.add(win);
  tokens.set(win.webContents.id, token);
  assets.set(token, new Map());
  const contentsId = win.webContents.id;
  installContextMenu(win, (src) => windowAssetPath(contentsId, src));
  win.webContents.setWindowOpenHandler(({ url }) => {
    void Promise.resolve()
      .then(() => shell.openExternal(externalUrl(url)))
      .catch((error) => console.warn("外部链接打开失败", String(error)));
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event, destination) => {
    if (!isTrustedDocument(destination, devOrigin)) event.preventDefault();
  });
  win.webContents.on("will-redirect", (event, destination) => {
    if (!isTrustedDocument(destination, devOrigin)) event.preventDefault();
  });
  win.webContents.on("will-attach-webview", (event) => event.preventDefault());
  win.webContents.on(
    "did-start-navigation",
    (_event, _url, inPlace, isMainFrame) => {
      if (isMainFrame && !inPlace) {
        disposeDocument(contentsId);
      }
    }
  );
  win.on("move", () =>
    publish("tauri://move", windowCall(label, "outerPosition"), label)
  );
  win.on("resize", () =>
    publish("tauri://resize", windowCall(label, "innerSize"), label)
  );
  win.on("focus", () => publish("tauri://focus", true, label));
  win.on("blur", () => {
    cancelWindowResize(contentsId);
    publish("tauri://focus", false, label);
  });
  win.on("hide", () => cancelWindowResize(contentsId));
  win.on("minimize", () => cancelWindowResize(contentsId));
  win.on("maximize", () => {
    windowStates.rememberMaximized(win, true);
    cancelWindowResize(contentsId);
  });
  win.on("unmaximize", () => windowStates.rememberMaximized(win, false));
  win.on("enter-full-screen", () => cancelWindowResize(contentsId));
  win.on("query-session-end", () => saveWindowBeforeClose(label));
  win.on("session-end", () => {
    saveWindowBeforeClose(label);
    quitting = true;
    void hostShutdown.request();
  });
  win.on("close", (event) => {
    if (quitting) return;
    saveWindowBeforeClose(label);
    const hasHandler = Array.from(
      subscriptions.get(contentsId)?.values() ?? []
    ).some((sub) => sub.event === "tauri://close-requested");
    if (hasHandler) {
      event.preventDefault();
      publish("tauri://close-requested", undefined, label);
      return;
    }
    if (label === "main") {
      event.preventDefault();
      void desktopControls
        .requestMainClose()
        .catch((error) => reportTrayError("关闭主窗口失败", error));
    }
  });
  win.webContents.on("render-process-gone", () => disposeDocument(contentsId));
  win.on("closed", () => {
    disposeDocument(contentsId);
    workspaceWindows.closed(label);
    channelEpochs.delete(contentsId);
    tokens.delete(contentsId);
    assets.delete(token);
    windows.delete(label);
    publish("tauri://destroyed", { label });
  });
  try {
    const saved = windowStates.get(
      label,
      screen.getAllDisplays().map((display) => display.workArea)
    );
    if (saved) restoreWindowState(win, saved, process.platform === "win32");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT")
      console.warn("窗口配置读取失败", String(error));
  }
  win.once("ready-to-show", () => {
    if (options.visible !== false) win.show();
  });
  try {
    await win.loadURL(url.href);
  } catch (error) {
    win.destroy();
    throw error;
  }
}
if (devOrigin && !app.isPackaged) {
  const directory = path.join(hostRoot, "background-runtime");
  let appliedRevision = "";
  let update = Promise.resolve();
  const watcher = watchFiles(directory, (_event, name) => {
    if (name !== ".dev-revision" || quitting) return;
    // A second build can finish while the previous backend is still booting.
    // Serialize revisions so that build is applied too; duplicate fs events reuse it.
    update = update
      .then(async () => {
        if (quitting) return;
        const revision = await fs.readFile(
          path.join(directory, ".dev-revision"),
          "utf8"
        );
        if (!revision || revision === appliedRevision) return;
        await restartBackend();
        appliedRevision = revision;
      })
      .catch((error) => reportTrayError("更新后端失败", error));
  });
  app.once("will-quit", () => watcher.close());
  // The dev launcher keeps Vite and the data directory while this host drains and exits.
  let restartRevision = "";
  const hostWatcher = watchFiles(hostRoot, (_event, name) => {
    if (name !== ".dev-host-restart" || quitting) return;
    void fs.readFile(path.join(hostRoot, ".dev-host-restart"), "utf8")
      .then(async (revision) => {
        if (!revision || revision === restartRevision || quitting) return;
        restartRevision = revision;
        await exitApplication(0);
      })
      .catch((error) => reportTrayError("开发实例重启失败", error));
  });
  app.once("will-quit", () => hostWatcher.close());
}
let openingMainWindow: Promise<void> | undefined;
async function showMainWindow() {
  if (openingMainWindow) await openingMainWindow;
  const main = windows.get("main");
  if (main && !main.isDestroyed()) {
    if (main.isMinimized()) main.restore();
    main.show();
    main.focus();
    return;
  }
  openingMainWindow = createWindow("main");
  try {
    await openingMainWindow;
  } finally {
    openingMainWindow = undefined;
  }
}

function emitMainEvent(event: string, payload?: unknown): boolean {
  const main = windows.get("main");
  if (!main || main.isDestroyed() || main.webContents.isDestroyed())
    return false;
  const listening = [
    ...(subscriptions.get(main.webContents.id)?.values() ?? []),
  ].some(
    (sub) =>
      sub.event === event &&
      (!targetLabel(sub.target) || targetLabel(sub.target) === "main")
  );
  if (listening) publish(event, payload, "main");
  return listening;
}
const hostShutdown = new HostShutdown({
  snapshot: snapshotWindows,
  stop: () => {
    quitting = true;
    return [
      () => fileWatches.disposeAll(),
      () => clipboardMonitor.disposeAll(), () => directoryTrees.disposeAll(),
      () => desktopControls.destroy(), () => agentControl.stop(),
      () => ffmpeg.shutdown(), () => gitCommands.shutdown(),
      () => directoryJanitor.shutdown(), () => contentDeduplicator.shutdown(),
      () => directorySearch.shutdown(), () => symlinkMover.shutdown(),
      () => systemPulse.shutdown(), () => webDistillery.shutdown(),
      () => imageCapture.shutdown(), () => windowAutomation.shutdown(),
      () => codeFormatter.shutdown(),
       () => externalPlayer.shutdown(),
      () => shellProcesses.shutdown(),
      () => colorPicker.shutdown(),
      () => llmInspector.shutdown(),
      () => appUpdates.shutdown(),
      () => visualPreviews.shutdown(),
      () => managedWebviews.shutdown(),
      () => vcpAdminWindow.shutdown(),
      () => dragSessions.shutdown(),
      () => llmChatPersistence.shutdown(),
      async () => {
        try { await recallBackup.shutdown(); }
        finally { try { await backgroundRuntime.shutdown(); } finally { await recall.shutdown(); } }
      },
      () => knowledge.shutdown(),
      () => sidecars.shutdown(),
    ];
  },
  report: (error) => console.error("应用退出收尾失败", error),
  exit: (code) => {
    dataDirectoryLock?.release();
    hostDrained = true;
    const install = code === 0 ? appUpdates.takeInstallation() : undefined;
    if (install) install();
    else if (code === 0) app.quit();
    else app.exit(code);
  },
});
function exitApplication(code: number, relaunch = false) {
  return hostShutdown.request(code, async () => {
    if (!(await comfyEditorWindows.closeAll())) return false;
    if (relaunch && !appUpdates.hasPendingInstall) app.relaunch();
    quitting = true;
    return true;
  });
}
async function confirmApplicationExit() {
  if (emitMainEvent("request-close-confirmation")) return;
  const main = windows.get("main");
  if (!main || main.isDestroyed()) return;
  const answer = await dialog.showMessageBox(main, {
    type: "question",
    message: "确定要退出程序吗？",
    buttons: ["取消", "退出"],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
  if (answer.response === 1) await exitApplication(0);
}
let restartingBackend: Promise<void> | undefined;
function restartBackend(): Promise<void> {
  if (restartingBackend) return restartingBackend;
  const task = backgroundRuntime
    .restart()
    .then(() => {
      publish("vcp-runtime://changed", null);
      console.info("[Backend] 后端已重启");
    })
    .finally(() => {
      if (restartingBackend === task) restartingBackend = undefined;
    });
  restartingBackend = task;
  return task;
}
function createSystemTray(): Tray {
  const tray = new Tray(
    nativeImage.createFromPath(path.join(hostRoot, "icon.png"))
  );
  const show = () => {
    void showMainWindow().catch((error) =>
      reportTrayError("显示主窗口失败", error)
    );
  };
  try {
    tray.setToolTip(devOrigin ? "AIO Hub（开发）" : "AIO Hub");
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: "显示主窗口", click: show },
        {
          label: "隐藏主窗口",
          click: () => {
            void desktopControls
              .hideMain()
              .catch((error) => reportTrayError("隐藏主窗口失败", error));
          },
        },
        {
          label: "重启前端",
          click: () => {
            void showMainWindow()
              .then(() => windows.get("main")?.webContents.reload())
              .catch((error) => reportTrayError("重启前端失败", error));
          },
        },
        {
          label: "重启后端",
          click: (_item) => {
            _item.enabled = false;
            void restartBackend()
              .catch((error) => reportTrayError("重启后端失败", error))
              .finally(() => {
                _item.enabled = true;
              });
          },
        },
        {
          label: "清除窗口配置",
          click: () => {
            void clearWindowConfigs().catch((error) =>
              reportTrayError("清除窗口配置失败", error)
            );
          },
        },
        { type: "separator" },
        {
          label: "退出",
          click: () => app.quit(),
        },
      ])
    );
    tray.on("double-click", show);
    return tray;
  } catch (error) {
    tray.destroy();
    throw error;
  }
}
function reportTrayError(action: string, error: unknown) {
  console.error(action, error);
  dialog.showErrorBox(
    action,
    error instanceof Error ? error.message : String(error)
  );
}
async function clearWindowConfigs() {
  windowStates.clear();
}
async function command(
  name: string,
  args: Record<string, unknown>,
  win: BrowserWindow,
  contents = win.webContents,
  documentLabel = [...windows].find(([, candidate]) => candidate === win)?.[0] ?? "main"
): Promise<unknown> {
  switch (name) {
    case "open_comfy_editor_window":
      // Keep other IPC live while a page can still cancel shutdown.
      if (hostShutdown.started) throw new Error("正在关闭编辑器，请稍后再试");
      return comfyEditorWindows.open({
        connectionId: str(args.connectionId),
        url: str(args.url),
        name: str(args.name),
      });
    case "comfy_editor_image":
      return comfyEditorWindows.editorImage(contents, {
        connectionId: str(args.connectionId),
        editorUrl: str(args.editorUrl),
        requestId: str(args.requestId),
      }, args.filename == null ? null : str(args.filename));
    case "enable_comfy_publish":
      if (hostShutdown.started) throw new Error("正在关闭编辑器，请稍后再试");
      return comfyEditorWindows.enablePublish(contents, {
        apiBaseUrl: str(args.apiBaseUrl),
        connectionId: str(args.connectionId),
        url: str(args.url),
      });
    case "open_vcp_admin_panel_window":
      return vcpAdminWindow.open(String(args.url));
    case "find_player_windows":
    case "get_player_window_rect":
    case "is_window_valid":
    case "get_external_player_status":
    case "get_mpc_be_status":
    case "create_danmaku_overlay_window":
    case "close_danmaku_overlay_window":
    case "set_danmaku_overlay_zorder":
    case "bring_danmaku_overlay_to_top":
    case "set_danmaku_overlay_ignore_cursor":
      return externalPlayer.run(contents.id, name, args);
    case "background_runtime_get_status":
      return backgroundRuntime.getStatus();
    case "git_scan_repositories":
    case "git_get_repo_status":
    case "git_get_file_diff":
    case "git_get_commit_file_diff":
    case "git_read_file_preview_binary":
    case "git_stage_files":
    case "git_unstage_files":
    case "git_discard_files":
    case "git_cherry_pick":
    case "git_revert":
    case "git_export_commits":
    case "git_update_commit_message":
    case "git_format_log":
    case "git_push":
    case "git_pull":
    case "git_compare_local":
    case "git_sync_local":
    case "git_undo_last_commit":
    case "git_commit_amend":
    case "git_checkout_branch":
    case "git_create_branch":
    case "git_delete_branch":
    case "git_merge_branch":
    case "git_create_tag":
    case "git_push_tag":
    case "git_delete_tag":
    case "git_stash_save":
    case "git_stash_pop":
    case "git_stash_apply":
    case "git_stash_drop":
    case "git_open_terminal":
    case "git_commit":
    case "git_get_branches":
    case "git_get_incremental_commits":
    case "git_get_branch_commits":
    case "git_get_commit_detail":
    case "git_get_remote_url":
    case "git_get_tags":
    case "git_stash_list":
    case "git_get_repo_overview":
    case "git_load_repository_stream":
    case "git_load_incremental_stream":
    case "git_enrich_commits_stream":
    case "git_cancel_load":
    case "git_cancel_enrich":
    case "git_load_repository":
      return gitCommands.runCommand(contents.id, name, args);
    case "knowledge_initialize":
    case "knowledge_create_library":
    case "knowledge_update_library":
    case "knowledge_apply_library_config":
    case "knowledge_list_libraries":
    case "knowledge_delete_library":
    case "knowledge_ingest_document":
    case "knowledge_enqueue_paths":
    case "knowledge_list_sources":
    case "knowledge_list_ingest_tasks":
    case "knowledge_claim_ingest_task":
    case "knowledge_complete_ingest_task":
    case "knowledge_fail_ingest_task":
    case "knowledge_cancel_ingest_task":
    case "knowledge_retry_ingest_task":
    case "knowledge_add_directory_source":
    case "knowledge_rescan_directory_source":
    case "knowledge_remove_source":
    case "knowledge_list_documents":
    case "knowledge_update_document_tags":
    case "knowledge_list_chunks":
    case "knowledge_list_unvectorized_chunks":
    case "knowledge_delete_document":
    case "knowledge_rebuild_library":
    case "knowledge_save_chunk_vectors":
    case "knowledge_get_index_status":
    case "knowledge_switch_embedding_route":
    case "knowledge_search":
      return knowledge.run(name, args);
    case "recall_export_backup":
    case "recall_export_backups":
    case "recall_cancel_backup_operation":
    case "recall_import_backup":
      return recallBackup.run(name, args, contents.id);
    case "recall_list_retrieval_presets":
    case "recall_list_retrieval_modules":
    case "recall_get_retrieval_pipeline_template":
    case "recall_compile_retrieval_pipeline":
    case "recall_compile_custom_retrieval_pipeline":
    case "recall_run_retrieval_pipeline":
    case "recall_run_custom_retrieval_pipeline":
    case "recall_retrieval_cache_get":
    case "recall_retrieval_cache_set":
    case "recall_retrieval_cache_clear":
    case "recall_retrieval_cache_stats":
    case "recall_monitor_heartbeat":
    case "recall_initialize":
    case "recall_inspect_legacy_migration":
    case "recall_preview_legacy_migration":
    case "recall_run_legacy_migration":
    case "recall_confirm_legacy_cleanup":
    case "recall_debug_reset_legacy_migration":
    case "recall_get_library_stats":
    case "recall_flush_all_tag_pools":
    case "recall_batch_import_files":
    case "recall_inspect_backup":
    case "recall_inspect_backups":
    case "recall_import_legacy_backup_to_knowledge":
    case "recall_warmup":
    case "recall_list_bases":
    case "recall_load_base_meta":
    case "recall_save_base_meta":
    case "recall_delete_base":
    case "recall_clone_base":
    case "recall_export_base":
    case "recall_load_entry":
    case "recall_get_entries":
    case "recall_list_entry_ids":
    case "recall_upsert_entry":
    case "recall_delete_entry":
    case "recall_batch_upsert_entries":
    case "recall_batch_patch_entries":
    case "recall_batch_delete_entries":
    case "recall_update_entry_vector":
    case "recall_check_vector_coverage":
    case "recall_clear_legacy_vectors":
    case "recall_clear_all_other_vectors":
    case "recall_load_model_vectors":
    case "recall_get_missing_tags":
    case "recall_sync_tag_vectors":
    case "recall_list_all_tags":
    case "recall_get_tag_pool_stats":
    case "recall_rebuild_tag_pool_index":
    case "recall_clear_tag_pool":
    case "recall_list_tag_pool_models":
    case "recall_clear_other_tag_pools":
    case "recall_get_embedding_cache":
    case "recall_set_embedding_cache":
    case "recall_clear_embedding_cache":
      return recall.run(name, args);
    case "open_file_directory":
    case "open_path_force":
    case "open_url":
      return desktopOpen(name, args, shell);
    case "format_code":
    case "code_formatter_status":
      return codeFormatter.runCommand(contents.id, name, args);
    case "wa_get_windows":
    case "wa_get_self_pid":
    case "wa_get_pixel":
    case "wa_capture_window":
    case "wa_send_click":
    case "wa_send_keypress":
    case "wa_get_client_rect":
    case "wa_is_window_valid":
      return windowAutomation.runCommand(contents.id, name, args);
    case "capture_screen_rect":
    case "check_native_ocr_availability":
    case "native_ocr":
      return imageCapture.runCommand(contents.id, name, args);
    case "distillery_quick_fetch":
    case "distillery_start_proxy":
    case "distillery_stop_proxy":
    case "distillery_get_proxy_port":
    case "distillery_get_proxy_origin":
    case "distillery_set_proxy_cookies":
    case "distillery_get_proxy_cookies":
    case "distillery_set_proxy_local_storage":
    case "distillery_check_crypto":
    case "distillery_encrypt_cookie_values":
    case "distillery_decrypt_cookie_values":
      return webDistillery.runCommand(contents.id, name, args);
    case "start_pulse":
    case "stop_pulse":
      return systemPulse.runCommand(contents.id, name, args);
    case "validate_file_for_link":
    case "validate_files_for_link":
    case "preflight_symlink_operation":
    case "move_and_link":
    case "create_links_only":
    case "cancel_move_operation":
    case "get_latest_operation_log":
    case "get_all_operation_logs":
      return symlinkMover.runCommand(contents.id, name, args);
    case "dir_search":
    case "dir_search_cancel":
    case "dir_replace":
    case "dir_replace_single":
    case "dir_replace_preview":
    case "dir_search_copy_files":
    case "dir_search_move_files":
      return directorySearch.runCommand(contents.id, name, args);
    case "scan_content_duplicates":
    case "stop_dedup_scan":
    case "read_file_content_for_diff":
    case "delete_duplicate_files":
      return contentDeduplicator.runCommand(contents.id, name, args);
    case "analyze_directory_for_cleanup":
    case "cleanup_items":
    case "stop_directory_scan":
    case "stop_directory_cleanup":
      return directoryJanitor.runCommand(contents.id, name, args);
    case "generate_directory_tree":
      return directoryTrees.generate(contents.id, args);
    case "check_ffmpeg_availability":
    case "check_command_version":
    case "run_ffmpeg_plan":
    case "kill_ffmpeg_process":
    case "get_media_metadata":
    case "get_full_media_info":
    case "get_media_keyframes":
    case "extract_video_frames":
      return ffmpeg.run(contents.id, name, args);
    case "start_clipboard_monitor":
      return clipboardMonitor.start(contents.id);
    case "stop_clipboard_monitor":
      return clipboardMonitor.disposeOwner(contents.id);
    case "get_clipboard_content_type":
      return clipboardMonitor.contentType(contents.id);
    case "get_system_fonts":
      return normalizeFontFamilies(
        await contents.executeJavaScript(FONT_FAMILIES_SCRIPT, true)
      );
    case "search_media_generator_data":
      return searchMediaGeneratorData(app.getPath("userData"), args);
    case "llm_chat_atomic_write":
      return llmChatPersistence.write(args.request);
    case "llm_chat_delete_session":
      return llmChatPersistence.deleteSession(args.request);
    case "set_show_tray_icon":
      return desktopControls.setShowTrayIcon(bool(args.show));
    case "update_tray_setting":
      return desktopControls.updateTraySetting(bool(args.enabled));
    case "get_tray_setting":
      return desktopControls.minimizeToTray;
    case "exit_app":
      return exitApplication(0);
    case "navigate_main_window_to_settings":
      return desktopControls.navigateToSettings(str(args.sectionId));
    case "start_drag_session":
      return dragSessions.start(contents.id, args.config);
    case "end_drag_session":
      return dragSessions.end(contents.id, args.cancelled === true);
    case "begin_detach_session":
      return workspaceWindows.begin(contents.id, args.config);
    case "finalize_detach_session":
      return workspaceWindows.finalize(
        contents.id,
        str(args.sessionId),
        bool(args.shouldDetach)
      );
    case "update_detach_session_position":
      return workspaceWindows.updatePosition(
        contents.id,
        str(args.sessionId),
        Number(args.x),
        Number(args.y)
      );
    case "update_detach_session_status":
      return workspaceWindows.updateStatus(
        contents.id,
        str(args.sessionId),
        bool(args.canDetach)
      );
    case "create_canvas_window":
      return workspaceWindows.createCanvas(args);
    case "get_canvas_windows":
      return [...workspaceWindows.canvases.values()];
    case "close_canvas_window":
      return workspaceWindows.closeCanvas(args.canvasId, args.project === true);
    case "close_all_canvas_windows":
      return workspaceWindows.closeAllCanvases();
    case "execute_sidecar":
    case "sidecar_spawn_resident":
    case "sidecar_send_command":
    case "sidecar_kill_resident":
      return sidecars.run(contents.id, name, args);
    case "detect_libreoffice_path":
    case "detect_asset_manager_document_converters":
    case "check_asset_manager_document_converter":
      return assetManager.run(name, args);
    case "list_config_files":
    case "export_all_configs_to_zip":
    case "import_all_configs_from_zip":
      return configArchive.run(name, args);
    case "convert_legacy_document":
    case "get_asset_base_path":
    case "import_asset_from_path":
    case "import_asset_from_bytes":
    case "get_asset_by_id":
    case "get_asset_binary":
    case "get_asset_base64":
    case "read_text_file":
    case "list_all_assets":
    case "list_assets_paginated":
    case "get_asset_stats":
    case "find_asset_by_hash":
    case "add_asset_source":
    case "remove_asset_source":
    case "remove_asset_completely":
    case "remove_assets_completely":
    case "delete_asset":
    case "update_asset_derived_data":
    case "remove_asset_derived_data":
    case "update_audio_waveform":
    case "save_asset_thumbnail":
    case "rebuild_hash_index":
    case "rebuild_catalog_index":
    case "find_duplicate_files":
      return assetManager.run(name, args);
    case "download_app_update":
      return appUpdates.download(contents.id, args);
    case "start_llm_inspector":
    case "stop_llm_inspector":
    case "get_inspector_status":
    case "update_inspector_target":
      return llmInspector.run(contents.id, name, args);
    case "color_picker_scan_images":
    case "color_picker_cancel_scan":
    case "color_picker_analyze_images":
    case "color_picker_cancel_analyze":
    case "color_picker_check_disk_space":
    case "color_picker_check_symlink_permission":
    case "color_picker_organize_images":
      return colorPicker.run(contents.id, name, args);
    case "write_temp_files":
    case "cleanup_temp_files":
      return tempFileCommand(app.getPath("userData"), name, args);
    case "validate_regex_pattern":
    case "process_files_with_regex":
      return regexFileCommand(app.getAppPath(), name, args);
    case "get_system_wallpapers":
      return getSystemWallpapers(app.getAppPath());
    case "get_app_config_dir":
      return app.getPath("userData");
    case "resolve_path_for_security":
    case "inspect_file_operation":
    case "copy_path_force":
    case "move_path_force":
    case "path_exists":
    case "is_directory":
    case "get_file_metadata":
    case "list_directory":
    case "create_dir_force":
    case "read_text_file_force":
    case "write_text_file_force":
    case "write_file_force":
    case "list_directory_images":
    case "read_app_data_file_binary":
    case "read_file_binary":
    case "read_file_binary_raw":
    case "read_file_as_base64":
    case "append_file_force":
    case "copy_file_to_app_data":
    case "save_uploaded_file":
    case "delete_directory_in_app_data":
    case "delete_file_to_trash":
      return fileCommand(name, args, {
        root: app.getPath("userData"),
        trashItem: (value) => shell.trashItem(value),
      });
    case "get_saved_window_labels":
      return windowStates.labels();
    case "set_window_position": {
      const win = windows.get(str(args.label));
      if (!win || win.isDestroyed()) throw Error("窗口已关闭");
      let x = Number(args.x), y = Number(args.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) throw Error("窗口位置无效");
      if (args.center === true) {
        const [width, height] = win.getSize();
        x -= width / 2;
        y -= height / 2;
      }
      win.setPosition(Math.round(x), Math.round(y));
      return;
    }
    case "save_window_config":
      return saveWindow(str(args.label));
    case "clear_all_window_configs":
      return clearWindowConfigs();
    case "focus_window":
      return windowCall(str(args.label), "setFocus");
    case "close_detached_window":
      return windowCall(str(args.label), "close");
    case "get_all_detached_windows":
      return Array.from(detached.values());
    case "ensure_window_visible": {
      const w = windows.get(str(args.label));
      if (!w) throw new Error("窗口已关闭");
      const b = w.getBounds();
      const area = screen.getDisplayMatching(b).workArea;
      if (
        b.x + b.width < area.x ||
        b.y + b.height < area.y ||
        b.x > area.x + area.width ||
        b.y > area.y + area.height
      ) {
        w.center();
        return true;
      }
      return false;
    }
    case "create_tool_window": {
      const config = record(args.config);
      const label = str(config.label);
      await createWindow(label, config);
      workspaceWindows.registerTool(label);
      return;
    }
    case "set_window_shadow":
      win.setHasShadow(Boolean(args.hasShadow ?? args.enabled ?? args.shadow));
      return;
    case "apply_window_effect":
      return applyWindowEffect(win, str(args.effect), transparentWindows.has(win), process.platform);
    case "agent_control_status":
      return agentControl.status();
    case "agent_control_configure":
      if (typeof args.enabled !== "boolean") throw new Error("enabled 需要布尔值");
      return agentControl.configure(args.enabled);
    case "agent_control_ready":
      return agentControl.ready(documentLabel);
    case "agent_control_reply":
      return agentControl.reply(documentLabel, str(args.id), args.reply as import("../src/services/agent-control/protocol").ControlReply);
    case "dev_control_identity":
      return devControlIdentity(
        devControl,
        documentLabel,
        process.pid
      );
    case "frontend_probe_ready":
    case "frontend_probe_heartbeat":
      return;
    case "frontend_probe_error":
      console.warn("前端诊断", args.payload);
      return;
    case "append_app_log": {
      const task = logQueue
        .catch(() => {})
        .then(async () => {
          const date = str(args.date);
          if (!/^\d{4}-\d{2}-\d{2}$/.test(date))
            throw new Error("日志日期无效");
          const dir = path.join(app.getPath("userData"), "logs");
          await fs.mkdir(dir, { recursive: true });
          const file = path.join(dir, date + ".log");
          const content = new Uint8Array(args.content as number[]);
          const info = await fs.stat(file).catch(() => undefined);
          let rotatedFileName: string | undefined;
          if (
            info &&
            info.size + content.byteLength >
              Math.max(1024, Number(args.maxFileSize) || 10485760)
          ) {
            rotatedFileName = date + "-" + Date.now() + ".log";
            await fs.rename(file, path.join(dir, rotatedFileName));
          }
          const handle = await fs.open(file, "a");
          try {
            await handle.writeFile(content);
            if (args.syncData) await handle.sync();
          } finally {
            await handle.close();
          }
          return { path: file, rotatedFileName };
        });
      logQueue = task;
      return task;
    }
    default:
      return unknownOperation(name);
  }
}
async function operation(
  event: IpcMainInvokeEvent,
  name: string,
  args: Record<string, unknown>
): Promise<unknown> {
  const { window: win, label } = trusted(event, name, args);
  if (name.startsWith("visual-preview.") && event.sender !== windows.get("main")?.webContents)
    throw new Error("仅主窗口可以管理预览视口");
  switch (name) {
    case "llm.keys.call":
      return llmKeyState.run(args.command);
    case "llm.config.load":
      return llmConfiguration.load();
    case "llm.config.save":
      return llmConfiguration.save(args.profiles, args.expectedRevision);
    case "background.start":
      return backgroundRuntime.start();
    case "background.call":
      return backgroundRuntime.call(
        event.sender.id, args.method, args.payload, args.timeoutMs, args.protocolVersion ?? null
      );
    case "plugin.resourceUrl":
      return pluginResources.url(
        tokens.get(event.sender.id)!,
        args.pluginPath,
        args.resourcePath
      );
    case "visual-preview.open":
      if (quitting) throw new Error("应用正在退出");
      return visualPreviews.open(event.sender.id, str(args.id), args.width, args.height);
    case "visual-preview.capture":
      return visualPreviews.capture(event.sender.id, str(args.id));
    case "visual-preview.close":
      return visualPreviews.close(event.sender.id, str(args.id));
    case "canvas-preview.create":
      return canvasPreviews.create(event.sender.id, args.canvasId);
    case "canvas-preview.update":
      return canvasPreviews.update(event.sender.id, str(args.id), args.html);
    case "canvas-preview.release":
      return canvasPreviews.release(event.sender.id, str(args.id));
    case "http.start":
      if (record(args.options).llm !== undefined)
        throw new Error("模型请求入口已更新，请刷新窗口后重试");
      return httpRequests.start(
        event.sender.id,
        str(args.id),
        record(args.options) as unknown as HttpRequestOptions
      );
    case "http.read":
      return httpRequests.read(event.sender.id, str(args.id));
    case "http.cancel":
      return httpRequests.cancel(event.sender.id, str(args.id));
    case "deep-link.current":
      return event.sender === windows.get("main")?.webContents ? deepLinks.take() : null;
    case "command": {
      const owner = event.sender.id,
        epoch = channelEpochs.get(owner) ?? 0;
      const requestId = args.__aiohubChannelRequest;
      const channels =
        typeof requestId === "string" && /^[0-9a-f-]{36}$/i.test(requestId)
          ? commandChannelTokens(args)
          : new Set<string>();
      try {
        return await command(
          str(args.command),
          args.args === undefined ? {} : record(args.args),
          win, event.sender, label
        );
      } finally {
        if (
          !event.sender.isDestroyed() &&
          (channelEpochs.get(owner) ?? 0) === epoch
        )
          for (const token of channels)
            event.sender.send(IPC_CHANNEL, { token, closed: requestId });
      }
    }
    case "fs":
      return fileOperation(
        str(args.method),
        args.args as unknown[],
        basePaths()
      );
    case "path":
      return pathOperation(str(args.method), args.args as unknown[]);
    case "webview.create":
      return managedWebviews.create(event.sender.id, str(args.windowLabel), str(args.label), record(args.options));
    case "webview.all":
      return managedWebviews.all();
    case "webview.call":
      return managedWebviews.call(str(args.label), str(args.method), args.value);
    case "window.labels":
      return Array.from(windows.keys());
    case "window.create":
      return createWindow(
        str(args.label),
        args.options === undefined ? {} : record(args.options)
      );
    case "window.call":
      return windowCall(
        str(args.label),
        str(args.method),
        args.value,
        event.sender.id
      );
    case "window.monitor":
      return toWindowMonitor(screen.getDisplayMatching(win.getBounds()));
    case "events.listen": {
      const eventName = str(args.event);
      const id = Number(args.id);
      if (!Number.isSafeInteger(id) || id < 1 || eventName.length > 256)
        throw new Error("事件订阅无效");
      let subs = subscriptions.get(event.sender.id);
      if (!subs) subscriptions.set(event.sender.id, (subs = new Map()));
      subs.set(id, { event: eventName, target: args.target as EventTarget });
      if (eventName === "platform://open-url") deliverDeepLinks();
      if (eventName === "navigate-to-settings")
        desktopControls.deliverSettings();
      if (eventName === "finalize-component-view") {
        const label = [...detached.keys()].find(
          (label) => windows.get(label) === win
        );
        if (label) publish(eventName, undefined, label);
      }
      return;
    }
    case "events.unlisten":
      subscriptions.get(event.sender.id)?.delete(Number(args.id));
      return;
    case "events.emit":
      if (args.event === LLM_KEY_STATE_EVENT) throw new Error("密钥状态由应用持有，请通过状态操作更新");
      publish(str(args.event), args.payload, args.target as EventTarget);
      return;
    case "fs.watch.start":
      return fileWatches.start(
        event.sender.id,
        args.id,
        args.paths,
        args.options,
        basePaths()
      );
    case "fs.watch.stop":
      return fileWatches.stop(event.sender.id, str(args.id));
    case "clipboard.readImage":
      return imageClipboard.read();
    case "clipboard.writeImage":
      return imageClipboard.write(args.image);
    case "clipboard.readText":
      return clipboard.readText();
    case "clipboard.hasQqRichContent":
      return (
        process.platform === "win32" &&
        (await clipboard.read()).some((item) =>
          item.types.includes(
            'electron application/osclipboard;format="QQ_Unicode_RichEdit_Format"'
          )
        )
      );
    case "clipboard.writeText":
      return clipboard.writeText(str(args.text));
    case "clipboard.clear":
      clipboard.clear();
      return;
    case "dialog.open": {
      const opts = (args.options ?? {}) as {
        multiple?: boolean;
        directory?: boolean;
        title?: string;
        defaultPath?: string;
        filters?: OpenDialogOptions["filters"];
      };
      const result = await dialog.showOpenDialog(win, {
        title: opts.title,
        defaultPath: opts.defaultPath,
        filters: opts.filters,
        properties: [
          opts.directory ? "openDirectory" : "openFile",
          ...(opts.multiple ? ["multiSelections" as const] : []),
        ],
      });
      return result.canceled
        ? null
        : opts.multiple
          ? result.filePaths
          : (result.filePaths[0] ?? null);
    }
    case "dialog.save": {
      const opts = (args.options ?? {}) as SaveDialogOptions;
      const result = await dialog.showSaveDialog(win, {
        title: opts.title,
        defaultPath: opts.defaultPath,
        filters: opts.filters,
      });
      return result.canceled ? null : (result.filePath ?? null);
    }
    case "opener.url":
    case "opener.path":
    case "opener.reveal":
      return desktopOpen(name, args, shell);
    case "shell.execute":
    case "shell.spawn":
      return shellProcesses.start(event.sender.id, args as unknown as Parameters<ShellProcesses["start"]>[1], name === "shell.execute");
    case "shell.write":
      return shellProcesses.write(event.sender.id, Number(args.pid), args.data);
    case "shell.kill":
      return shellProcesses.kill(event.sender.id, Number(args.pid));
    case "updater.target":
      return { platform: process.platform, arch: process.arch, kind: process.env.PORTABLE_EXECUTABLE_FILE ? "portable" : process.platform === "linux" ? (process.env.APPIMAGE ? "appimage" : "deb") : process.platform === "darwin" ? "dmg" : "nsis" };
    case "updater.check":
      return appUpdates.check(event.sender.id, args);
    case "updater.install":
      return appUpdates.install(event.sender.id, args.id);
    case "updater.close":
      return appUpdates.close(event.sender.id, args.id);
    case "process.relaunch":
      return exitApplication(0, true);
    case "process.exit":
      return exitApplication(Number(args.code) || 0);
    default:
      return unknownOperation(name);
  }
}
ipcMain.handle(
  IPC_REQUEST,
  async (event, name: unknown, args: unknown): Promise<HostReply> => {
    try {
      if (quitting) throw new Error("应用正在退出");
      return {
        ok: true,
        value: await operation(
          event,
          str(name),
          args === undefined ? {} : record(args)
        ),
      };
    } catch (error) {
      return {
        ok: false,
        error: {
          code:
            typeof (error as { code?: unknown })?.code === "string"
              ? (error as { code: string }).code
              : "HOST_ERROR",
          message: error instanceof Error ? error.message : String(error),
          capability: (error as { capability?: string })?.capability,
          retryable:
            typeof (error as { retryable?: unknown })?.retryable === "boolean"
              ? (error as { retryable: boolean }).retryable
              : undefined,
        },
      };
    }
  }
);
ipcMain.on(IPC_WEBVIEW_PARENT, event => {
  try {
    event.returnValue = trusted(event).windowLabel;
  } catch { event.returnValue = null; }
});
ipcMain.on(IPC_FILE_DROP_FALLBACK, (event, paths: unknown) => {
  try {
    trusted(event);
    const label = documents().find(document => document.contents === event.sender)?.label;
    if (!label) return;
    const drop = parseNativeDragDrop({
      type: "drop",
      position: { x: 0, y: 0 },
      paths,
    });
    if (drop.type === "drop") publish("tauri-file-drop", drop.paths, label);
  } catch (error) {
    console.warn("文件拖放兜底事件被拒绝", String(error));
  }
});
ipcMain.on(IPC_DRAG_DROP, (event, value: unknown) => {
  try {
    trusted(event);
    const label = documents().find(document => document.contents === event.sender)?.label;
    if (!label) return;
    const drop = parseNativeDragDrop(value);
    const payload = drop.type === "leave" ? undefined : drop;
    publish("tauri://drag-" + drop.type, payload, label);
    if (drop.type === "drop") {
      publish(
        "custom-file-drop",
        { paths: drop.paths, position: drop.position },
        label
      );
    } else publish("custom-drag-" + drop.type, payload, label);
  } catch (error) {
    console.warn("文件拖放事件被拒绝", String(error));
  }
});
ipcMain.on(IPC_ASSET, (event, value: unknown) => {
  try {
    trusted(event, "asset");
    const file = filePath(value, undefined, basePaths());
    const grants = assets.get(tokens.get(event.sender.id)!);
    const resolved = fs.realpath(file);
    void resolved.catch(() => {});
    grants?.set(file, resolved);
  } catch {
    /* Invalid grants never gain access to the protocol. */
  }
});
void app
  .whenReady()
  .then(async () => {
    await fs.mkdir(app.getPath("userData"), { recursive: true });
    try {
      dataDirectoryLock = acquireDataDirectoryLock(app.getPath("userData"), hostRoot);
    } catch (error) {
      dialog.showErrorBox("无法打开数据目录", error instanceof Error ? error.message : String(error));
      throw error;
    }
    const fontPermission = (
      contents: Electron.WebContents | null,
      permission: string,
      details: { isMainFrame: boolean; requestingUrl?: string }
    ) =>
      allowLocalFonts(
        permission,
        !!contents &&
          (documents().some(document => document.contents === contents) ||
            !!visualPreviews.documentFor(contents, contents.getURL(), "local-fonts")),
        details.isMainFrame,
        details.requestingUrl,
        contents?.getURL() ?? "",
        devOrigin
      );
    // An asset URL encodes the whole path in one segment. Suggest only its basename.
    session.defaultSession.on("will-download", (_event, item, contents) => {
      const file = contents && windowAssetPath(contents.id, item.getURL());
      if (file) item.setSaveDialogOptions({ defaultPath: path.basename(file) });
    });
    session.defaultSession.setPermissionRequestHandler(
      (contents, permission, callback, details) =>
        callback(fontPermission(contents, permission, details))
    );
    session.defaultSession.setPermissionCheckHandler(
      (contents, permission, _origin, details) =>
        fontPermission(contents, permission, details)
    );
    const scriptHashes = new Set<string>();
    if (!devOrigin) {
      for (const name of [
        "index.html",
        "danmaku-overlay.html",
        "visual-preview.html",
      ]) {
        const html = await fs.readFile(path.join(rendererRoot, name), "utf8");
        for (const match of html.matchAll(
          /<script\b([^>]*)>([\s\S]*?)<\/script>/gi
        )) {
          if (!/\bsrc\s*=/.test(match[1]))
            scriptHashes.add(
              "'sha256-" +
                createHash("sha256")
                  .update(match[2].replace(/\r\n?/g, "\n"))
                  .digest("base64") +
                "'"
            );
        }
      }
    }
    const rendererCsp =
      "default-src 'self'; script-src 'self' 'unsafe-eval' blob: " +
      Array.from(scriptHashes).join(" ") +
      "; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: asset: https: http:; font-src 'self' data: asset:; media-src 'self' blob: data: asset: https: http:; connect-src 'self' asset: https: http: wss: ws:; worker-src 'self' blob:; frame-src 'self' blob: data: aiohub://canvas-preview http://*.localhost:*; object-src 'none'; base-uri 'self'";
    protocol.handle("aiohub", async (request) => {
      try {
        const url = new URL(request.url);
        if (url.host === "canvas-preview")
          return canvasPreviews.response(request);
        if (url.host !== "app" || !["GET", "HEAD"].includes(request.method))
          return new Response("Forbidden", { status: 403 });
        if (url.pathname.startsWith("/__plugins/")) {
          const resource = await net.fetch(
            pathToFileURL(await pluginResources.resolve(url)).href,
            { method: request.method }
          );
          const headers = new Headers(resource.headers);
          headers.set(
            "Access-Control-Allow-Origin",
            devOrigin ?? "aiohub://app"
          );
          headers.set("Cache-Control", "no-store");
          return new Response(resource.body, {
            status: resource.status,
            headers,
          });
        }
        const language = /^\/tesseract-lang\/([\w-]+\.traineddata\.gz)$/.exec(
          url.pathname
        )?.[1];
        const core =
          /^\/__ocr\/(tesseract-core(?:-simd)?(?:-lstm)?\.wasm)(\.js)?$/.exec(
            url.pathname
          );
        const ocrRoot = path.join(runtimeRoot, "ocr-runtime");
        let ocrFile: string | undefined;
        if (language) ocrFile = path.join(ocrRoot, "languages", language);
        else if (url.pathname === "/__ocr/worker.min.js")
          ocrFile = path.join(ocrRoot, "worker.min.js");
        else if (core) {
          // Serve the existing JS shim and its separate WASM in place of .wasm.js.
          const filename = core[2] ? core[1]!.replace(/\.wasm$/, ".js") : core[1]!;
          ocrFile = path.join(ocrRoot, "node_modules", "tesseract.js-core", filename);
        }
        if (ocrFile)
          return await net.fetch(pathToFileURL(ocrFile).href, {
            method: request.method,
          });
        let file = !path.posix.extname(url.pathname)
          ? path.join(rendererRoot, "index.html")
          : rendererFile(rendererRoot, url.pathname);
        // Serve bundled modules without a second Chromium file request per chunk.
        // Document navigations keep the SPA fallback below.
        const chunk = /^\/assets\/[^/]+\.(js|css)$/.exec(url.pathname);
        if (
          chunk &&
          request.method === "GET" &&
          request.headers.get("sec-fetch-dest") !== "document"
        ) {
          const bytes = await fs.readFile(file);
          return new Response(bytes, {
            headers: {
              "Content-Type": chunk[1] === "js" ? "text/javascript" : "text/css",
              "Content-Length": String(bytes.byteLength),
              "Content-Security-Policy": rendererCsp,
            },
          });
        }
        try {
          if (!(await fs.stat(file)).isFile()) throw new Error("not file");
        } catch {
          if (url.pathname !== "/visual-preview.html" && request.headers.get("sec-fetch-dest") === "document")
            file = path.join(rendererRoot, "index.html");
          else return new Response("Not found", { status: 404 });
        }
        const response = await net.fetch(pathToFileURL(file).href, {
          method: request.method,
        });
        const headers = new Headers(response.headers);
        headers.set("Content-Security-Policy", rendererCsp);
        return new Response(response.body, {
          status: response.status,
          headers,
        });
      } catch {
        return new Response("Not found", { status: 404 });
      }
    });
    protocol.handle("asset", async (request) => {
      try {
        const url = new URL(request.url);
        if (url.host !== "local" || !["GET", "HEAD"].includes(request.method))
          return new Response("Forbidden", { status: 403 });
        const file = filePath(
          decodeURIComponent(url.pathname.slice(1)),
          undefined,
          basePaths()
        );
        const resolved = assets
          .get(url.searchParams.get("token") ?? "")
          ?.get(file);
        if (!resolved) return new Response("Forbidden", { status: 403 });
        const canonical = await resolved;
        if ((await fs.realpath(file)) !== canonical)
          return new Response("Forbidden", { status: 403 });
        return net.fetch(pathToFileURL(canonical).href, {
          method: request.method,
          headers: request.headers,
        });
      } catch {
        return new Response("Not found", { status: 404 });
      }
    });
    const desktopSettings = await readDesktopSettings(app.getPath("userData"));
    desktopControls.minimizeToTray = desktopSettings.minimizeToTray;
    try { await agentControl.initialize(); } catch { console.warn("本机调试接管启动失败，可在日志设置中重新开启。"); }
    await createWindow("main");
    await desktopControls.setShowTrayIcon(desktopSettings.showTrayIcon);
  })
  .catch((error) => {
    console.error("Electron 启动失败", error);
    app.exit(1);
  });
app.on("before-quit", (event) => {
  if (hostDrained) return;
  event.preventDefault();
  void exitApplication(0);
});
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
app.on("activate", () => {
  void showMainWindow().catch((error) =>
    reportTrayError("显示主窗口失败", error)
  );
});

function deliverDeepLinks() {
  const main = windows.get("main");
  if (!main || main.isDestroyed() || main.webContents.isDestroyed()) return;
  const listeners = [...(subscriptions.get(main.webContents.id) ?? [])].filter(
    ([, sub]) =>
      sub.event === "platform://open-url" &&
      (!targetLabel(sub.target) || targetLabel(sub.target) === "main")
  );
  if (!listeners.length) return;
  const values = deepLinks.take();
  if (!values) return;
  for (const [id] of listeners) {
    main.webContents.send(IPC_EVENT, {
      event: "platform://open-url",
      id,
      payload: values,
      windowLabel: "main",
    });
  }
}
function acceptDeepLinks(values: unknown) {
  deepLinks.add(values);
  deliverDeepLinks();
  void showMainWindow().catch((error) =>
    reportTrayError("显示主窗口失败", error)
  );
}
app.on("second-instance", (_event, argv, _directory, additionalData) => {
  const data = additionalData as { urls?: unknown } | undefined;
  acceptDeepLinks(Array.isArray(data?.urls) ? data.urls : argv);
});
app.on("open-url", (event, value) => {
  const links = readDeepLinks([value]);
  if (!links.length) return;
  event.preventDefault();
  deepLinks.add(links);
  // open-url can arrive before ready on macOS; the startup main window consumes the queue.
  if (app.isReady()) acceptDeepLinks([]);
});
