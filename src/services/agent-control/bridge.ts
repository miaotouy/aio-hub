import { nextTick } from "vue";
import { invoke } from "@/platform/native/core";
import { listen } from "@/platform/native/events";
import { getCurrentWindow } from "@/platform/native/window";
import router from "@/router";
import { useAppInitStore } from "@/stores/appInitStore";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { messageControl } from "./message-shot";
import { clearShot, shotPage } from "./shot-transfer";
import { windowShot } from "./window-shot";
import { ControlDom } from "./dom";
import { LayoutRecorder } from "./recorder";
import { redactOutput } from "./redact";
import {
  CONTROL_EVENT,
  controlFailure,
  type ControlStatus,
  type ControlDelivery,
  type ControlReply,
} from "./protocol";

const errorHandler = createModuleErrorHandler("AgentControl");
const dom = new ControlDom();
const recorder = new LayoutRecorder();
let dispose: (() => void) | undefined;
let enabled = false;
let busy = false;
let active: AbortController | undefined;
export const captureControlEvidence = () => recorder.mark();

async function execute(
  { id, command: c, expiresAt }: ControlDelivery,
  signal: AbortSignal
): Promise<unknown> {
  if (Date.now() >= expiresAt)
    throw Object.assign(new Error("指令已超时，请重新操作。"), {
      code: "COMMAND_TIMEOUT",
    });
  if (c.op === "focus") {
    const target = getCurrentWindow();
    await invoke("focus_window", { label: target.label });
    if (!(await target.isFocused()))
      throw Object.assign(new Error("窗口未取得焦点。"), {
        code: "WINDOW_NOT_FOCUSED",
      });
    return { focused: true };
  }
  const appInit = useAppInitStore();
  if (c.op === "state")
    return {
      version: await (await import("@/platform/native/app")).getVersion(),
      ready: appInit.isReady,
      route: router.currentRoute.value.path,
      viewport: { width: innerWidth, height: innerHeight },
      recording: recorder.read().running,
    };
  if (["wake-target", "wake-profile", "wake", "wake-status"].includes(c.op)) {
    if (!appInit.isReady)
      throw Object.assign(Error(), { code: "APP_NOT_READY" });
    const { wakeControl } = await import("./wake");
    return wakeControl(c, signal, expiresAt);
  }
  if (c.op === "screenshot") return windowShot(id, c, signal, expiresAt);
  if (c.op === "shot-page") return shotPage(c.ref, c.offset);
  if (["messages", "message-shot"].includes(c.op))
    return messageControl(c, signal, expiresAt);
  if (c.op === "diagnostics") return recorder.read();
  if (c.op === "mark") return recorder.mark();
  if (c.op === "observe")
    return {
      route: router.currentRoute.value.path,
      ready: appInit.isReady,
      ...(await dom.observeWindow(c, expiresAt, signal)),
    };
  if (c.op === "navigate") {
    if (!appInit.isReady)
      throw Object.assign(new Error("应用仍在初始化。"), {
        code: "APP_NOT_READY",
      });
    const path = c.path || "";
    if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\"))
      throw Object.assign(new Error("请使用应用内部路径。"), {
        code: "INVALID_ROUTE",
      });
    const match = router.resolve(path);
    if (
      !match.matched.length ||
      match.matched.some((r) => r.name === "NotFound")
    )
      throw Object.assign(new Error("应用路径不存在。"), {
        code: "UNKNOWN_ROUTE",
      });
    await router.push(path);
    await nextTick();
    return { route: router.currentRoute.value.path };
  }
  if (c.op === "actions" || c.op === "action") {
    if (!appInit.isReady)
      throw Object.assign(new Error("应用仍在初始化。"), {
        code: "APP_NOT_READY",
      });
    const { backendToolsClient } =
      await import("@/services/backend-tools-client");
    if (c.op === "actions") {
      const catalog = await backendToolsClient.list();
      return catalog
        .filter((tool) => tool.enabled)
        .flatMap((tool) =>
          tool.methods
            .filter((method) => method.agentCallable === true)
            .map((method) => ({
              tool: tool.id,
              method: method.name,
              description: method.description,
              parameters: method.parameters.map((parameter) => ({
                name: parameter.name,
                type: parameter.type,
                description: parameter.description,
                required: parameter.required,
              })),
            }))
        );
    }
    signal.throwIfAborted();
    if (Date.now() >= expiresAt)
      throw Object.assign(new Error("指令已超时，请重新操作。"), {
        code: "COMMAND_TIMEOUT",
      });
    // The explicit local action authorizes routine invocation. Domain permission
    // prompts remain attached to the durable task; controller expiry only detaches.
    const receipt = await backendToolsClient.submitUser({
      operationId: "control:" + id,
      toolId: c.tool || "",
      method: c.method || "",
      args: (c.args || {}) as import("@/shared/runtime/tools").ToolArguments,
    });
    // Tool outputs may contain arbitrary user data. Return only the receipt.
    return { taskId: receipt.id, status: receipt.status };
  }
  return dom.operate(c, expiresAt, signal);
}
export async function startAgentControlBridge(): Promise<void> {
  dispose?.();
  const unlisten = await listen<ControlDelivery>(
    CONTROL_EVENT,
    ({ payload }) => {
      void (async () => {
        let reply: ControlReply;
        if (!enabled)
          reply = controlFailure(
            "CONTROL_DISABLED",
            "请在设置中开启本机调试接管。"
          );
        else if (busy)
          reply = controlFailure(
            "CONTROL_BUSY",
            "上一条指令仍在执行，请稍后再试。"
          );
        else {
          busy = true;
          active = new AbortController();
          try {
            reply = {
              ok: true,
              result: redactOutput(await execute(payload, active.signal)),
            };
          } catch (error) {
            // Error messages from tools may contain arbitrary response bodies / credentials.
            const code =
              typeof (error as { code?: unknown })?.code === "string"
                ? (error as { code: string }).code
                : "COMMAND_FAILED";
            const message = cSafeMessage(code);
            reply = controlFailure(
              message ? code : "COMMAND_FAILED",
              message || "指令执行失败，请检查参数与当前界面。"
            );
          } finally {
            busy = false;
            active = undefined;
          }
        }
        await invoke("agent_control_reply", { id: payload.id, reply });
      })().catch((error) => errorHandler.warn(error, "调试指令回复失败"));
    }
  );
  const unstatus = await listen<ControlStatus>(
    "agent-control:status",
    ({ payload }) => applyStatus(payload)
  );
  const onKey = (event: KeyboardEvent) => {
    if (
      !enabled ||
      !event.ctrlKey ||
      !event.altKey ||
      !event.shiftKey ||
      event.code !== "KeyD"
    )
      return;
    event.preventDefault();
    const evidence = recorder.mark();
    void (async () => {
      const [
        { getAppConfigDir },
        { join },
        { mkdir, writeTextFile },
        { customMessage },
      ] = await Promise.all([
        import("@/utils/appPath"),
        import("@/platform/native/path"),
        import("@/platform/native/fs"),
        import("@/utils/customMessage"),
      ]);
      const directory = await join(await getAppConfigDir(), "diagnostics");
      await mkdir(directory, { recursive: true });
      await writeTextFile(
        await join(directory, `layout-${Date.now()}.json`),
        JSON.stringify(evidence, null, 2)
      );
      customMessage.success(
        "现场记录已保存，可在应用数据目录的 diagnostics 中查看"
      );
    })().catch((error) =>
      errorHandler.error(error, "现场记录保存失败，请在日志与诊断页面重试")
    );
  };
  window.addEventListener("keydown", onKey, true);
  dispose = () => {
    window.removeEventListener("keydown", onKey, true);
    active?.abort();
    unlisten();
    unstatus();
    recorder.stop(false);
  };
  try {
    applyStatus(await invoke<ControlStatus>("agent_control_ready"));
  } catch (error) {
    dispose();
    dispose = undefined;
    throw error;
  }
}
function cSafeMessage(code: string) {
  const messages: Record<string, string> = {
    WINDOW_NOT_FOCUSED:
      "窗口未取得焦点，请检查是否有原生对话框，或手动激活目标窗口。",
    INVALID_SELECTOR: "CSS 选择器格式无效，请检查后重试。",
    TARGET_PROTECTED: "该区域已排除界面控制。",
    TARGET_READONLY: "输入框为只读。",
    DRAFT_BUSY: "聊天框已有草稿或正在输入，请另开空白会话。",
    UNKNOWN_OPTION: "选项无效或已禁用。",
    UNSUPPORTED_KEY: "支持 Enter、Escape、方向键、Home、End 和空格。",
    UNKNOWN_COMMAND: "未知操作，请使用 --help 查看支持的命令。",
    INVALID_ROUTE: "需要应用内部路径，例如 /settings。",
    UNKNOWN_ROUTE: "应用路径不存在，请核对路径。",
    ACTION_UNAVAILABLE:
      "方法未开放给 Agent 调用，请通过 actions 查看可用方法。",
    TOOL_NOT_FOUND: "工具当前不可用，请通过 actions 查看已接入的方法。",
    TOOL_DISABLED: "工具已停用，请在工具设置中启用后重试。",
    METHOD_NOT_ALLOWED: "方法未开放，请通过 actions 查看可用方法。",
    INVALID_ARGUMENTS: "参数格式无效，请通过 actions 查看方法参数。",
    MISSING_ARGUMENT: "缺少必填参数，请通过 actions 查看方法参数。",
    OPERATION_CONFLICT: "操作标识已被使用，请先查看后台任务状态。",
    RUNTIME_STOPPED: "后台正在退出，请稍后重试。",
    CONTROL_DISABLED: "本机调试接管已关闭。",
    STALE_SNAPSHOT: "界面引用已过期，请重新 observe。",
    TARGET_CHANGED: "目标已变化，请重新 observe。",
    TARGET_AMBIGUOUS: "目标需要唯一匹配，请细化 css。",
    TARGET_NOT_FOUND: "未找到目标，请重新 observe 或核对 css 与 scope。",
    INVALID_OBSERVATION: "limit 需要为 1–500 的整数，offset 需要为非负整数。",
    INVALID_WAIT: "timeout 需要为 1–14000 毫秒的整数。",
    TARGET_HIDDEN: "目标当前不可见。",
    TARGET_DISABLED: "目标处于禁用状态。",
    TARGET_OBSCURED: "目标被弹层遮挡，请重新 observe。",
    TARGET_REQUIRED: "需要 ref 与 snapshotId，或唯一 css。",
    COMMAND_TIMEOUT: "指令超时；请先观察当前状态，避免重复执行。",
    APP_NOT_READY: "应用仍在初始化。",
    CHAT_GENERATION_NOT_FOUND: "未找到这次生成。",
    INVALID_RELAY: "请核对接力目标、事件、relay- 档案和正文。",
    RELAY_PROFILE_UNAVAILABLE: "接力档案不可用，请检查名称、启用状态和 ID。",
    RELAY_TARGET_CHANGED: "接力需要空闲主会话的末条消息，请重新核对。",
    SESSION_REVISION_CONFLICT: "会话版本已变化，请核对目标分支。",
    SESSION_OPERATION_CONFLICT: "接力事件已用于另一条请求，请核对原回执。",
    SESSION_NOT_FOUND: "目标会话不存在。",
    INVALID_CHAT_GENERATION_TARGET: "接力目标已变化，请核对末条消息。",
    CHAT_REQUIRED: "请打开一个空闲的线性聊天视图，并保持在同一会话。",
    BAD_SELECTION: "请用 messages 核对当前分支的起止消息 ID，最多连续 20 条。",
    SHOT_EXPIRED: "截图已失效，请重新生成。",
    SHOT_SIZE: "截图过大，请缩小选区或减小截图倍率。",
    SCREENSHOT_FAILED: "无法取得完整窗口画面，请确认窗口可见后重试。",
    SCREENSHOT_CHANGED: "截图期间界面或缩放已变化，请等待界面稳定后重试。",
    SCREENSHOT_UNAVAILABLE: "当前宿主不支持窗口截图。",
    BAD_SIZE: "宽度应为 480–1280 整数，倍率为 1、2 或 3。",
    SHOT_PRIVATE: "选区包含敏感控件或疑似密钥，无法截图。",
    UNSUPPORTED_TARGET:
      "该控件请使用 click 或 fill；Element Plus 下拉框先 click 打开，再 observe 点击选项。",
  };
  return typeof messages[code] === "string" ? messages[code] : undefined;
}
function applyStatus(status: ControlStatus) {
  enabled = status.enabled;
  if (enabled) recorder.start();
  else {
    active?.abort();
    clearShot();
    dom.reset();
    recorder.stop();
  }
}
if (import.meta.hot) import.meta.hot.dispose(() => dispose?.());
