import { readFileSync, existsSync, lstatSync } from "node:fs";
import { dirname, join, parse } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const readJson = path => JSON.parse(readFileSync(path, "utf8"));
const pkg = readJson("package.json");
let failures = 0;
const report = (ok, message) => {
  console.log(`${ok ? "OK" : "FAIL"} ${message}`);
  if (!ok) failures++;
};
report(Number(process.versions.node.split(".")[0]) >= 22, `Node ${process.versions.node} (requires 22+)`);
report(existsSync("package-lock.json"), "npm lockfile");
report(existsSync("node_modules"), "local dependencies");
if (existsSync("node_modules") && lstatSync("node_modules").isSymbolicLink()) {
  console.log("INFO node_modules is a symlink; doctor does not modify it.");
}

const lock = existsSync("package-lock.json") ? readJson("package-lock.json") : null;
for (const name of Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })) {
  try {
    let directory;
    try { directory = dirname(require.resolve(`${name}/package.json`)); }
    catch { directory = dirname(require.resolve(name)); }
    while (directory !== parse(directory).root) {
      const path = join(directory, "package.json");
      if (existsSync(path) && readJson(path).name === name) break;
      directory = dirname(directory);
    }
    const installed = readJson(join(directory, "package.json")).version;
    const expected = lock?.packages?.[`node_modules/${name}`]?.version;
    if (expected && installed !== expected) console.log(`WARN ${name}: installed ${installed}; lockfile ${expected}`);
    else console.log(`OK ${name} ${installed}`);
  } catch {
    report(false, `${name} is not locally resolvable`);
  }
}
console.log("Read-only local diagnostics only; no environment values, network, installs or repairs.");
process.exitCode = failures ? 1 : 0;
