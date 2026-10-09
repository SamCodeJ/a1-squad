import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));
const { buildCss } = require("../dist/index.js");

const out = join(here, "..", "dist", "theme.css");
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, buildCss());
console.log("wrote", out);
