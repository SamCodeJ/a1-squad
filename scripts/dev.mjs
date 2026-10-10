#!/usr/bin/env node
/**
 * One-command local start: API (PGlite if DATABASE_URL is unset) + dashboards.
 * Student app is optional: npm run dev:student
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

function loadDotEnv() {
  const file = resolve(process.cwd(), ".env");
  if (!existsSync(file)) return false;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const eq = t.indexOf("=");
    if (eq < 1) continue;
    const key = t.slice(0, eq).trim();
    let value = t.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    if (process.env[key] === undefined) process.env[key] = value;
  }
  return true;
}

const hasEnv = loadDotEnv();
if (!process.env.JWT_ACCESS_SECRET || !process.env.OTP_PEPPER) {
  console.error("Copy .env.example to .env and set JWT_ACCESS_SECRET and OTP_PEPPER (16+ characters each).");
  if (!hasEnv) console.error("No .env file found next to package.json.");
  process.exit(1);
}

const kids = [];
function run(name, command) {
  const child = spawn(command, {
    stdio: "inherit",
    shell: true,
    env: process.env,
  });
  child.on("exit", (code, signal) => {
    if (signal) return;
    if (code && code !== 0) {
      console.error(`${name} exited ${code}`);
      for (const k of kids) k.kill();
      process.exit(code);
    }
  });
  kids.push(child);
}

run("api", "npm run dev:api");
run("web", "npm run dev:web");

const stop = () => {
  for (const k of kids) k.kill();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

console.log("API  http://localhost:3000   docs http://localhost:3000/docs");
console.log("Web  http://localhost:3001");
console.log("Student app: npm run dev:student");
