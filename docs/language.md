# The .ci language

A file is an ESM VibeLang 0.0.16 module. Put each CiVibe declaration at the beginning of a logical line, at module scope. Fields take literals or lists separated by commas. Semicolons between fields are optional. Names are case-sensitive ASCII identifiers. Comments and whitespace are supported. Keep expressions in ordinary Vibe functions, schemas and job bodies. A name such as `job` stays legal in an expression. Use Vibe's own `service` declarations for Effect services. Approvals are job fields, and matrices can be built with ordinary arrays and Effect combinators.

## A complete file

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

## Declarations

| Form | Semantics |
| --- | --- |
| `secret NPM_TOKEN { hosts ["registry.npmjs.org"]; methods [PUT, POST] }` | Exact bare HTTPS hostnames, explicit method allowlist. Values come from the runner's environment or the API vault. |
| `artifact Name { type schema { field: string }; path "dist/**" }` | Typed JSON metadata and a nonempty set of files. Use `type ExistingType` to reference an existing identifier. |
| `job Name { timeout "1 minute"; run(ctx) { … } }` | An Effect function with a scoped lifetime. Each attempt is a fresh worker. |
| `pipeline Name { on [push "main", pull_request]; concurrency "group"; jobs [A, B] }` | Select one DAG, including all ancestors. The optional group applies to GitHub Actions. Native invocations run independently. |

Jobs accept `needs [A, B]`, `consumes [Bundle]`, `produces Bundle`, `secrets [NPM_TOKEN]`, `cache key ["src/**/*.ts", "package-lock.json"]`, `retries 2`, `tier "read"`, and `approval "maintainer"`. The default tier is read. Write and irreversible jobs cannot opt into caching. An irreversible job must name a gate. Any job can opt into a gate. Tier is a declaration by the author. The compiler cannot infer the effect of an arbitrary shell command.

Timeouts are positive whole milliseconds (or ms), seconds, minutes or hours up to six hours per attempt. Retries count additional attempts, from 0 through 10. A timeout interrupts the Effect. A worker watchdog allows three extra seconds for startup and cleanup before killing its process group. Finalizers run in LIFO order on normal Effect exits, failure and cooperative interruption. SIGKILL, host loss and noncooperative code can bypass cleanup.

If the parent exits early, for example on Ctrl-C, workers stop their process groups when they receive the disconnect event. Blocking synchronous code can delay that event. Do not rely on finalizers running after an interruption.

## Job context

- `try ctx.shell(command)` runs a POSIX shell, logs bounded output whether the command succeeds or fails, and returns stdout on success. Use only trusted commands and quote untrusted data outside shell strings.
- `ctx.log(text)` appends a redacted entry to the receipt.
- `ctx.artifacts.Bundle` reads the declared JSON metadata. Files live in the shared working directory. Return metadata from the producer. The Vibe checker validates shapes statically. There is no runtime schema decoder for arbitrary external JSON.
- `const url = try ctx.serve()` acquires a loopback HTTP fixture on an ephemeral port. Immediately register `defer try ctx.close()`.
- `try ctx.request("NPM_TOKEN", "PUT", "https://registry.npmjs.org/example", body)` sends JSON text through the parent broker with a Bearer header. This performs real network I/O by default. Only 2xx responses succeed. Use an injected transport for tests.

## Checking and scheduling

From this checkout, run `./bin/civibe.mjs check examples/*.ci` to check several modules together. CiVibe reports file read errors and static diagnostics for every input in argument order. If any input fails this step, the command exits with status 1 before writing temporary files or starting the Vibe type checker. Fix the reported files and rerun the same command for type checking. A successful check of the three examples prints `Checked 3 module(s)`.

Import `lower({ fileName, source })` from `civibe/compiler`. It synchronously returns `{ code, diagnostics, segments }` in the proposed VIP-84 format. Coordinates are one-based. Segments map copied text including job bodies and inline schema members. Generated declarations have no copied column. Lines stay fixed. The CLI writes temporary exclusive sibling `.ci.vibe` files, runs the pinned compiler in a temporary project and removes generated files. Run from a writable project root. Use a separate workspace for concurrent compilations of the same module.

| Diagnostic | Rejection |
| --- | --- |
| CI1001 | Invalid hostname or method policy |
| CI1002 | Invalid artifact declaration, duplicate producer or missing producer in the job's dependency closure |
| CI1003 | Dependency cycle, with the closing edge and cycle path |
| CI1004 | Missing approval on an irreversible job or empty gate |
| CI1005 | Unknown dependency, secret or pipeline job |
| CI1006 | Duplicate declaration name |
| CI1007 | Missing, malformed or excessive timeout |
| CI1008 | Invalid retry bound |
| CI1009 | Shell or environment secret reference, or out-of-policy literal request |
| CI1010 | Syntax, selection, tier or caching rule violation |

A generated Effect driver uses `try.all` for each topological wave. A wave waits for its slowest member. Independent branches continue after failure. Descendants of failed or blocked jobs are skipped. CheckSuite reduces the final verdict. Runbook consults a Human.confirm workflow for every gated step. A matching `--approve` records a positive Human.answer. Missing approvals block the step with zero attempts. This in-memory workflow does not persist across processes or verify operator identity. Use protected environments and reviewed credentials for production.

## Caching, trust and receipts

Cache keys hash the module text, job name, Node version, platform, architecture, matching input paths, bytes and permission bits, and upstream fingerprints. Include imported modules, scripts, lockfiles and tool settings in cache inputs. Missing globs contribute no files. Cache only deterministic read jobs without secrets or approvals. Successful entries store JSON plus SHA-256 file blobs. Hits verify the bytes and restore the recorded read, write and execute permissions before downstream execution. Changing an input’s executable bit invalidates the cache. Symlinks remain unsupported. Use a private cache for each trust domain.

If a workspace file matches the artifact glob but is absent from the cached manifest, CiVibe reruns the producer before restoring any files. Producers own cleanup. Clear a dedicated output directory at the start of each attempt or run in a fresh workspace. Otherwise the next cache entry can include leftover files.

The parent holds declared secrets. Workers and their shells inherit only PATH and LANG from the execution environment. The parent uses Experimental.Secrets placeholders, an audit service, an exact-host egress layer and manual redirects. Raw stdout and stderr from workers are discarded. The broker scrubs responses, and the parent masks literal secret values in structured logs and errors. The static scan targets common direct references and literal calls and can flag matching comments. Dynamic requests still pass the broker.

**Run reviewed code only.** A forked worker shares the runner's OS identity, filesystem and network. Malicious code could read process state or credential files, modify tools, or use its own networking. Run untrusted revisions in a separate sandbox with no credentials or shared cache. Keep secrets out of PATH, command lines, workspace files and artifacts. A permitted host can act on an authorized request. Review endpoint and body as well as host.

The Actions bridge derives `timeout-minutes` from the longest job in each wave, including retries, plus ten minutes for setup. The value is at least 30 and is capped at 360, the GitHub-hosted job limit. Split pipelines that can need longer.

Native runs overwrite `.civibe/run.json`, `run.md` and `run.xml`. Exit codes are 0 for success, 1 for check or job failure and 2 for blocked approval. Dry runs validate and print waves without starting jobs. Both `--approve` and `--cache-dir` require a value. A following flag such as `--dry-run` cannot serve as that value. The Actions bridge installs from the lockfile, uses a read-only token, disables checkout credential persistence and passes no approvals or secrets. A gated bridge will exit 2 until an operator supplies a separate, protected release path.

## Tested diagnostic

<!-- smithers:examples -->
- A job that consumes an artifact must declare a dependency on its producer. The compiler reports `CI1002`. [Test](https://github.com/roninjin10/civibe/blob/main/test/docs.test.mjs#L23)
<!-- tests fea1a4c39bdcc35b248b63c59f56468bce190a5be3144c6f04c9de1f8bc58be0 -->
<!-- /smithers:examples -->
