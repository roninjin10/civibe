import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { lower, analyze } from "../src/compiler.mjs";
import { read, compile } from "../src/build.mjs";
import { workflow, graph } from "../src/render.mjs";
import { parse } from "yaml";
for (let i = 1001; i <= 1009; i++)
  test("CI" + i, () => {
    const fileName = "test/fixtures/bad-" + i + ".ci",
      source = readFileSync(fileName, "utf8");
    const { diagnostics } = lower({ fileName, source });
    assert.equal(diagnostics[0]?.code, "CI" + i);
    if (i === 1003) {
      assert.equal(diagnostics[0].line, 3);
      assert.match(diagnostics[0].message, /A -> B -> C -> A/);
    }
    if (i === 1005) assert.equal(diagnostics.length, 2);
  });
test("ordinary Vibe is unchanged and segments copy identical columns", () => {
  const source =
    'const job = { pipeline: "}" }\neffect function foo() { return job.pipeline }\n';
  assert.equal(lower({ source }).code, source);
  const m = read("examples/monorepo-ci.ci");
  assert.equal(m.source.split("\n").length, m.code.split("\n").length);
  const slice = (s, p) =>
    s.split("\n")[p.line - 1].slice(p.column - 1, p.column - 1 + p.length);
  for (const seg of m.segments)
    assert.equal(slice(m.source, seg.source), slice(m.code, seg.lowered));
  assert.match(
    m.code,
    /try.all \[step\("Lint"\), step\("Typecheck"\), step\("Unit"\)\]/,
  );
});
test("vibe --noEmit maps real failures to original line", () => {
  assert.throws(
    () => compile([read("test/fixtures/bad-type.ci")]),
    /bad-type\.ci\(4,\d+\): error TS2322/,
  );
});
test("reject insecure hosts and environment reads", () => {
  for (const host of ["http://localhost", "https://evil.com", "*.com"]) {
    const m = analyze({
      source: 'secret T { hosts ["' + host + '"]; methods [PUT] }',
    });
    assert.equal(m.diagnostics[0]?.code, "CI1001");
  }
  const m = analyze({
    source:
      'secret TOKEN { hosts ["example.org"]; methods [PUT] }\nconst t = process.env.TOKEN',
  });
  assert.equal(m.diagnostics[0]?.code, "CI1009");
});
test("deterministic least-privilege shim and graph", () => {
  const m = read("examples/monorepo-ci.ci");
  assert.match(graph(m), /j_Build --> j_E2E/);
  const yaml = workflow(m);
  assert.equal(yaml, workflow(m));
  const w = parse(yaml);
  assert.equal(w.permissions.contents, "read");
  assert.equal(
    w.jobs.pipeline.steps.at(-1).run,
    "npx --no-install civibe run examples/monorepo-ci.ci",
  );
  assert.doesNotMatch(yaml, /NPM_TOKEN|--approve/);
});
