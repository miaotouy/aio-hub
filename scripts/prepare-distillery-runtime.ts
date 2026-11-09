// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
/** Shared standalone DOM and strict credential workers for both desktop distributions. */
export async function prepareDistilleryRuntime(output: string) {
  const crypto = await Bun.build({
    entrypoints: [
      path.join(
        root,
        "src/background-runtime/web-distillery/cookie-crypto-worker.ts"
      ),
    ],
    outdir: output,
    naming: "distillery-cookie-crypto-worker.cjs",
    target: "bun",
    format: "cjs",
    minify: true,
  });
  if (!crypto.success)
    throw new AggregateError(crypto.logs, "Cookie 加密 Worker 构建失败");
  const require = createRequire(import.meta.url);
  const jsdom = path.dirname(require.resolve("jsdom/package.json"));
  const styleRules = path.join(
    jsdom,
    "lib/jsdom/living/helpers/style-rules.js"
  );
  const css = await readFile(
    path.join(jsdom, "lib/jsdom/browser/default-stylesheet.css"),
    "utf8"
  );
  const build = await Bun.build({
    entrypoints: [
      path.join(
        root,
        "src/background-runtime/web-distillery/extraction-worker.ts"
      ),
    ],
    outdir: output,
    naming: "distillery-extraction-worker.cjs",
    target: "bun",
    format: "cjs",
    minify: true,
    plugins: [
      {
        name: "inert-dom-runtime",
        setup(builder) {
          // Optional native canvas is outside the extraction contract.
          builder.onResolve({ filter: /^canvas$/ }, () => ({
            path: "canvas",
            namespace: "inert-canvas",
          }));
          builder.onLoad({ filter: /.*/, namespace: "inert-canvas" }, () => ({
            contents: "module.exports = null",
            loader: "js",
          }));
          builder.onLoad(
            {
              filter:
                /[\\/]jsdom[\\/]living[\\/]xhr[\\/]XMLHttpRequest-impl\.js$/,
            },
            async ({ path: file }) => {
              const source = await readFile(file, "utf8");
              const expression =
                /require\.resolve\("\.\/xhr-sync-worker\.js"\)/;
              if (!expression.test(source))
                throw new Error("DOM 解析器 XHR 入口已变化，请更新运行时构建");
              // Inert parsing never starts XHR. Avoid a build-machine path in the shipped bundle.
              return {
                contents: source.replace(expression, "null"),
                loader: "js",
              };
            }
          );
          builder.onLoad(
            {
              filter: /[\\/]jsdom[\\/]living[\\/]helpers[\\/]style-rules\.js$/,
            },
            async ({ path: file }) => {
              const source = await readFile(file, "utf8");
              const expression =
                /fs\.readFileSync\(\s*path\.resolve\(__dirname, "\.\.\/\.\.\/browser\/default-stylesheet\.css"\),\s*\{ encoding: "utf-8" \}\s*\)/;
              if (
                path.resolve(file) !== path.resolve(styleRules) ||
                !expression.test(source)
              )
                throw new Error("DOM 解析器样式入口已变化，请更新运行时构建");
              return {
                contents: source.replace(expression, () => JSON.stringify(css)),
                loader: "js",
              };
            }
          );
        },
      },
    ],
  });
  if (!build.success)
    throw new AggregateError(build.logs, "网页正文提取 Worker 构建失败");
}
