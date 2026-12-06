import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { run } from "../src/run.mjs";
const dir = fs.mkdtempSync(".civibe-tests-");
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const execute = (source, options = {}) => {
  const file = dir + "/test.ci";
  fs.writeFileSync(file, source.replaceAll("@dir", dir));
  return run(file, { cacheDir: dir + "/cache", receipts: dir, ...options });
};
test("parallel barrier, typed value, file restore, cold and warm attempts", async () => {
  const source = `artifact DistBundle { type schema { count: number }; path "@dir/out/**" }
job Build { timeout "10 seconds"; cache key ["@dir/input"]; produces DistBundle
  run(ctx) {
    try ctx.shell("sleep .45; mkdir -p @dir/out; echo hello > @dir/out/a")
    return {count: 7}
  }
}
job Lint { timeout "10 seconds"; cache key ["package.json"]; run(ctx) { try ctx.shell("sleep .45") } }
job Test { timeout "10 seconds"; cache key ["package.json"]; needs [Build,Lint]; consumes [DistBundle]
  run(ctx) {
    const n: number = ctx.artifacts.DistBundle.count
    try ctx.shell("grep hello @dir/out/a && test " + n + " = 7")
  }
}
pipeline Proof { on [pull_request]; jobs [Build,Lint,Test] }`;
  fs.writeFileSync(dir + "/input", "a");
  const cold = await execute(source);
  assert.ok(cold.passed, JSON.stringify(cold));
  const [a, b, c] = cold.jobs;
  const wall =
    Math.max(a.finished, b.finished) - Math.min(a.started, b.started);
  const sum = a.finished - a.started + b.finished - b.started;
  assert.ok(wall < sum - 250);
  assert.ok(c.started >= Math.max(a.finished, b.finished));
  fs.rmSync(dir + "/out", { recursive: true });
  const warm = await execute(source);
  assert.ok(warm.jobs.every((j) => j.cached && j.attempts === 0));
  assert.equal(fs.readFileSync(dir + "/out/a", "utf8"), "hello\n");
  fs.writeFileSync(dir + "/input", "b");
  const changed = await execute(source);
  assert.deepEqual(
    changed.jobs.map((j) => j.cached),
    [false, true, false],
  );
  console.log({ wall, sum, warmAttempts: warm.jobs.map((j) => j.attempts) });
  for (const ext of ["xml", "json", "md"])
    assert.ok(fs.statSync(dir + "/run." + ext).size);
});
test("Human approval, denied then executed once, IPC egress and clean shell", async () => {
  const source = `secret NPM_TOKEN { hosts ["registry.npmjs.org"]; methods [POST] }
job Publish {
 timeout "10 seconds"; tier "irreversible"; approval "release"; secrets [NPM_TOKEN]
 run(ctx) {
   try ctx.shell("! printenv NPM_TOKEN")
   const reply = try ctx.request("NPM_TOKEN","POST","https://registry.npmjs.org/package","{}")
   ctx.log(reply)
 }
}
pipeline Release { on [push "main"]; jobs [Publish] }`;
  const token = "fake-canary-1234567890";
  let calls = 0;
  const transport = async (_, init) => {
    calls++;
    assert.equal(
      new Headers(init.headers).get("authorization"),
      "Bearer " + token,
    );
    return new Response("echo " + token);
  };
  const opts = { env: { NPM_TOKEN: token }, transport };
  const denied = await execute(source, opts);
  assert.equal(denied.jobs[0].status, "blocked");
  assert.equal(denied.jobs[0].attempts, 0);
  const approved = await execute(source, { ...opts, approve: ["release"] });
  assert.ok(approved.passed, JSON.stringify(approved));
  assert.equal(calls, 1);
  assert.ok(!JSON.stringify(approved).includes(token));
  assert.ok(!fs.readFileSync(dir + "/run.json", "utf8").includes(token));
});
test("real server closed and finalizers unwind in reverse after failure", async () => {
  const r = await execute(`job E2E {
 timeout "10 seconds"
 run(ctx) {
   const url=try ctx.serve()
   defer try ctx.close()
   defer { ctx.log("first") }
   defer { ctx.log("second") }
   ctx.log(url)
   try ctx.shell("curl -fsS " + url + " && exit 7")
 }
}
pipeline Failure { on [pull_request]; jobs [E2E] }`);
  const j = r.jobs[0];
  assert.equal(j.status, "failed");
  assert.equal(j.cleanedUp, true);
  assert.deepEqual(j.logs.slice(-2), ["second", "first"]);
  await assert.rejects(fetch(j.logs[0]));
});
test("bounded retry after timeout", async () => {
  const r =
    await execute(`job Slow { retries 1; timeout "80 ms"; run(ctx) { try sleep("1 second") } }
pipeline Deadline { on [pull_request]; jobs [Slow] }`);
  assert.equal(r.jobs[0].status, "failed");
  assert.equal(r.jobs[0].attempts, 2);
});
