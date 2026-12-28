# CiVibe

[![CI](https://github.com/roninjin10/civibe/actions/workflows/ci.yml/badge.svg)](https://github.com/roninjin10/civibe/actions/workflows/ci.yml)

Write a pipeline in a `.ci` file, typecheck it with VibeLang 0.0.16 and run it locally on Effect 4.2.1. CiVibe checks the dependency graph, artifact contracts, time bounds, approval requirements and credential policies before it starts a job.

```mermaid
flowchart LR
  Lint & Typecheck & Unit --> Build
  Build -->|DistBundle| E2E
  E2E --> Gate{maintainer}
  Gate -->|approved| Release[Offline publish rehearsal]
```

## Try it

From this checkout on Linux with Node 26.15.1 and curl, run

```sh
npm ci
ci=./bin/civibe.mjs
$ci check examples/*.ci
$ci graph examples/monorepo-ci.ci
$ci lower examples/merge-queue.ci
$ci run examples/merge-queue.ci
$ci run examples/monorepo-ci.ci --dry-run
$ci run examples/monorepo-ci.ci --cache-dir .civibe/cache --approve maintainer
$ci prompt
```

Omit `--approve maintainer` to see the release block with exit 2. The approved example runs `npm publish --dry-run --offline` on the actual tarball. No registry credentials are needed. Read the JSON, Markdown and JUnit receipts under `.civibe/`.

## A typed handoff

```ts
artifact Bundle { type schema { count: number }; path "dist/**" }
job Build {
  timeout "30 seconds"; cache key ["package.json"]; produces Bundle
  run(ctx) {
    try ctx.shell("mkdir -p dist && cp package.json dist/")
    return { count: 1 }
  }
}
job Inspect {
  timeout "10 seconds"; needs [Build]; consumes [Bundle]
  run(ctx) { ctx.log(String(ctx.artifacts.Bundle.count)) }
}
pipeline Example { on [push "main", pull_request]; jobs [Build, Inspect] }
```

Remove `needs [Build]` to get CI1002. Change `count` to a string in the return value to get a real Vibe type error. The compiler preserves lines and maps copied columns using [VIP-84 segments](docs/language.md#checking-and-scheduling).

## From a laptop to Actions

```sh
mkdir -p .github/workflows
./bin/civibe.mjs emit-gha examples/merge-queue.ci > .github/workflows/queue.yml
```

The bridge uses a read-only checkout, Node 26.15.1, a locked install and `npx --no-install civibe run`. It supplies no credentials or approvals. The [CI workflow](.github/workflows/ci.yml) checks every example, runs the tests and exercises the examples with local fixtures.

| Six-job example | Nonblank lines | Tokens |
| --- | ---: | ---: |
| Raw Actions | 73 | 671 |
| Native CiVibe | 48 | 481 |
| CiVibe plus generated bridge | 65 | 620 |

[Comparison, bug catches and method](docs/evidence/comparison.md) · [Verification](docs/evidence/README.md) · [Language reference](docs/language.md) · [Agent skill](SKILL.md)

## Execution and trust

- [Monorepo](examples/monorepo-ci.ci) uses compiled `try.all` waves, typed outputs, SHA-256 caching, a real HTTP fixture and scoped `defer`. A Runbook opens a Human.confirm workflow for the release.
- [Cloud deployment](examples/cloud-deploy.ci) uses local files as a deployment target. Run with `--approve operator`. Create `.civibe/fail-smoke` to force rollback, then remove that marker before the next run.
- [Merge queue](examples/merge-queue.ci) verifies a bounded batch with CheckSuite and records MergeQueue landing order in `.civibe/landed`. It makes no repository changes on GitHub.

**Use trusted pipelines on isolated runners.** Jobs run in separate processes with filtered environments. The parent binds credentials at HTTPS egress through Experimental.Secrets. This protects the supported job API from accidental disclosure. Workers share the OS account and filesystem. Keep hostile code away from secrets. CLI approval is a local operator decision, with no identity verification or durable resume.

Run `npm test` for the executable proofs. Warm static lowering measured 0.129 ms median in the recorded sandbox run. Full Vibe checking starts a separate compiler process.

## Tested diagnostic

<!-- smithers:examples -->
- A job that consumes an artifact must declare a dependency on its producer. The compiler reports `CI1002`. [Test](https://github.com/roninjin10/civibe/blob/main/test/docs.test.mjs#L23)
<!-- tests fea1a4c39bdcc35b248b63c59f56468bce190a5be3144c6f04c9de1f8bc58be0 -->
<!-- /smithers:examples -->

[Refresh this example](https://github.com/smithersai/action/blob/40d0826e9f0fab38e189aa64ab8fa6a25af23303/docs/README.md) after changing the test.

## Lowering benchmark

From a checkout with Node 26.15.1, run `npm ci --ignore-scripts` once, then
`npm run --silent bench`. Each sample calls `lower()` from `civibe/compiler` on
3 checked-in examples. The benchmark reads the files before timing and
doesn't run the generated programs.

Run `npm run --silent bench -- --check` for one pass without warmups or timing
samples. Both commands verify the output digest and reject a secret scoped to a
wildcard host (CI1001 at 1:1). The JSON names the failing input in `rejected`. A
missing or unexpected diagnostic stops the run.

The full benchmark reports import plus the first pass (`firstMs` and `firstCpuMs`),
then 31 whole-corpus wall times after 15 warmups, with median and p95 in
milliseconds. Compare runs on the same machine and Node version with matching
input and output hashes. Every pass checks the generated output outside the
timer. If it changes intentionally, review the code and source mappings before
updating the expected digest in [the benchmark](bench/lower.mjs).
