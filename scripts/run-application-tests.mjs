import { readdir } from "node:fs/promises";
import { spawn } from "node:child_process";
import { resolve, join } from "node:path";

const vitest = resolve("node_modules/vitest/vitest.mjs");
const args = process.argv.slice(2);

function runVitest(options, label) {
  return new Promise(resolveResult => {
    const child = spawn(process.execPath, [vitest, "run", ...options], { stdio: "inherit" });
    child.once("error", error => {
      console.error(label, error);
      resolveResult(1);
    });
    child.once("exit", (code, signal) => {
      if (signal) console.error(label, "terminated by", signal);
      resolveResult(code ?? 1);
    });
  });
}

async function findTests(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = await Promise.all(entries.map(entry => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return findTests(path);
    return Promise.resolve(entry.isFile() && /\.test\.[jt]sx?$/.test(entry.name) ? [path] : []);
  }));
  return files.flat();
}

// Explicit filters and options retain the standard Vitest CLI behavior.
if (args.length) {
  process.exitCode = await runVitest(args, "Vitest");
} else {
  const files = (await Promise.all(["src/test", "src/app"].map(findTests))).flat().sort();
  if (!files.length) throw Error("No application tests found");

  // Isolate batches so long-running Vitest workers release their jsdom heap.
  const batchSize = 40;
  const batches = [];
  for (let i = 0; i < files.length; i += batchSize) batches.push(files.slice(i, i + batchSize));
  let next = 0;
  let failed = false;
  async function worker() {
    while (next < batches.length) {
      const index = next++;
      console.log(`Application test batch ${index + 1}/${batches.length}`);
      const result = await runVitest(["--maxWorkers=1", ...batches[index]], `Batch ${index + 1}`);
      if (result !== 0) failed = true;
    }
  }
  await Promise.all([worker(), worker()]);
  process.exitCode = failed ? 1 : 0;
}
