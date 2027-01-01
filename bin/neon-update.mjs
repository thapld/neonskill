#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cliPath = path.join(__dirname, "cli.mjs");

const res = spawnSync(process.execPath, [cliPath, "update", ...process.argv.slice(2)], {
  stdio: "inherit",
  env: process.env,
});

if (res.error) {
  console.error(res.error.message);
  process.exit(1);
}
process.exit(typeof res.status === "number" ? res.status : 1);
