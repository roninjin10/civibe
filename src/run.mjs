import { Effect } from "effect";
import { Experimental } from "vibelang-runtime";
import { fork } from "node:child_process";
import { read, compile, cleanEnv } from "./build.mjs";
import { cache } from "./cache.mjs";
import { confirm } from "./approval.mjs";
import { redact, request } from "./egress.mjs";
import fs from "node:fs";
import { join } from "node:path";
const { Runbook, CheckSuite } = Experimental.Patterns;
function execute(module, j, artifacts, bindings, vault, row, transport) {
  const controller = new AbortController();
  const pending = new Set();
  return new Promise((resolve, reject) => {
    const child = fork(new URL("./worker.mjs", import.meta.url), [], {
      env: cleanEnv(),
      execArgv: [],
      silent: true,
      detached: true,
    });
    const log = (s) => {
      if (row.logs.length < 64) row.logs.push(redact(s, vault).slice(0, 4096));
    };
    child.stdout.resume();
    child.stderr.resume();
    let result;
    const kill = () => {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {}
    };
    const timer = setTimeout(() => {
      result = { error: "Worker timeout" };
      kill();
    }, j.ms + 3000);
    child.on("error", reject);
    child.on("exit", (code) => {
      clearTimeout(timer);
      kill();
      resolve(result || { error: "Worker exited " + code });
    });
    child.on("message", async (msg) => {
      if (msg.log !== undefined) log(msg.log);
      if (msg.done) result = msg;
      if (msg.id && !controller.signal.aborted) {
        const reply = { reply: msg.id };
        const task = request(
          bindings,
          vault,
          msg,
          row.audit,
          transport,
          controller.signal,
        );
        pending.add(task);
        try {
          reply.result = await task;
        } catch {
          reply.error = "Secret egress refused or unavailable";
        } finally {
          pending.delete(task);
        }
        if (!controller.signal.aborted && child.connected)
          child.send(reply, () => {});
      }
    });
    child.send({ module, name: j.name, artifacts, ms: j.ms });
  }).finally(async () => {
    controller.abort();
    await Promise.allSettled(pending);
  });
}
export async function run(
  file,
  {
    cacheDir = ".civibe/cache",
    approve = [],
    dryRun = false,
    env = process.env,
    transport,
    receipts = ".civibe",
  } = {},
) {
  const m = read(file);
  if (!m.pipeline) throw Error("Missing pipeline");
  if (dryRun) {
    compile([m]);
    return { dryRun: true, waves: m.waves };
  }
  const build = compile([m], true);
  const vault = Object.fromEntries(
    m.secrets.filter((s) => env[s.name]).map((s) => [s.name, env[s.name]]),
  );
  const jobs = [],
    outputs = new Map(),
    keys = new Map();
  async function step(name) {
    const j = m.jobs.find((j) => j.name === name);
    const row = {
      name,
      status: "pending",
      cached: false,
      attempts: 0,
      logs: [],
      audit: [],
      started: Date.now(),
    };
    jobs.push(row);
    try {
      if (j.needs.some((n) => !keys.has(n))) {
        row.status = "skipped";
        return;
      }
      const c = cache(
        cacheDir,
        m,
        j,
        j.needs.map((n) => keys.get(n)),
      );
      const hit = c.load();
      if (hit) {
        row.cached = true;
        row.status = "passed";
        if (j.produces) outputs.set(j.produces, hit.value);
        keys.set(name, hit.receipt);
        return;
      }
      const artifacts = Object.fromEntries(
        j.consumes.map((n) => [n, outputs.get(n)]),
      );
      const bindings = m.secrets.filter((s) => j.secrets.includes(s.name));
      const perform = async () => {
        for (let a = 0; a <= Number(j.retries); a++) {
          row.attempts++;
          const r = await execute(
            build.module,
            j,
            artifacts,
            bindings,
            vault,
            row,
            transport,
          );
          row.cleanedUp = r.cleanedUp || false;
          if (r.error) {
            if (a === Number(j.retries)) throw Error(r.error);
            continue;
          }
          keys.set(name, c.save(r.value));
          if (j.produces) outputs.set(j.produces, r.value);
          row.status = "passed";
          return true;
        }
      };
      if (j.approval) {
        row.gate = j.approval;
        const book = await Effect.runPromise(
          Runbook.run(
            {},
            {
              steps: [
                {
                  id: name,
                  risk: "critical",
                  run: () =>
                    Effect.tryPromise({ try: perform, catch: (e) => e }),
                },
              ],
              approve: () =>
                Effect.map(
                  confirm(j.approval, approve.includes(j.approval)),
                  (ok) => (ok ? "approved" : "denied"),
                ),
              onDeny: "skip",
            },
          ),
        );
        if (book.skipped.length) row.status = "blocked";
      } else await perform();
    } catch (e) {
      row.status = "failed";
      row.error = redact(e.message, vault);
    } finally {
      row.finished = Date.now();
    }
  }
  try {
    const { ciSchedule } = await import(build.driver);
    await Effect.runPromise(ciSchedule((n) => Effect.promise(() => step(n))));
    const verdict = await Effect.runPromise(
      CheckSuite.run(
        {},
        {
          checks: Object.fromEntries(
            jobs.map((j) => [
              j.name,
              () => Effect.succeed({ passed: j.status === "passed" }),
            ]),
          ),
          strategy: "all-pass",
          concurrency: 4,
          continueOnFail: true,
        },
      ),
    );
    const report = {
      pipeline: m.pipeline.name,
      passed: verdict.verdict,
      waves: m.waves,
      jobs,
    };
    if (receipts) writeReceipts(receipts, report);
    return report;
  } finally {
    build.dispose();
  }
}
function writeReceipts(dir, r) {
  fs.mkdirSync(dir, { recursive: true });
  const write = (ext, s) => fs.writeFileSync(join(dir, "run." + ext), s + "\n");
  write("json", JSON.stringify(r, null, 2));
  write(
    "md",
    "# " +
      r.pipeline +
      "\n\n| Job | Status | Cache | ms |\n|---|---|---|---:|\n" +
      r.jobs
        .map(
          (j) =>
            "| " +
            [j.name, j.status, j.cached, j.finished - j.started].join(" | ") +
            " |",
        )
        .join("\n"),
  );
  write(
    "xml",
    '<testsuite name="' +
      r.pipeline +
      '" tests="' +
      r.jobs.length +
      '" failures="' +
      r.jobs.filter((j) => j.status === "failed").length +
      '">' +
      r.jobs
        .map(
          (j) =>
            '<testcase name="' +
            j.name +
            '" time="' +
            (j.finished - j.started) / 1000 +
            '">' +
            (j.status === "failed"
              ? "<failure/>"
              : j.status === "passed"
                ? ""
                : "<skipped/>") +
            "</testcase>",
        )
        .join("") +
      "</testsuite>",
  );
}
