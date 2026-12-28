import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { lower } from "../src/compiler.mjs";

test("the documented .ci examples lower to VibeLang without diagnostics", () => {
  const examples = readdirSync("examples").filter(name => name.endsWith(".ci"));
  const guide = readFileSync("README.md", "utf8");
  for (const file of ["cloud-deploy.ci", "merge-queue.ci", "monorepo-ci.ci"]) {
    assert.ok(guide.includes(file), "missing README example " + file);
    assert.ok(examples.includes(file), "missing example file " + file);
  }
  for (const name of examples) {
    const fileName = "examples/" + name;
    const source = readFileSync(fileName, "utf8");
    const result = lower({ fileName, source });
    assert.deepEqual(result.diagnostics, [], fileName);
    assert.ok(result.code.trim(), fileName);
    assert.notEqual(result.code, source, fileName);
  }
});

test("Docs: A job that consumes an artifact must declare a dependency on its producer. The compiler reports `CI1002`.", () => {
  const fileName = "test/fixtures/bad-1002.ci";
  const source = readFileSync(fileName, "utf8");
  const { diagnostics } = lower({ fileName, source });
  assert.ok(diagnostics.some(d => d.code === "CI1002" && d.line === 3),
    JSON.stringify(diagnostics));
});
