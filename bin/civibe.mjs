#!/usr/bin/env node
import fs from "node:fs";
import { read, compile } from "../src/build.mjs";
import { run } from "../src/run.mjs";
import { graph, workflow } from "../src/render.mjs";
const [cmd, ...args] = process.argv.slice(2);
const usage =
  "civibe check <files...> | lower|graph|emit-gha <file.ci> | run <file.ci> [--cache-dir DIR] [--approve GATE] [--dry-run] | prompt";
try {
  if (cmd === "prompt")
    console.log(
      fs.readFileSync(new URL("../SKILL.md", import.meta.url), "utf8"),
    );
  else if (!cmd || cmd === "--help" || cmd === "help") console.log(usage);
  else if (cmd === "check" && args.length) {
    compile(args.map(read));
    console.log("Checked " + args.length + " module(s)");
  } else {
    const file = args.shift();
    if (!file?.endsWith(".ci") || (cmd !== "run" && args.length))
      throw Error(usage);
    if (cmd === "run") {
      const options = { approve: [] };
      while (args.length) {
        const flag = args.shift();
        if (flag === "--dry-run") options.dryRun = true;
        else if (flag === "--approve" || flag === "--cache-dir") {
          const value = args.shift();
          if (!value || value.startsWith("-")) throw Error(usage);
          if (flag === "--approve") options.approve.push(value);
          else options.cacheDir = value;
        } else throw Error(usage);
      }
      const report = await run(file, options);
      console.log(JSON.stringify(report, null, 2));
      if (!report.dryRun && !report.passed)
        process.exitCode = report.jobs.some((j) => j.status === "failed")
          ? 1
          : 2;
    } else if (cmd === "lower") process.stdout.write(read(file).code);
    else if (cmd === "graph") console.log(graph(read(file)));
    else if (cmd === "emit-gha") console.log(workflow(read(file)));
    else throw Error(usage);
  }
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
