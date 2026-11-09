// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  recipeMatchRequest,
  matchRecipe,
} from "../../shared/web-distillery/recipe-match";
import { RECIPE_MATCH_READY } from "./extraction-protocol";
import type { SiteRecipe } from "../../shared/web-distillery/types";
import {
  htmlExtractionRequest,
  HtmlExtractionError,
  HTML_EXTRACTION_INPUT_BYTES,
  HTML_EXTRACTION_OUTPUT_BYTES,
} from "../../shared/web-distillery/extraction";

// stdout carries an optional recipe-ready prelude, then one result frame.
// Third-party diagnostics go to stderr.
console.log = (...args: unknown[]) => console.warn(...args);
async function main() {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > HTML_EXTRACTION_INPUT_BYTES)
      throw new HtmlExtractionError(
        "EXTRACTION_INPUT_LIMIT",
        "网页内容过大，请缩小提取范围"
      );
    chunks.push(chunk);
  }
  const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (value?.kind === "recipe-match") {
    const request = recipeMatchRequest(value);
    // Flush readiness before a synchronous pattern can block this process.
    await new Promise<void>((resolve, reject) => {
      process.stdout.write(RECIPE_MATCH_READY, (error) =>
        error ? reject(error) : resolve()
      );
    });
    process.stdout.write(
      JSON.stringify({
        ok: true,
        result: matchRecipe(request),
      })
    );
    return;
  }
  const request = htmlExtractionRequest(value);
  const [
    dom,
    { default: createDOMPurify },
    { Transformer },
    { builtinRecipes },
    { createModuleLogger },
  ] = await Promise.all([
    import("jsdom"),
    import("dompurify"),
    import("../../shared/web-distillery/transformer"),
    import("../../shared/web-distillery/builtin-recipes"),
    import("../../backend/logging"),
  ]);
  const { JSDOM, VirtualConsole } = dom;
  let recipe: SiteRecipe | undefined;
  if (request.builtinRecipeId !== undefined) {
    recipe = builtinRecipes.find((item) => item.id === request.builtinRecipeId);
    if (!recipe)
      throw new HtmlExtractionError(
        "EXTRACTION_RECIPE_MISSING",
        "提取配方已变化，请重新选择"
      );
    if (request.recipe) recipe = { ...recipe, ...request.recipe };
  } else if (request.recipe) {
    recipe = {
      ...request.recipe,
      domain: "",
      createdAt: "",
      updatedAt: "",
      useCount: 0,
    };
  }
  // Inert parsing only: runScripts/resources remain disabled. Each process gets its own realm.
  const realm = new JSDOM("", { virtualConsole: new VirtualConsole() });
  try {
    const parser = new realm.window.DOMParser();
    const purifier = createDOMPurify(realm.window);
    const pipeline = new Transformer({
      parse: (source, type) => parser.parseFromString(source, type),
      sanitize: (source, options) => purifier.sanitize(source, options),
      createModuleLogger,
    });
    const result = await pipeline.transform(
      request.html,
      request,
      recipe,
      request.mode ?? "fast"
    );
    const frame = JSON.stringify({ ok: true, result });
    if (Buffer.byteLength(frame) > HTML_EXTRACTION_OUTPUT_BYTES)
      throw new HtmlExtractionError(
        "EXTRACTION_OUTPUT_LIMIT",
        "提取结果过大，请缩小提取范围"
      );
    process.stdout.write(frame);
  } finally {
    realm.window.close();
  }
}
void main().catch((error) => {
  const known = error instanceof HtmlExtractionError;
  process.stdout.write(
    JSON.stringify({
      ok: false,
      code: known ? error.code : "EXTRACTION_FAILED",
      message: known
        ? error.message
        : "网页正文提取失败，请检查页面内容或提取规则",
    })
  );
  process.exitCode = 1;
});
