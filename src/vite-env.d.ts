/// <reference types="vite/client" />

declare module "virtual:aiohub-build-time" {
  const buildTime: string;
  export default buildTime;
}

declare module "*.vue" {
  import type { DefineComponent } from "vue";
  const component: DefineComponent<{}, {}, any>;
  export default component;
}

interface BuiltinTokenizerAssetUrls {
  tokenizerUrl: string;
  tokenizerConfigUrl: string;
}

declare module "virtual:aiohub-builtin-tokenizer-assets" {
  const assets: Record<string, BuiltinTokenizerAssetUrls>;
  export default assets;
}

declare module "virtual:aiohub-tesseract-languages" {
  const codes: string[];
  export default codes;
}
