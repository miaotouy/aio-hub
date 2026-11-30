import { readFileSync } from "node:fs";
import { readFile, mkdir, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { gzip, gzipSync } from "node:zlib";
import type { Plugin, ViteDevServer } from "vite";
import { BUILTIN_TOKENIZER_ASSET_SOURCES } from "../../src/shared/tokenizers/builtin-tokenizer-assets-manifest";
import type { BuiltinTokenizerAssetSource } from "../../src/shared/tokenizers/builtin-tokenizer-assets-manifest";

const VIRTUAL_MODULE_ID = "virtual:aiohub-builtin-tokenizer-assets";
const RESOLVED_VIRTUAL_MODULE_ID = `\0${VIRTUAL_MODULE_ID}`;
const DEV_ASSET_PREFIX = "/@aiohub-tokenizer-assets/";
const require = createRequire(import.meta.url);
const gzipAsync = promisify(gzip);
const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));

type SourceFileName = "tokenizer.json" | "tokenizer_config.json";

interface AssetSource {
  profileId: string;
  source: BuiltinTokenizerAssetSource;
  sourceFileName: SourceFileName;
}

interface CompressedAsset {
  bytes: Buffer;
  fileName: string;
}

function getSourcePath(source: AssetSource): string {
  if ("directory" in source.source)
    return path.resolve(
      repositoryRoot,
      source.source.directory,
      source.sourceFileName
    );
  return require.resolve(
    `${source.source.packageName}/models/${source.sourceFileName}`
  );
}

function getFileName(source: AssetSource): string {
  return `tokenizers/${source.profileId}/${source.sourceFileName}.gz`;
}

function loadCompressedAsset(source: AssetSource): CompressedAsset {
  return {
    bytes: gzipSync(readFileSync(getSourcePath(source)), { level: 9 }),
    fileName: getFileName(source),
  };
}

async function loadDevAsset(source: AssetSource): Promise<CompressedAsset> {
  const bytes = await readFile(getSourcePath(source));
  return {
    bytes: await gzipAsync(bytes, { level: 9 }),
    fileName: getFileName(source),
  };
}

/** Stages the same gzip assets for a filesystem-backed desktop Worker during HMR development. */
export async function writeBundledTokenizerAssets(rendererRoot: string) {
  const tokenizerRoot = path.resolve(rendererRoot, "tokenizers");
  // These are application-generated assets left by earlier builds.
  for (const retired of [
    "gpt4",
    "claude",
    "llama3_2",
    "qwen3",
    "deepseek_v3",
  ]) {
    const target = path.resolve(tokenizerRoot, retired);
    if (path.dirname(target) !== tokenizerRoot)
      throw new Error("Unexpected tokenizer asset path");
    await rm(target, { recursive: true, force: true });
  }
  for (const [profileId, source] of Object.entries(
    BUILTIN_TOKENIZER_ASSET_SOURCES
  )) {
    for (const sourceFileName of [
      "tokenizer.json",
      "tokenizer_config.json",
    ] as const) {
      const asset = await loadDevAsset({
        profileId,
        source,
        sourceFileName,
      });
      const target = path.join(rendererRoot, asset.fileName);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, asset.bytes);
    }
    if ("directory" in source) {
      await writeFile(
        path.join(rendererRoot, "tokenizers", profileId, "LICENSE"),
        await readFile(
          path.resolve(repositoryRoot, source.directory, "LICENSE")
        )
      );
    }
  }
}

function createAssetMap(getUrl: (source: AssetSource) => string): string {
  const entries = Object.entries(BUILTIN_TOKENIZER_ASSET_SOURCES).map(
    ([profileId, assetSource]) => {
      const source = { profileId, source: assetSource };
      return `${JSON.stringify(profileId)}: {
        tokenizerUrl: ${getUrl({ ...source, sourceFileName: "tokenizer.json" })},
        tokenizerConfigUrl: ${getUrl({ ...source, sourceFileName: "tokenizer_config.json" })}
      }`;
    }
  );

  return `export default {\n${entries.join(",\n")}\n};`;
}

/**
 * 将 npm 包及仓库内的模型 JSON 输出为独立 gzip 资产。
 *
 * - Tauri bundle: references the background runtime copy.
 * - build：通过 Rollup emitFile 输出到 dist/tokenizers/<id>/；
 * - serve：只生成 URL 清单，首次请求资产时异步压缩，并在当前服务内复用；
 * - runtime：虚拟模块只导出轻量 URL 映射，不包含 tokenizer 数据。
 */
export function tokenizerAssetsPlugin(): Plugin {
  const devSources = new Map<string, AssetSource>();
  const devAssets = new Map<string, Promise<CompressedAsset>>();
  const devModule = createAssetMap((source) => {
    const requestPath = `${DEV_ASSET_PREFIX}${source.profileId}/${source.sourceFileName}.gz`;
    devSources.set(requestPath, source);
    return JSON.stringify(requestPath);
  });
  let isServe = false;
  let useRuntimeAssets = false;

  return {
    name: "aiohub-tokenizer-assets",
    enforce: "pre",

    configResolved(config) {
      isServe = config.command === "serve";
      useRuntimeAssets =
        config.command === "build" && config.mode === "tauri-bundle";
    },

    resolveId(id) {
      if (id === VIRTUAL_MODULE_ID) return RESOLVED_VIRTUAL_MODULE_ID;
      return null;
    },

    load(id) {
      if (id !== RESOLVED_VIRTUAL_MODULE_ID) return null;

      if (isServe) return devModule;
      if (useRuntimeAssets)
        return createAssetMap((source) =>
          JSON.stringify(`renderer/${getFileName(source)}`)
        );

      for (const [profileId, source] of Object.entries(
        BUILTIN_TOKENIZER_ASSET_SOURCES
      )) {
        if ("directory" in source)
          this.emitFile({
            type: "asset",
            fileName: `tokenizers/${profileId}/LICENSE`,
            source: readFileSync(
              path.resolve(repositoryRoot, source.directory, "LICENSE")
            ),
          });
      }

      return createAssetMap((source) => {
        const asset = loadCompressedAsset(source);
        const referenceId = this.emitFile({
          type: "asset",
          fileName: asset.fileName,
          source: asset.bytes,
        });
        return `import.meta.ROLLUP_FILE_URL_${referenceId}`;
      });
    },

    configureServer(server: ViteDevServer) {
      server.middlewares.use(
        async (
          req: IncomingMessage,
          res: ServerResponse,
          next: (error?: unknown) => void
        ) => {
          const requestPath = req.url
            ? new URL(req.url, "http://vite.local").pathname
            : "";
          const source = devSources.get(requestPath);
          if (!source) {
            next();
            return;
          }

          try {
            let pending = devAssets.get(requestPath);
            if (!pending) {
              // 缓存进行中的任务，让并发请求共享读取与压缩；失败后允许重试。
              pending = loadDevAsset(source).catch((error) => {
                devAssets.delete(requestPath);
                throw error;
              });
              devAssets.set(requestPath, pending);
            }
            const asset = await pending;
            if (res.destroyed) return;

            res.statusCode = 200;
            res.setHeader("Content-Type", "application/gzip");
            res.setHeader("Content-Length", asset.bytes.byteLength);
            res.setHeader("Cache-Control", "no-store");
            res.end(asset.bytes);
          } catch (error) {
            next(error);
          }
        }
      );
    },
  };
}
