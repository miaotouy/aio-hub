import type { Plugin } from "vite";

const MODULE_ID = "virtual:aiohub-build-time";
const RESOLVED_ID = `\0${MODULE_ID}`;

export function buildTimePlugin(): Plugin {
  let buildTime: string;

  return {
    name: "aiohub-build-time",
    buildStart() {
      buildTime = new Date().toISOString();
    },
    resolveId(id) {
      return id === MODULE_ID ? RESOLVED_ID : null;
    },
    load(id) {
      if (id !== RESOLVED_ID) return null;
      return `export default ${JSON.stringify(buildTime)};`;
    },
    shouldTransformCachedModule({ id }) {
      // 静态监听模式每次重新打包时都读取新的时间。
      return id === RESOLVED_ID ? true : null;
    },
  };
}
