import { readFileSync, writeFileSync } from "node:fs";
import { encode } from "gpt-tokenizer/encoding/o200k_base";
import { lower } from "../../src/compiler.mjs";
import { read } from "../../src/build.mjs";
import { workflow } from "../../src/render.mjs";
import { parse } from "yaml";
const fileName = "examples/monorepo-ci.ci";
const m = read(fileName);
const shim = workflow(m) + "\n";
writeFileSync("docs/evidence/shim.yml", shim);
const raw = readFileSync("docs/evidence/monorepo.yml", "utf8");
if (Object.keys(parse(raw).jobs).length !== 6) throw Error("Expected six jobs");
function size(s) {
  return {
    loc: s.split("\n").filter((l) => l.trim()).length,
    tokens: encode(s).length,
  };
}
const input = { fileName, source: m.source };
for (let i = 0; i < 30; i++) lower(input);
const times = Array.from({ length: 500 }, () => {
  const t = performance.now();
  lower(input);
  return performance.now() - t;
}).sort((a, b) => a - b);
const stats = {
  node: process.version,
  ci: size(m.source),
  yaml: size(raw),
  shim: size(shim),
  medianMs: +times[250].toFixed(3),
  p95Ms: +times[475].toFixed(3),
};
console.log(stats);
writeFileSync(
  "docs/evidence/measurements.json",
  JSON.stringify(stats, null, 2) + "\n",
);
