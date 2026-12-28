import { prepareNativeBuild } from "./native-build";

prepareNativeBuild("dev");
const child = Bun.spawn(
  [process.execPath, "run", "tauri", "dev", ...process.argv.slice(2)],
  { env: process.env, stdin: "inherit", stdout: "inherit", stderr: "inherit" }
);
process.exit(await child.exited);
