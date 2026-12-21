/**
 * AIO Hub SDK ESM Shim for Plugins
 */

if (!window.AiohubSDK) {
  console.error("[AIO Hub] window.AiohubSDK is not defined.");
}

const SDK = window.AiohubSDK;

export const {
  query,
  execute,
  executeMany,
  pluginManager,
  openDialog,
  saveDialog,
  customMessage,
  createModuleErrorHandler,
  ErrorLevel,
  createModuleLogger,
  useTheme,
  useLlmProfiles,
  useLlmRequest,
  useImageFileInteraction,
  useSendToChat,
  useOcrRunner,
  useOcrExtensions,
} = SDK;

export default SDK;
