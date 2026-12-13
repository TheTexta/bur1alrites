import { spawn } from "node:child_process";
import { offlineEnvironment, nextBinary } from "./lib/offline-environment.mjs";

// Webpack also works when node_modules is an external, read-only symlink.
const child = spawn(process.execPath, [nextBinary, "build", "--webpack"], {
  stdio: "inherit",
  env: { ...offlineEnvironment(), NODE_ENV: "production" },
});
child.on("error", error => { console.error(error.message); process.exitCode = 1; });
child.on("exit", code => { process.exitCode = code ?? 1; });
