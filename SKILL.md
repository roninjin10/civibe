---
name: civibe
description: Author, validate, run and review typed .ci pipelines, release gates, merge queues and deployments with CiVibe, VibeLang 0.0.16 and Effect 4.
---

# CiVibe

Use Node 26.15.1 on Linux in an ESM project. From this checkout run `npm ci` and `ci=./bin/civibe.mjs`. For an installed package use `npx --no-install civibe`. Read [the language guide](docs/language.md) and start with the nearest example.

1. Describe each artifact as a schema and project-relative file glob. Return JSON data from exactly one producer. List consumers in the pipeline, give each a transitive dependency on the producer and declare `consumes`.
2. Bound every job with a timeout. Retry only idempotent work. Put `defer` immediately after acquisition. Include all inputs in explicit cache keys and keep credentials and writes out of caches.
3. Declare exact HTTPS hostnames and methods. Grant each secret only to its job. Use `try ctx.request(...)`. Never interpolate credentials into commands, env, files or logs. Run only reviewed code on a clean isolated runner.
4. Mark irreversible actions and name an approval. Never add an approval flag without the operator's explicit authorization for that target. Keep untrusted PRs away from release credentials.
5. Run `$ci graph file.ci`, `$ci lower file.ci`, `$ci check file.ci` and `$ci run file.ci --dry-run`. Correct the original source. Verify failure cleanup and a cold and warm run before enabling writes.
6. Inspect `.civibe/run.json`, Markdown and JUnit. Exit 2 means approval is missing. A new invocation runs uncached predecessors again. Check destination state before retrying.
7. Generate a read-only bridge with `$ci emit-gha file.ci > .github/workflows/pipeline.yml`. Review triggers and the locked install. Run `npm test` and `npm run check` when changing the compiler.

## Tested diagnostic

<!-- smithers:examples -->
- A job that consumes an artifact must declare a dependency on its producer. The compiler reports `CI1002`. [Test](https://github.com/roninjin10/civibe/blob/main/test/docs.test.mjs#L23)
<!-- tests fea1a4c39bdcc35b248b63c59f56468bce190a5be3144c6f04c9de1f8bc58be0 -->
<!-- /smithers:examples -->
