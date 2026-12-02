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

/**
 * 全局错误处理工具
 * 提供统一的错误捕获、处理和用户提示
 */

import { ElNotification } from "element-plus";
import { h } from "vue";
import { createModuleLogger } from "./logger";
import { customMessage } from "./customMessage";

const logger = createModuleLogger("ErrorHandler");

/**
 * 错误级别
 */
export enum ErrorLevel {
  /** 信息 - 不中断用户操作 */
  INFO = "info",
  /** 警告 - 可能影响用户体验 */
  WARNING = "warning",
  /** 错误 - 影响功能但不崩溃 */
  ERROR = "error",
  /** 严重 - 可能导致应用崩溃 */
  CRITICAL = "critical",
}

/**
 * 错误处理选项
 */
export interface ErrorHandlerOptions {
  /** 错误级别 */
  level?: ErrorLevel;
  /** 是否显示用户提示 */
  showToUser?: boolean;
  /** 自定义用户消息 */
  userMessage?: string;
  /** 仅格式化提示详情；复制、日志和错误队列保留完整原始消息。 */
  formatDisplayMessage?: (message: string) => string;
  /** 错误上下文数据 */
  context?: Record<string, any>;
  /** 模块名称 */
  module?: string;
}

/**
 * 标准化错误对象
 */
export interface StandardError {
  message: string;
  code?: string;
  stack?: string;
  level: ErrorLevel;
  module: string;
  context?: Record<string, any>;
  timestamp: string;
  originalError?: any;
}

/**
 * 全局错误处理器类
 */
class GlobalErrorHandler {
  private errorQueue: StandardError[] = [];
  private maxQueueSize = 100;
  /** 用户提示消息的最大长度 */
  private maxUserMessageLength = 500;

  /**
   * 安全地净化对象，防止深层大对象导致的序列化开销
   */
  private sanitizeObject(obj: any, depth = 0, maxDepth = 3): any {
    if (depth >= maxDepth) {
      return "[Object Max Depth Reached]";
    }

    if (obj === null || typeof obj !== "object") {
      return obj;
    }

    if (Array.isArray(obj)) {
      if (obj.length > 10) {
        return obj
          .slice(0, 10)
          .map((item) => this.sanitizeObject(item, depth + 1, maxDepth))
          .concat(`[... ${obj.length - 10} more items]`);
      }
      return obj.map((item) => this.sanitizeObject(item, depth + 1, maxDepth));
    }

    // 处理普通对象
    const sanitized: Record<string, any> = {};
    const keys = Object.keys(obj);
    const maxKeys = 100;

    for (let i = 0; i < Math.min(keys.length, maxKeys); i++) {
      const key = keys[i];
      try {
        sanitized[key] = this.sanitizeObject(obj[key], depth + 1, maxDepth);
      } catch (e) {
        sanitized[key] = "[Unreadable Property]";
      }
    }

    if (keys.length > maxKeys) {
      sanitized["_moreKeys"] = `[... ${keys.length - maxKeys} more keys]`;
    }

    return sanitized;
  }

  /**
   * 标准化错误
   */
  private standardizeError(
    error: any,
    options: ErrorHandlerOptions = {}
  ): StandardError {
    const {
      level = ErrorLevel.ERROR,
      context = {},
      module = "Unknown",
    } = options;

    let message = "未知错误";
    let stack: string | undefined;
    let code: string | undefined;

    if (error instanceof Error) {
      message = error.message || "未知错误";
      stack = error.stack;
      code = (error as { code?: string }).code;
    } else if (typeof error === "string") {
      message = error;
    } else if (error && typeof error === "object") {
      // 如果对象太大，JSON.stringify 会卡死，这里做一个保护
      if (error.message) {
        message = error.message;
      } else {
        try {
          // 尝试安全序列化
          const sanitized = this.sanitizeObject(error);
          message = JSON.stringify(sanitized);
        } catch (e) {
          message = "[Object Unserializable]";
        }
      }
      code = error.code;
      stack = error.stack;
    }

    return {
      message,
      code,
      stack,
      level,
      module,
      context: this.sanitizeObject(context),
      timestamp: new Date().toISOString(),
      originalError: error,
    };
  }

  /**
   * 处理错误
   */
  handle(error: any, options: ErrorHandlerOptions = {}): StandardError {
    // 防重处理：如果错误对象已经被处理过，且没有显式要求再次显示，则静默处理
    let alreadyHandled = false;
    if (error && typeof error === "object") {
      if (error.__handled) {
        alreadyHandled = true;
      } else {
        // 标记为已处理
        try {
          Object.defineProperty(error, "__handled", {
            value: true,
            writable: true,
            enumerable: false,
            configurable: true,
          });
        } catch (e) {
          // 忽略不可扩展对象的错误
        }
      }
    }

    // 特殊处理：AbortError 是用户主动取消操作，不应该作为错误处理
    if (error instanceof Error && error.name === "AbortError") {
      const standardError = this.standardizeError(error, {
        ...options,
        level: ErrorLevel.INFO,
      });

      // 只记录到日志，不显示给用户
      logger.info("操作已取消", {
        module: options.module || "Unknown",
        context: options.context,
      });

      return standardError;
    }

    const standardError = this.standardizeError(error, options);

    // 添加到错误队列
    this.errorQueue.push(standardError);
    if (this.errorQueue.length > this.maxQueueSize) {
      this.errorQueue.shift();
    }

    // 记录到日志
    // 如果已经处理过，且没有显式要求再次显示，则不再重复记录日志，避免日志洪泛
    const shouldLog = !alreadyHandled || options.showToUser === true;
    if (shouldLog) {
      this.logError(standardError);
    }

    // 显示给用户（如果需要）
    // 1. 显式要求显示 (showToUser === true)
    // 2. 默认要求显示 (showToUser !== false) 且 之前未处理过 (!alreadyHandled)
    const shouldShow =
      options.showToUser === true ||
      (options.showToUser !== false && !alreadyHandled);

    if (shouldShow) {
      this.showToUser(
        standardError,
        options.userMessage,
        options.formatDisplayMessage
      );
    }

    return standardError;
  }

  /**
   * 记录错误到日志系统
   */
  private logError(error: StandardError): void {
    const logData = {
      module: error.module,
      code: error.code,
      context: error.context,
      timestamp: error.timestamp,
    };

    // 在消息前加上模块名，方便快速识别
    const messageWithModule = `[${error.module}] ${error.message}`;

    switch (error.level) {
      case ErrorLevel.INFO:
        logger.info(messageWithModule, logData);
        break;
      case ErrorLevel.WARNING:
        logger.warn(messageWithModule, logData);
        break;
      case ErrorLevel.ERROR:
      case ErrorLevel.CRITICAL:
        // 如果 originalError 不是 Error 实例且是个对象，为了防止 logger 内部 String(error) 导致的性能开销或信息丢失，
        // 我们传递一个已经净化过的副本或者直接使用 standardError 的信息
        let safeError = error.originalError;
        if (
          !(safeError instanceof Error) &&
          typeof safeError === "object" &&
          safeError !== null
        ) {
          safeError = new Error(`[Object Error] ${error.message}`);
        }
        logger.error(messageWithModule, safeError, logData);
        break;
    }
  }

  /**
   * 截断过长的消息
   */
  private truncateMessage(message: string, maxLength: number): string {
    if (message.length <= maxLength) {
      return message;
    }
    return message.slice(0, maxLength) + "...（点击复制完整错误）";
  }

  /**
   * 显示错误给用户
   */
  private showToUser(
    error: StandardError,
    userMessage?: string,
    formatDisplayMessage?: (message: string) => string
  ): void {
    const friendlyMessage = formatDisplayMessage
      ? formatDisplayMessage(error.message)
      : this.getUserFriendlyMessage(error);
    const truncatedMessage = this.truncateMessage(
      friendlyMessage,
      this.maxUserMessageLength
    );
    const hasModule = error.module !== "Unknown";
    const copyText = [
      hasModule ? `[${error.module}]` : "",
      userMessage || "",
      error.message,
    ]
      .filter(Boolean)
      .join("\n");

    // 内部提示直接使用 VNode，避免依赖 HTML 字符串开关，也不会把错误文本二次转义成实体。
    const messageContent = h(
      "div",
      {
        style: "display: flex; flex-direction: column; gap: 4px;",
      },
      [
        ...(hasModule
          ? [
              h(
                "span",
                {
                  style: userMessage
                    ? "font-size: 12px; opacity: 0.6;"
                    : "font-weight: bold; font-size: 12px; opacity: 0.8;",
                },
                `[${error.module}]`
              ),
            ]
          : []),
        ...(userMessage
          ? [
              h(
                "span",
                {
                  style:
                    "font-weight: bold; font-size: 14px; line-height: 1.4;",
                },
                userMessage
              ),
            ]
          : []),
        h(
          "span",
          {
            style: userMessage
              ? "font-size: 12px; opacity: 0.8; margin-top: 2px; padding-top: 4px; border-top: 1px solid rgba(128, 128, 128, 0.2); word-break: break-all; user-select: text; line-height: 1.4;"
              : "font-size: 14px; line-height: 1.4; word-break: break-all; user-select: text;",
          },
          truncatedMessage
        ),
      ]
    );
    const options = {
      message: messageContent,
      copyText,
      duration: error.level === ErrorLevel.ERROR ? 5000 : 3000,
      grouping: true,
    };

    switch (error.level) {
      case ErrorLevel.INFO:
        customMessage.info(options);
        break;
      case ErrorLevel.WARNING:
        customMessage.warning(options);
        break;
      case ErrorLevel.ERROR:
        customMessage.error(options);
        break;
      case ErrorLevel.CRITICAL:
        ElNotification.error({
          title: "严重错误",
          message: messageContent,
          duration: 0, // 不自动关闭
        });
        break;
    }
  }

  /**
   * 获取用户友好的错误消息
   */
  private getUserFriendlyMessage(error: StandardError): string {
    // 常见错误的用户友好翻译
    const friendlyMessages: Record<string, string> = {
      "Network request failed": "网络请求失败，请检查网络连接",
      "Failed to fetch": "无法连接到服务器，请检查网络",
      Unauthorized: "未授权，请检查 API Key 配置",
      "Not Found": "请求的资源不存在",
      "Internal Server Error": "服务器内部错误",
    };

    // 检查是否有匹配的友好消息
    for (const [key, value] of Object.entries(friendlyMessages)) {
      if (error.message.trim() === key) {
        return value;
      }
    }

    // 默认返回原始错误消息
    return error.message;
  }

  /**
   * 获取错误队列
   */
  getErrorQueue(): StandardError[] {
    return [...this.errorQueue];
  }

  /**
   * 清空错误队列
   */
  clearErrorQueue(): void {
    this.errorQueue = [];
  }

  /**
   * 异步函数错误包装器
   */
  async wrapAsync<T>(
    fn: () => Promise<T>,
    options: ErrorHandlerOptions = {}
  ): Promise<T | null> {
    try {
      return await fn();
    } catch (error) {
      this.handle(error, options);
      return null;
    }
  }

  /**
   * 同步函数错误包装器
   */
  wrapSync<T>(fn: () => T, options: ErrorHandlerOptions = {}): T | null {
    try {
      return fn();
    } catch (error) {
      this.handle(error, options);
      return null;
    }
  }
}

// 全局单例
export const errorHandler = new GlobalErrorHandler();

/**
 * 便捷的模块错误处理器创建函数
 */
export function createModuleErrorHandler(moduleName: string) {
  return {
    handle: (error: any, options: Omit<ErrorHandlerOptions, "module"> = {}) =>
      errorHandler.handle(error, { ...options, module: moduleName }),

    wrapAsync: <T>(
      fn: () => Promise<T>,
      options: Omit<ErrorHandlerOptions, "module"> = {}
    ) => errorHandler.wrapAsync(fn, { ...options, module: moduleName }),

    wrapSync: <T>(
      fn: () => T,
      options: Omit<ErrorHandlerOptions, "module"> = {}
    ) => errorHandler.wrapSync(fn, { ...options, module: moduleName }),

    info: (error: any, userMessage?: string, context?: Record<string, any>) =>
      errorHandler.handle(error, {
        module: moduleName,
        level: ErrorLevel.INFO,
        userMessage,
        context,
      }),

    warn: (error: any, userMessage?: string, context?: Record<string, any>) =>
      errorHandler.handle(error, {
        module: moduleName,
        level: ErrorLevel.WARNING,
        userMessage,
        context,
      }),

    error: (error: any, userMessage?: string, context?: Record<string, any>) =>
      errorHandler.handle(error, {
        module: moduleName,
        level: ErrorLevel.ERROR,
        userMessage,
        context,
      }),

    critical: (
      error: any,
      userMessage?: string,
      context?: Record<string, any>
    ) =>
      errorHandler.handle(error, {
        module: moduleName,
        level: ErrorLevel.CRITICAL,
        userMessage,
        context,
      }),
  };
}
