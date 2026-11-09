import fs from "node:fs";
import path from "node:path";
import { createServer } from "node:net";
import { randomUUID } from "node:crypto";
import type { loadDevSettings } from "../dev-settings";
import {
  CONTROL_ROOT,
  acquireInstanceLock,
  findInstance,
  processAlive,
  processStartedAtMs,
  linuxProcessStartTicks,
  publishInstance,
  removeInstance,
  type DevInstance,
} from "./discovery";
import { connectSession, type ControlSession } from "./session";
import { verifyLocalListener } from "./listener";
import { ControlError } from "./errors";

export async function prepareDevControl(
  settings: Pick<
    ReturnType<typeof loadDevSettings>,
    "idSuffix" | "port" | "dataDir"
  >,
  staticFrontend: boolean,
  bundledDebug = false,
  host: "tauri" | "electron" = "tauri"
) {
  if (
    !(
      host === "electron" ? ["win32", "linux", "darwin"] : ["win32", "linux"]
    ).includes(process.platform)
  )
    throw new ControlError(
      "UNSUPPORTED_PLATFORM",
      "当前系统尚未支持此宿主的开发控制。"
    );
  if (await findInstance(settings.idSuffix))
    throw new ControlError(
      "INSTANCE_RUNNING",
      `开发实例 ${settings.idSuffix} 已运行。`,
      "使用 --agent-instance 指定另一个名称。"
    );
  const releaseInstance = await acquireInstanceLock(settings.idSuffix);
  process.once("exit", releaseInstance);
  const port = await new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string")
        return reject(new Error("无法分配控制端口。"));
      server.close((error) => (error ? reject(error) : resolve(address.port)));
    });
  });
  const startupId = randomUUID();
  settings.dataDir = path.join(
    CONTROL_ROOT,
    "data",
    settings.idSuffix,
    startupId
  );
  fs.mkdirSync(settings.dataDir, { recursive: true });
  const browserArgs = `--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --autoplay-policy=no-user-gesture-required --remote-debugging-address=127.0.0.1 --remote-debugging-port=${port}`;
  // Explicit options isolate application WebViews without overriding managed pages' own profiles.
  delete process.env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS;
  if (host === "tauri" && process.platform === "win32")
    delete process.env.WEBVIEW2_USER_DATA_FOLDER;
  Object.assign(process.env, {
    AIO_DEV_CONTROL: "1",
    AIO_DEV_CONTROL_INSTANCE: settings.idSuffix,
    AIO_DEV_CONTROL_STARTUP: startupId,
    ...(host === "electron"
      ? { AIO_DEV_CONTROL_PORT: String(port) }
      : process.platform === "win32"
        ? {
            AIO_WEBVIEW2_ADDITIONAL_BROWSER_ARGS: browserArgs,
            AIO_WEBVIEW2_DATA_DIRECTORY: path.join(
              settings.dataDir,
              "webview2-profile"
            ),
          }
        : { TAURI_WEBDRIVER_PORT: String(port) }),
  });
  const instance: DevInstance = {
    protocolVersion: 1,
    host,
    instanceId: settings.idSuffix,
    startupId,
    launcherPid: process.pid,
    launcherStartTicks: linuxProcessStartTicks(process.pid),
    launcherStartedAtMs: await processStartedAtMs(process.pid),
    startedAt: new Date().toISOString(),
    endpoint: `http://127.0.0.1:${port}`,
    transport:
      host === "tauri" && process.platform === "linux"
        ? "embedded-webdriver"
        : "cdp",
    frontendUrl: bundledDebug
      ? host === "electron"
        ? "aiohub://app"
        : "tauri://localhost"
      : `http://${host === "electron" || staticFrontend ? "127.0.0.1" : "localhost"}:${settings.port}`,
    frontendMode: bundledDebug
      ? host === "electron"
        ? "bundled-electron"
        : "bundled-debug"
      : staticFrontend
        ? "static"
        : "hmr",
    dataDir: settings.dataDir,
    status: "starting",
  };
  publishInstance(instance);
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    process.removeListener("exit", dispose);
    process.removeListener("exit", releaseInstance);
    removeInstance(instance);
    releaseInstance();
  };
  process.once("exit", dispose);
  return {
    instance,
    dispose,
    async waitUntilReady(onReady: () => void = () => {}) {
      // Cargo's first build can take several minutes. The descriptor remains visible as starting.
      let deadline = Date.now() + 15 * 60_000;
      while (!disposed && Date.now() < deadline) {
        let connection: ControlSession | undefined;
        try {
          const response = await fetch(
            instance.endpoint +
              (instance.transport === "embedded-webdriver"
                ? "/status"
                : "/json/version"),
            { signal: AbortSignal.timeout(1000), redirect: "error" }
          );
          if (!response.ok) throw new Error("调试端点尚未就绪。");
          await verifyLocalListener(port);
          connection = await connectSession(instance, 3000);
          const windows = await connection.windows();
          const main = windows.find((window) => window.windowLabel === "main");
          if (main) {
            instance.appPid = main.pid;
            instance.status = "ready";
            if (!disposed) {
              publishInstance(instance);
              onReady();
            }
            await connection.close();
            connection = undefined;
            // Tauri dev can replace the application process after a Rust rebuild.
            while (!disposed && processAlive(instance.appPid)) {
              await new Promise((resolve) => setTimeout(resolve, 1000));
            }
            if (disposed) return;
            instance.appPid = undefined;
            instance.status = "starting";
            publishInstance(instance);
            deadline = Date.now() + 15 * 60_000;
            continue;
          }
        } catch (error) {
          if (
            error instanceof ControlError &&
            ["UNSAFE_LISTENER", "IDENTITY_MISMATCH"].includes(error.code)
          )
            throw error;
          // Loading, rebuilding, and refreshing are normal while development is starting.
        } finally {
          await connection?.close().catch(() => {});
        }
        if (!disposed)
          await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      if (disposed) return;
      throw new ControlError("STARTUP_TIMEOUT", "开发控制等待应用就绪超时。");
    },
    fail(error: unknown) {
      if (disposed) return;
      instance.status = "failed";
      instance.error = error instanceof Error ? error.message : String(error);
      publishInstance(instance);
    },
  };
}
