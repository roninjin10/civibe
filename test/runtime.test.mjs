import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { cache } from "../src/cache.mjs";
import { run } from "../src/run.mjs";
const dir = fs.mkdtempSync(".civibe-tests-");
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const execute = (source, options = {}) => {
  const file = dir + "/test.ci";
  fs.writeFileSync(file, source.replaceAll("@dir", dir));
  return run(file, { cacheDir: dir + "/cache", receipts: dir, ...options });
};
function cli(args, nodeArgs = []) {
  fs.writeFileSync(
    dir + "/demo.ci",
    `job Demo { timeout "5 seconds"; run(ctx) { try ctx.shell("touch executed") } }
pipeline DemoRun { on [pull_request]; jobs [Demo] }`,
  );
  return spawnSync(
    process.execPath,
    [...nodeArgs, fs.realpathSync("bin/civibe.mjs"), ...args],
    { cwd: dir, encoding: "utf8" },
  );
}
test("missing option values cannot consume a dry run", () => {
  for (const flag of ["--cache-dir", "--approve"]) {
    for (const tail of [[], ["--dry-run"], [""]]) {
      const r = cli(["run", "demo.ci", flag, ...tail]);
      assert.equal(r.status, 1, r.stderr);
      assert.match(r.stderr, /civibe check/);
      assert.ok(!fs.existsSync(dir + "/executed"));
    }
  }
});
test("check and dry run fail when the compiler is killed", () => {
  fs.writeFileSync(
    dir + "/compiler.mjs",
    `import cp from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
const spawnSync = cp.spawnSync;
cp.spawnSync = (file, ...args) => file.endsWith("/bin/vibelang")
  ? spawnSync("/bin/sh", ["-c", "kill -KILL $$"])
  : spawnSync(file, ...args);
syncBuiltinESMExports();`,
  );
  for (const args of [["check", "demo.ci"], ["run", "demo.ci", "--dry-run"]]) {
    const r = cli(args, ["--import", "./compiler.mjs"]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /SIGKILL/);
    assert.equal(r.stdout, "");
    assert.ok(!fs.existsSync(dir + "/demo.ci.vibe"));
  }
});
test("cache restores executable modes and tracks mode-only changes", () => {
  const input = dir + "/mode-input";
  const out = dir + "/tools";
  const tool = out + "/tool";
  const m = {
    source: "mode test",
    artifacts: [{ name: "Tool", path: out + "/**" }],
  };
  const j = { name: "Build", produces: "Tool", cache: [input] };
  const current = () => cache(dir + "/cache", m, j, []);
  const consume = () => {
    const r = spawnSync(tool, { encoding: "utf8" });
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "ok\n");
  };
  fs.writeFileSync(input, "same bytes");
  fs.chmodSync(input, 0o644);
  fs.mkdirSync(out);
  fs.writeFileSync(tool, "#!/bin/sh\necho ok\n");
  fs.chmodSync(tool, 0o751);
  const cold = current().save({ count: 1 });
  consume();
  fs.rmSync(out, { recursive: true });
  const hit = current().load();
  assert.equal(hit.receipt, cold);
  assert.equal(fs.statSync(tool).mode & 0o777, 0o751);
  consume();
  fs.chmodSync(tool, 0o750);
  assert.notEqual(current().save(hit.value), cold);
  fs.chmodSync(input, 0o744);
  assert.equal(current().load(), undefined);
});
test("an extra artifact file forces a rebuild before any cached write", () => {
  const out = dir + "/versions";
  const m = {
    source: "pipeline",
    artifacts: [{ name: "Bundle", path: out + "/**" }],
  };
  const j = { name: "Build", produces: "Bundle", cache: [dir + "/version"] };
  function build(version) {
    fs.writeFileSync(dir + "/version", version);
    const c = cache(dir + "/cache", m, j, []);
    const hit = c.load();
    if (!hit) {
      if (version === "a" && fs.existsSync(out)) {
        // The cache left the previous output alone for the producer.
        assert.deepEqual(fs.readdirSync(out), ["b.txt"]);
      }
      fs.rmSync(out, { recursive: true, force: true });
      fs.mkdirSync(out);
      fs.writeFileSync(out + "/" + version + ".txt", version);
      c.save({ version });
    }
    assert.deepEqual(fs.readdirSync(out), [version + ".txt"]);
    return Boolean(hit);
  }
  assert.equal(build("a"), false);
  assert.equal(build("b"), false);
  assert.equal(build("a"), false);
  assert.equal(build("a"), true);
});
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
test("failed shell commands keep their output in the receipt", async () => {
  const r = await execute(`job Fail {
 timeout "10 seconds"
 run(ctx) { try ctx.shell("echo 'assertion detail'; echo 'error detail' >&2; exit 1") }
}
pipeline Diagnose { on [pull_request]; jobs [Fail] }`);
  assert.equal(r.jobs[0].status, "failed");
  const logs = r.jobs[0].logs.join("\n");
  assert.match(logs, /assertion detail/);
  assert.match(logs, /error detail/);
});
test("interrupting the CLI stops the running shell", async () => {
  fs.writeFileSync(
    dir + "/interrupt.ci",
    `job Slow { timeout "30 seconds"; run(ctx) { try ctx.shell("touch started; sleep 3; touch marker") } }
pipeline Interrupt { on [pull_request]; jobs [Slow] }`,
  );
  const child = spawn(
    process.execPath,
    [fs.realpathSync("bin/civibe.mjs"), "run", "interrupt.ci"],
    { cwd: dir, stdio: "ignore" },
  );
  const exited = once(child, "exit");
  const started = () => fs.existsSync(dir + "/started");
  for (let i = 0; i < 600 && child.exitCode === null && !started(); i++)
    await sleep(50);
  child.kill("SIGINT");
  await exited;
  assert.ok(started(), "job never started");
  await sleep(4000);
  assert.ok(!fs.existsSync(dir + "/marker"));
});
test("exhausted retries skip dependents while independent jobs pass", async () => {
  const r = await execute(`job Build {
 timeout "10 seconds"; retries 2
 run(ctx) { try ctx.shell("exit 7") }
}
job Test {
 timeout "10 seconds"; needs [Build]
 run(ctx) { ctx.log("dependent executed") }
}
job Lint {
 timeout "10 seconds"
 run(ctx) { ctx.log("independent executed") }
}
pipeline Isolation { on [pull_request]; jobs [Build,Test,Lint] }`);
  assert.equal(r.passed, false);
  assert.equal(r.jobs.length, 3);
  const jobs = Object.fromEntries(r.jobs.map((j) => [j.name, j]));
  assert.equal(jobs.Build.status, "failed");
  assert.equal(jobs.Build.attempts, 3);
  assert.equal(jobs.Test.status, "skipped");
  assert.equal(jobs.Test.attempts, 0);
  assert.equal(jobs.Test.cached, false);
  assert.deepEqual(jobs.Test.logs, []);
  assert.equal(jobs.Lint.status, "passed");
  assert.equal(jobs.Lint.attempts, 1);
  assert.deepEqual(jobs.Lint.logs, ["independent executed"]);
});
test("denied approval skips dependents and fails the report", async () => {
  const r = await execute(`job Build {
 timeout "10 seconds"; tier "irreversible"; approval "dependency-release"
 run(ctx) { ctx.log("approved job executed") }
}
job Test {
 timeout "10 seconds"; needs [Build]
 run(ctx) { ctx.log("dependent executed") }
}
pipeline DeniedDependency { on [pull_request]; jobs [Build,Test] }`);
  assert.equal(r.passed, false);
  assert.equal(r.jobs.length, 2);
  const jobs = Object.fromEntries(r.jobs.map((j) => [j.name, j]));
  assert.equal(jobs.Build.status, "blocked");
  assert.equal(jobs.Build.gate, "dependency-release");
  assert.equal(jobs.Build.attempts, 0);
  assert.deepEqual(jobs.Build.logs, []);
  assert.equal(jobs.Test.status, "skipped");
  assert.equal(jobs.Test.attempts, 0);
  assert.equal(jobs.Test.cached, false);
  assert.deepEqual(jobs.Test.logs, []);
});
test("a timeout interrupts the outstanding request before retry", async () => {
  const events = [];
  const transport = async (_, { signal }) => {
    events.push("start");
    if (events.length === 1) {
      signal.addEventListener("abort", () => events.push("abort"), {
        once: true,
      });
      await sleep(5000, undefined, { signal });
    }
    return new Response("ok");
  };
  const r = await execute(
    `secret TOKEN { hosts ["example.org"]; methods [POST] }
job Send { retries 1; timeout "500 ms"; secrets [TOKEN]
  run(ctx) { try ctx.request("TOKEN","POST","https://example.org/","{}") }
}
pipeline Retry { on [pull_request]; jobs [Send] }`,
    { env: { TOKEN: "fixture-token" }, transport },
  );
  assert.ok(r.passed, JSON.stringify(r));
  assert.equal(r.jobs[0].attempts, 2);
  assert.deepEqual(events, ["start", "abort", "start"]);
});
test("bounded retry after timeout", async () => {
  const r =
    await execute(`job Slow { retries 1; timeout "80 ms"; run(ctx) { try sleep("1 second") } }
pipeline Deadline { on [pull_request]; jobs [Slow] }`);
  assert.equal(r.jobs[0].status, "failed");
  assert.equal(r.jobs[0].attempts, 2);
});
