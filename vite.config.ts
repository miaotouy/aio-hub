import { defineConfig } from "vite";
import {
  configDefaults,
  defineConfig as defineVitestConfig,
  mergeConfig,
} from "vitest/config";
import vue from "@vitejs/plugin-vue";
import Icons from "unplugin-icons/vite";
import { FileSystemIconLoader } from "unplugin-icons/loaders";
import IconsResolver from "unplugin-icons/resolver";
import Components from "unplugin-vue-components/vite";
import VueDevTools from "vite-plugin-vue-devtools";
import { fileURLToPath, URL } from "node:url";
import { tokenizerAssetsPlugin } from "./scripts/vite/tokenizerAssetPlugin";
import { tesseractLanguagesPlugin } from "./scripts/vite/tesseractLanguagesPlugin";
import { buildTimePlugin } from "./scripts/vite/buildTimePlugin";
import { guideSkillPlugin } from "./scripts/vite/guideSkillPlugin";

const host = process.env.TAURI_DEV_HOST;

// 从环境变量读取端口配置，支持多实例开发
const PORT = parseInt(process.env.VITE_PORT || "1420");
const HMR_PORT = parseInt(process.env.VITE_HMR_PORT || (PORT + 1).toString());

// https://vite.dev/config/
const viteConfig = defineConfig({
  // 路径别名配置
  resolve: {
    // 插件独立安装依赖时，UI 仍与宿主共用同一份 Vue 运行时。
    dedupe: ["vue"],
    // Vite 8 内置支持 tsconfig 路径别名
    tsconfigPaths: true,
    alias: {
      fs: "node:fs",
      path: "node:path",
      buffer: "buffer/",
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      "@types": fileURLToPath(new URL("./src/types", import.meta.url)),
      "@components": fileURLToPath(
        new URL("./src/components", import.meta.url)
      ),
      "@utils": fileURLToPath(new URL("./src/utils", import.meta.url)),
      "@composables": fileURLToPath(
        new URL("./src/composables", import.meta.url)
      ),
      "@config": fileURLToPath(new URL("./src/config", import.meta.url)),
      "@tools": fileURLToPath(new URL("./src/tools", import.meta.url)),
      "@views": fileURLToPath(new URL("./src/views", import.meta.url)),
      "@styles": fileURLToPath(new URL("./src/styles", import.meta.url)),
      "@assets": fileURLToPath(new URL("./src/assets", import.meta.url)),
      "@lobe-icons": fileURLToPath(
        new URL(
          "./node_modules/@lobehub/icons-static-svg/icons",
          import.meta.url
        )
      ),
      "@vscode-material-icons": fileURLToPath(
        new URL(
          "./node_modules/vscode-material-icons/generated/icons",
          import.meta.url
        )
      ),
      // 插件 SDK 别名 - 用于开发模式下 Vite 解析插件源码
      "aiohub-sdk": fileURLToPath(
        new URL("./public/plugins/shims/aiohub-sdk-shim.js", import.meta.url)
      ),
      "aiohub-ui": fileURLToPath(
        new URL("./public/plugins/shims/aiohub-ui-shim.js", import.meta.url)
      ),
    },
  },

  // 将 .gz 文件标记为资源文件
  assetsInclude: ["**/*.gz"],

  css: {
    // 禁用 Lightning CSS，回退到 PostCSS 以确保 CSS 优化的稳定性
    transformer: "postcss",
  },

  define: {
    // Explicit launcher flag works in both HMR and production-mode static development.
    "import.meta.env.VITE_AIO_DEV_CONTROL": JSON.stringify(
      process.env.AIO_DEV_CONTROL === "1" ? "1" : "0"
    ),
    // 修复 Prettier 3.x 在 Rolldown 环境下内部依赖 regexp-tree 的 RegExpParser 报错
    "process.env.PRETTIER_DEBUG": "false",
  },

  // 使用绝对路径作为 base，确保分离窗口（如 /detached-component/xxx）中的资源能正确加载
  // 如果使用相对路径 './'，当路由是 /detached-component/chat-area 时，
  // 资源会被错误地请求为 /detached-component/loader.js 而不是 /loader.js
  base: "/",

  plugins: [
    guideSkillPlugin(),
    buildTimePlugin(),
    {
      name: "dev-lobe-icon-urls",
      enforce: "pre",
      apply: "serve",
      resolveId(id) {
        if (id === "./lobe-icon-urls")
          return fileURLToPath(
            new URL("./src/config/lobe-icon-urls.dev.ts", import.meta.url)
          );
      },
    },
    {
      name: "desktop-channel-owner",
      enforce: "pre",
      apply: (_config, env) =>
        env.command === "build" &&
        ["tauri-bundle", "electron-bundle"].includes(env.mode),
      resolveId(id) {
        if (id === "../services/browser-model-clients")
          return "\0desktop-channel-owner";
      },
      load(id) {
        if (id === "\0desktop-channel-owner")
          return "export const browserModelClients = null;";
      },
    },
    tokenizerAssetsPlugin(),
    tesseractLanguagesPlugin(),
    // 生产环境禁用 VueDevTools
    process.env.NODE_ENV !== "production" && VueDevTools(),
    vue(),
    Components({
      resolvers: [
        IconsResolver({
          prefix: "i",
          enabledCollections: ["ep", "lobe", "vscode-material"],
          customCollections: ["lobe", "vscode-material"],
        }),
      ],
      dts: "src/components.d.ts",
    }),
    Icons({
      autoInstall: true,
      compiler: "vue3",
      customCollections: {
        lobe: FileSystemIconLoader(
          "./node_modules/@lobehub/icons-static-svg/icons",
          (svg) => svg.replace(/^<svg /, '<svg fill="currentColor" ')
        ),
        "vscode-material": FileSystemIconLoader(
          "./node_modules/vscode-material-icons/generated/icons"
        ),
      },
    }),
  ].filter(Boolean),

  // 优化依赖配置
  optimizeDeps: {
    exclude: [
      "prettier",
      "@prettier/plugin-php",
      "@prettier/plugin-xml",
      "monaco-editor", // 必须排除预编译，否则 Alias 劫持对 node_modules 无效
    ],
  },

  // Worker 配置
  worker: {
    format: "es",
    plugins: () => [
      // 可以在这里添加需要的插件
    ],
    rollupOptions: {
      external: ["fsevents"],
    },
  },

  // 构建配置
  build: {
    // 禁用资产内联，防止 Worker 脚本被转换为错误的 Data URL (如 video/mp2t)
    assetsInlineLimit: 0,

    // 增加 chunk 大小警告阈值到 1000 KiB
    chunkSizeWarningLimit: 1000,

    // 禁用 source map 以减少内存消耗
    sourcemap: false,

    // 禁用 Lightning CSS 压缩，使用 esbuild 确保 content-visibility 等属性不被误删
    cssMinify: "esbuild",
    // 如果需要保留 terser 的某些特定行为，可以重新开启
    // minify: 'terser',

    commonjsOptions: {
      include: [/node_modules/],
      transformMixedEsModules: true,
    },

    // 优化代码分割,减少内存消耗
    // Vite 8 推荐使用 rolldownOptions，它提供了更好的性能
    rolldownOptions: {
      input: {
        main: "index.html",
        visualPreview: "visual-preview.html",
        danmakuOverlay: "danmaku-overlay.html",
      },
      // 外部化 macOS 专用依赖和插件构建脚本
      external: [
        "fsevents",
        /^.*\/plugins\/.*\/(build\.js|vite\.config\.js|package\.json|Cargo\.toml|.*\.rs)$/,
      ],
      output: {
        codeSplitting: {
          groups: [
            {
              name: "vendor-vue",
              test: /[\\/]node_modules[\\/](?:@vue|@vueuse|vue|vue-router|pinia|vue-demi)[\\/]/,
            },
            {
              name: "vendor-element",
              test: (id) =>
                id.includes("node_modules") && id.includes("element-plus"),
            },
            // 弹幕覆盖层只共享宿主通信和日志，优先从 SDK 的静态依赖中分出。
            {
              name: "window-core",
              test: /[\\/]src[\\/](?:platform[\\/]native[\\/](?:events|core)|utils[\\/]logger)\.ts$/,
            },
            // 路由和 SDK 随主入口加载，先收走它们与窗口组件共享的依赖。
            {
              name: "desktop-core",
              test: /[\\/]src[\\/](?:services[\\/]plugin-sdk|router[\\/]index)\.ts$/,
            },
            // 窗口根组件共享同步服务和全局弹窗，随根组件加载，避免分离时请求大量小文件。
            {
              name: "window-providers",
              test: /[\\/]src[\\/]components[\\/]GlobalProviders\.vue$/,
            },
          ],
        },
      },
    },
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: PORT,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: HMR_PORT,
        }
      : {
          port: HMR_PORT,
        },
    watch: {
      // 跳过运行数据、排查产物和版本元数据，避免目录累积拖慢文件监听。
      ignored: [
        "**/src-tauri/**",
        "**/.dev-data/**",
        "**/.tmp/**",
        "**/.jj/**",
        "**/target/**",
      ],
    },
  },
});

export default mergeConfig(
  viteConfig,
  defineVitestConfig({
    test: {
      globals: true,
      environment: "jsdom",
      setupFiles: ["./src/test/setup.ts"],
      coverage: {
        provider: "v8",
        reporter: ["text", "json", "html"],
        exclude: [
          ...(configDefaults.coverage?.exclude || []),
          "src/test/**",
          "**/*.d.ts",
          "**/*.config.*",
          "**/mockData/**",
          "src-tauri/**",
        ],
      },
      // 后端运行时使用独立的 Node 测试配置，加载 SQLite 和原生测试依赖。
      exclude: [
        ...configDefaults.exclude,
        "src/backend/**",
        "src-tauri/**",
        "electron/**",
        "dist-electron/**",
        "**/.tmp/**",
        "dist/**",
        "mobile/**",
        "packages/**", // workspace packages use their own test scripts and environments
        "**/.claude/**",
        "**/.kilo/**",
        "**/.kilocode/**",
        "**/.roo/**",
        "**/.jj/**",
        "tests/tauri-e2e/**",
        "tests/mobile-android-e2e/**",
        "scripts/dev-control/**", // local controller uses its standalone Node test config
        "scripts/perf/memory/fixture-backend.test.ts", // actual SQLite fixture migration runs in test:backend-runtime
        ".dev-data/**",
      ],
    },
  })
);
